// DLNA casting orchestration. The native bridge owns SSDP and SOAP; this store
// owns the discover, load, poll, control, and stop lifecycle shared by both
// player renderers.

import { useSyncExternalStore } from "react";
import { getAttentionParked, subscribeAttention } from "./attention";
import { setCastLive } from "./castLive";
import {
  castControl,
  castDiscover,
  castLoad,
  castSetVolume,
  castStatus,
  type CastAction,
  type CastDevice,
  type CastStatus,
} from "./tauri";

export interface CastMedia {
  url: string;
  title: string;
  subtitleUrl?: string | null;
  /** Which title and episode this is. Its address is no use for that: a renewed
   * link is still the same film. */
  key?: string;
  /** Where the viewer had got to, so the TV carries on from there. */
  startSeconds?: number;
  /** Saves the TV's place, as the player saves its own. */
  onProgress?: (positionSecs: number, durationSecs: number) => void;
  /** The TV reached the end of the film. */
  onEnded?: (positionSecs: number, durationSecs: number) => void;
}

/** Where the TV had got to when it stopped, for the player to carry on from. */
export interface CastHandback {
  key: string;
  positionSecs: number;
  /** Ended at the TV, with its remote or because the film finished. */
  byTv: boolean;
}

export type CastPhase =
  | "idle"
  | "discovering"
  | "selecting"
  | "loading"
  | "casting"
  | "error";

export interface CastState {
  phase: CastPhase;
  devices: CastDevice[];
  device: CastDevice | null;
  status: CastStatus | null;
  volume: number;
  error: string | null;
  /** What the TV is playing. */
  media: CastMedia | null;
  handback: CastHandback | null;
}

export interface CastBridge {
  discover(timeoutMs?: number): Promise<CastDevice[]>;
  load(device: CastDevice, media: CastMedia): Promise<void>;
  control(
    device: CastDevice,
    action: CastAction,
    positionSecs?: number | null,
  ): Promise<void>;
  status(device: CastDevice): Promise<CastStatus>;
  setVolume(device: CastDevice, level: number): Promise<void>;
}

type PollTimer = ReturnType<typeof setInterval>;

export interface CastPollEnvironment {
  hidden(): boolean;
  parked(): boolean;
  subscribe(listener: () => void): () => void;
  setInterval(callback: () => void, intervalMs: number): PollTimer;
  clearInterval(timer: PollTimer): void;
}

const INITIAL_STATE: CastState = {
  phase: "idle",
  devices: [],
  device: null,
  status: null,
  volume: 50,
  error: null,
  media: null,
  handback: null,
};

/** The film is only moved to where the viewer was past this point, matching the
 * player's own resume rule. */
const START_FROM_SECONDS = 5;
/** Sets refuse to jump until the film is really playing, which can take a while. */
const START_ATTEMPTS = 40;
const REPORT_INTERVAL_MS = 5_000;
/** This close to the end when the TV stops, the film finished. */
const END_MARGIN_SECONDS = 10;
/** A set that takes the film but never shows it has turned it down. */
const NEVER_STARTED_MS = 15_000;
/** Leave the slider alone this long after the viewer moved it. */
const VOLUME_SETTLE_MS = 3_000;

/** Whose viewing this is. */
export interface CastViewer {
  store: object;
  profileId: string | null;
}
const sameViewer = (left: CastViewer | null, right: CastViewer | null) =>
  left?.store === right?.store && left?.profileId === right?.profileId;

export const castKey = (media: CastMedia): string => media.key ?? media.title;

const nativeBridge: CastBridge = {
  discover: (timeoutMs) => castDiscover(timeoutMs),
  load: (device, media) =>
    castLoad(device, media.url, media.title, media.subtitleUrl),
  control: (device, action, positionSecs) =>
    castControl(device, action, positionSecs),
  status: (device) => castStatus(device),
  setVolume: (device, level) => castSetVolume(device, level),
};

const browserEnvironment: CastPollEnvironment = {
  hidden: () => typeof document !== "undefined" && document.hidden,
  parked: getAttentionParked,
  subscribe: (listener) => {
    const removeAttention = subscribeAttention(listener);
    if (typeof document === "undefined") return removeAttention;
    document.addEventListener("visibilitychange", listener);
    return () => {
      removeAttention();
      document.removeEventListener("visibilitychange", listener);
    };
  },
  setInterval: (callback, intervalMs) => setInterval(callback, intervalMs),
  clearInterval: (timer) => clearInterval(timer),
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const onlyOnThisComputer = (url: string) =>
  /^https?:\/\/(localhost|127\.|\[::1\])/i.test(url);

/** Say what went wrong in the viewer's terms. Messages that did not come from
 * the TV, such as a Network Privacy block, already do. */
function problem(error: unknown, device: CastDevice, loading?: CastMedia): string {
  const raw = errorMessage(error);
  if (/^DLNA \w+ request failed/.test(raw)) {
    return loading != null
      ? `${device.name} didn't answer. Check that it's switched on and on the same network, then try again.`
      : `${device.name} isn't answering. Check that it's still switched on.`;
  }
  // The older wordings still arrive when a newer server is opened in an older app.
  if (!/^(Renderer returned HTTP|DLNA \w+ (refused|failed))/.test(raw)) return raw;
  if (loading == null) return `${device.name} didn't accept that. Try again in a moment.`;
  return turnedDown(device, loading, /\b714\b/.test(raw));
}

/** `kindOfFile`: the TV said that is what it objects to. */
function turnedDown(device: CastDevice, media: CastMedia, kindOfFile = false): string {
  return onlyOnThisComputer(media.url) && !kindOfFile
    ? `${device.name} couldn't open this film, because the server's address only works on this computer. Connect to the server by its home network address, then try again.`
    : `${device.name} couldn't play this. It may not support this kind of file. Try another source or another device.`;
}

/** A finite casting state machine with a status poller. It slows down rather
 * than stopping when the window is out of sight: someone watching their TV is
 * not looking at this window, and their place still has to be saved. */
export class CastController {
  private state: CastState = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly removeEnvironmentListener: () => void;
  private pollTimer: PollTimer | null = null;
  private pollEveryMs = 0;
  private pollInFlight = false;
  private generation = 0;
  /** Where the TV still has to be moved to, until it has been. */
  private startTarget: number | null = null;
  /** The TV has shown the film, so its position means something. */
  private played = false;
  private stoppedPolls = 0;
  private statusAt = 0;
  private reportedAt = 0;
  private volumeTouchedAt = 0;
  private loadedAt = 0;
  private viewer: CastViewer | null = null;
  private loadedBy: CastViewer | null = null;

  constructor(
    private readonly bridge: CastBridge = nativeBridge,
    private readonly environment: CastPollEnvironment = browserEnvironment,
    private readonly pollIntervalMs = 2_000,
    private readonly awayIntervalMs = 30_000,
    private readonly startRetryMs = 700,
  ) {
    this.removeEnvironmentListener = environment.subscribe(() =>
      this.syncPolling(),
    );
  }

  getSnapshot = (): CastState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  dispose(): void {
    this.clearPolling();
    this.removeEnvironmentListener();
    this.listeners.clear();
  }

  async discover(timeoutMs = 2_500): Promise<void> {
    const generation = ++this.generation;
    this.update({
      phase: "discovering",
      devices: [],
      device: null,
      status: null,
      error: null,
      media: null,
      handback: null,
    });
    try {
      const devices = await this.bridge.discover(timeoutMs);
      if (generation !== this.generation) return;
      this.update({ phase: "selecting", devices, error: null });
    } catch {
      if (generation !== this.generation) return;
      this.update({
        phase: "error",
        error:
          "Couldn't look for devices. Check that this computer is on your home network and that YAWF Stream is allowed to use the local network, then try again.",
      });
    }
  }

  async load(device: CastDevice, media: CastMedia): Promise<void> {
    // Another film was on: keep the place it had reached.
    this.report();
    const generation = ++this.generation;
    const start = Math.floor(media.startSeconds ?? 0);
    this.startTarget = start > START_FROM_SECONDS ? start : null;
    this.played = false;
    this.stoppedPolls = 0;
    this.reportedAt = 0;
    this.loadedBy = this.viewer;
    this.update({
      phase: "loading",
      device,
      status: null,
      error: null,
      media,
      handback: null,
    });
    try {
      await this.bridge.load(device, media);
      if (generation !== this.generation) return;
      this.loadedAt = Date.now();
      this.update({
        phase: "casting",
        status: {
          state: "TRANSITIONING",
          positionSecs: this.startTarget ?? 0,
          durationSecs: 0,
        },
        error: null,
      });
      if (this.startTarget != null) void this.moveToStart(device, generation);
    } catch (error) {
      if (generation !== this.generation) return;
      this.startTarget = null;
      this.update({ phase: "error", error: problem(error, device, media), media: null });
    }
  }

  /** Wait for the film to start, then move it to where the viewer was. */
  private async moveToStart(device: CastDevice, generation: number): Promise<void> {
    for (let attempt = 0; attempt < START_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, this.startRetryMs));
      if (generation !== this.generation) return;
      try {
        const status = await this.bridge.status(device);
        if (generation !== this.generation || this.startTarget == null) return;
        const running = status.state === "PLAYING" || status.state === "PAUSED_PLAYBACK";
        if (running) await this.bridge.control(device, "seek", this.startTarget);
        if (generation !== this.generation) return;
        const placed = { ...status, positionSecs: this.startTarget };
        if (running) this.startTarget = null;
        this.applyStatus(placed);
        if (running) return;
      } catch {
        // Still opening the film, or not ready to jump. Ask again shortly.
      }
    }
    this.startTarget = null;
    this.syncPolling();
  }

  dismissPicker(): void {
    if (this.state.phase === "loading" || this.state.phase === "casting") return;
    this.generation += 1;
    this.update(INITIAL_STATE);
  }

  async control(
    action: Exclude<CastAction, "stop">,
    positionSecs?: number,
  ): Promise<void> {
    const device = this.state.device;
    if (device == null || this.state.phase !== "casting") return;
    const at = this.place();
    this.statusAt = Date.now();
    if (action === "seek" && positionSecs != null && this.startTarget != null) {
      // Not started yet: it goes here instead once it does.
      this.startTarget = positionSecs;
    }
    if (action === "play" || action === "pause") {
      this.update({
        status: {
          state: action === "play" ? "PLAYING" : "PAUSED_PLAYBACK",
          positionSecs: at,
          durationSecs: this.state.status?.durationSecs ?? 0,
        },
        error: null,
      });
    } else if (action === "seek" && positionSecs != null) {
      this.update({
        status: {
          state: this.state.status?.state ?? "PLAYING",
          positionSecs,
          durationSecs: this.state.status?.durationSecs ?? 0,
        },
        error: null,
      });
    }
    if (action === "seek" && this.startTarget != null) return;
    try {
      await this.bridge.control(device, action, positionSecs);
    } catch (error) {
      if (this.state.phase === "casting" && this.state.device?.id === device.id) {
        this.update({ error: problem(error, device) });
      }
    }
  }

  async setVolume(level: number): Promise<void> {
    const device = this.state.device;
    if (device == null || this.state.phase !== "casting") return;
    const normalized = Math.max(0, Math.min(100, Math.round(level)));
    this.volumeTouchedAt = Date.now();
    this.update({ volume: normalized, error: null });
    try {
      await this.bridge.setVolume(device, normalized);
    } catch (error) {
      if (this.state.phase === "casting" && this.state.device?.id === device.id) {
        this.update({ error: problem(error, device) });
      }
    }
  }

  async stop(): Promise<void> {
    const device = this.state.device;
    this.finish(false);
    if (device == null) return;
    try {
      await this.bridge.control(device, "stop");
    } catch {
      // Stop is deliberately fire-and-forget from the UI. Local playback must
      // still be restored even when a renderer disappears from the network.
    }
  }

  /** A player or the app frame is showing this cast to the given viewer. The
   * TV's place is only saved for the person who started it. */
  attach(viewer: CastViewer): () => void {
    this.viewer = viewer;
    return () => {
      if (this.viewer === viewer) this.viewer = null;
    };
  }

  /** Where the TV is now, counting on from its last answer. */
  private place(): number {
    const status = this.state.status;
    if (status == null) return 0;
    const ran = status.state === "PLAYING"
      ? Math.min((Date.now() - this.statusAt) / 1000, (2 * this.awayIntervalMs) / 1000)
      : 0;
    const at = status.positionSecs + Math.max(0, ran);
    return status.durationSecs > 0 ? Math.min(at, status.durationSecs) : at;
  }

  private report(at = this.place(), ended = false): void {
    const { media, status } = this.state;
    if (!this.played || media == null || status == null || status.durationSecs <= 0) return;
    if (!sameViewer(this.loadedBy, this.viewer)) return;
    this.reportedAt = Date.now();
    (ended ? media.onEnded ?? media.onProgress : media.onProgress)?.(at, status.durationSecs);
  }

  private finish(byTv: boolean): void {
    const { media, status, volume } = this.state;
    const length = status?.durationSecs ?? 0;
    const ended = byTv && length > 0 && this.place() >= length - END_MARGIN_SECONDS;
    // Stopped at the TV some time since its last answer. Going back a little is
    // better than skipping ahead.
    const at = byTv && !ended ? status?.positionSecs ?? 0 : this.place();
    this.report(at, ended);
    const handback = media != null && this.played
      ? { key: castKey(media), positionSecs: at, byTv }
      : null;
    this.generation += 1;
    this.startTarget = null;
    this.played = false;
    this.update({ ...INITIAL_STATE, volume, handback });
  }

  private applyStatus(status: CastStatus): void {
    const running = status.state === "PLAYING" || status.state === "PAUSED_PLAYBACK";
    if (running) {
      this.played = true;
      this.stoppedPolls = 0;
    } else if (this.played && /^(STOPPED|NO_MEDIA_PRESENT)$/.test(status.state)) {
      // Stopped at the TV, or the film ran out. Some sets say this for a moment
      // while they jump, so believe it the second time. Either way the reply
      // reads 0:00, so the place already known is the one to keep.
      this.stoppedPolls += 1;
      if (this.stoppedPolls > 1) this.finish(true);
      return;
    } else if (
      status.state !== "TRANSITIONING" && Date.now() - this.loadedAt > NEVER_STARTED_MS
    ) {
      const { device, media } = this.state;
      this.generation += 1;
      this.startTarget = null;
      this.update({
        phase: "error",
        status: null,
        media: null,
        error: device != null && media != null ? turnedDown(device, media) : null,
      });
      if (media != null && device != null) {
        void this.bridge.control(device, "stop").catch(() => {});
      }
      return;
    }
    this.statusAt = Date.now();
    this.update({
      status,
      error: null,
      ...(status.volume != null && Date.now() - this.volumeTouchedAt > VOLUME_SETTLE_MS
        ? { volume: status.volume }
        : null),
    });
    if (running && Date.now() - this.reportedAt >= REPORT_INTERVAL_MS) this.report();
  }

  private update(next: Partial<CastState> | CastState): void {
    this.state = { ...this.state, ...next };
    setCastLive(this.state.phase === "casting");
    this.listeners.forEach((listener) => listener());
    this.syncPolling();
  }

  private syncPolling(): void {
    // While the film is being moved to its start, that loop asks instead.
    const everyMs =
      this.state.phase !== "casting" || this.state.device == null || this.startTarget != null
        ? 0
        : this.environment.hidden() || this.environment.parked()
          ? this.awayIntervalMs
          : this.pollIntervalMs;
    if (everyMs === this.pollEveryMs) return;
    this.clearPolling();
    if (everyMs === 0) return;
    this.pollEveryMs = everyMs;
    if (everyMs === this.pollIntervalMs) void this.pollStatus();
    this.pollTimer = this.environment.setInterval(
      () => void this.pollStatus(),
      everyMs,
    );
  }

  private clearPolling(): void {
    this.pollEveryMs = 0;
    if (this.pollTimer == null) return;
    this.environment.clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private async pollStatus(): Promise<void> {
    const device = this.state.device;
    const generation = this.generation;
    if (this.pollInFlight || device == null || this.state.phase !== "casting") return;
    this.pollInFlight = true;
    const askedAt = Date.now();
    try {
      const status = await this.bridge.status(device);
      // An answer given before the viewer's latest press would undo it on screen.
      if (generation === this.generation && this.statusAt <= askedAt) this.applyStatus(status);
    } catch (error) {
      if (generation === this.generation) this.update({ error: problem(error, device) });
    } finally {
      this.pollInFlight = false;
    }
  }
}

export const castController = new CastController();

export function useCastState(): CastState {
  return useSyncExternalStore(
    castController.subscribe,
    castController.getSnapshot,
    castController.getSnapshot,
  );
}
