// Per-session HLS transcode job registry + lifecycle (Phase 3b).
//
// One ffmpeg process per stream session, producing a bounded H.264/AAC VOD HLS
// ladder into a per-session temp dir under the data dir. The registry owns
// the process + temp-dir lifecycle so there are no zombie ffmpegs or orphaned
// dirs: a boot sweep cleans crash leftovers, an idle/expiry reaper kills
// abandoned jobs, and stop() (wired to the app's onClose) tears everything down.
//
// Only constructed/started when transcoding is active (operator flag on AND
// ffmpeg present) - so it has zero cost in the default (off) configuration.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ChildProcess } from "node:child_process";
import type { AppDatabase } from "./db.js";
import type { ServerConfig } from "./types.js";
import {
  parseWebVttCueBlocks,
  TRANSCODE_SEGMENT_SECONDS,
  TRANSCODE_SUBTITLE_PLAYLIST_PATTERN,
  type WebVttCueBlock,
} from "./transcodeHls.js";
import type {
  Transcoder,
  TranscoderAudioTrack,
  TranscoderStreamProbe,
  TranscodeVideoEncoder,
} from "./transcode.js";
import {
  STREAM_PROBE_FAST_TIMEOUT_MS,
  STREAM_PROBE_RETRY_TIMEOUT_MS,
} from "./transcode.js";
import { readInitialMpegTsVideoPresentationTimestamp } from "./transcodeTsClock.js";

export const MANIFEST_NAME = "stream.m3u8";
/** How many earlier WebVTT fragments a served fragment checks for cues that
 *  are still showing. Dialogue cues last seconds; a much longer caption that
 *  began over a minute earlier in the same stream is not repeated. */
const SUBTITLE_CARRY_LOOKBACK_FRAGMENTS = 10;
const IDLE_MS = 120_000;
const REAP_INTERVAL_MS = 30_000;
const KILL_GRACE_MS = 3000;
const RETIRED_ASSET_GRACE_MS = 30_000;
const PROBE_CACHE_IDLE_MS = 5 * 60_000;
const FAILED_PROBE_RETRY_COOLDOWN_MS = 5_000;
const MAX_PROBE_CACHE_ENTRIES = 64;
const PROBE_FAST_CALLER_TIMEOUT_MS = 6_000;
const PROBE_RETRY_CALLER_TIMEOUT_MS = 17_000;

/** Legacy client profile names retained for older app versions. */
export type TranscodeClientProfile = "adaptive" | "high" | "data-saver";
/** Public, allowlisted server-optimized playback qualities. */
export type TranscodeQuality = "auto" | "1080p" | "720p" | "480p" | "360p";
export const TRANSCODE_QUALITIES: readonly TranscodeQuality[] = [
  "auto",
  "1080p",
  "720p",
  "480p",
  "360p",
] as const;

/** Keep the original profile contract stable while all new callers use quality. */
export function qualityForProfile(profile: TranscodeClientProfile): TranscodeQuality {
  switch (profile) {
    case "high":
      return "1080p";
    case "data-saver":
      return "480p";
    default:
      return "auto";
  }
}

export function isTranscodeQuality(value: unknown): value is TranscodeQuality {
  return typeof value === "string" && (TRANSCODE_QUALITIES as readonly string[]).includes(value);
}
export type TranscodeHdrPolicy = "auto" | "preserve" | "tone-map";
export interface HlsTranscodeOptions {
  profile?: TranscodeClientProfile;
  /** Explicit quality takes precedence over the legacy profile. */
  quality?: TranscodeQuality;
  startSeconds?: number;
  /** Zero-based source audio-stream index. Never a global ffmpeg stream specifier. */
  audioTrack?: number;
  hdrPolicy?: TranscodeHdrPolicy;
  /** Preserve the first embedded subtitle track as a WebVTT HLS rendition. */
  preserveSubtitles?: boolean;
  videoEncoder?: TranscodeVideoEncoder;
  /** Internal result of the source probe. Defaults true for injected test
   * transcoders and backwards-compatible custom implementations. */
  includeAudio?: boolean;
  /** Internal stream-table probe result. */
  includeSubtitle?: boolean;
  /** Internal validated, unrotated source probe. Unknown retains the full ladder. */
  sourceVideoHeight?: number | null;
}

const AUTO_RENDITIONS = [
  { name: "1080p", height: 1080, video: "8000k", audio: "192k" },
  { name: "720p", height: 720, video: "4500k", audio: "160k" },
  { name: "480p", height: 480, video: "1800k", audio: "128k" },
  { name: "360p", height: 360, video: "700k", audio: "96k" },
] as const;

function autoRenditions(height: number | null | undefined) {
  if (height == null || !Number.isInteger(height) || height <= 0 || height > 16_384) {
    return AUTO_RENDITIONS.slice();
  }
  // Keep one source-sized top rendition and every genuinely smaller rendition.
  const top = AUTO_RENDITIONS.findIndex((level, index) =>
    index === AUTO_RENDITIONS.length - 1 || height > AUTO_RENDITIONS[index + 1]!.height);
  return AUTO_RENDITIONS.slice(top);
}

export interface TranscodeSourceInfo {
  audioTracks: TranscoderAudioTrack[] | null;
  durationSeconds: number | null;
}

export interface TranscodeSourceInfoOptions {
  retryFailed?: boolean;
  signal?: AbortSignal;
}

export interface TranscodeJobLifecycle {
  signal?: AbortSignal;
}

function preparationCancelled(): Error {
  return Object.assign(new Error("The transcode preparation was cancelled."), {
    name: "AbortError", code: "TRANSCODE_PREPARATION_CANCELLED", statusCode: 499,
  });
}

function encoderArgs(
  encoder: TranscodeVideoEncoder,
  bitrates: readonly string[],
  heights: readonly number[],
): string[] {
  const result: string[] = [];
  for (let index = 0; index < bitrates.length; index += 1) {
    const bitrate = bitrates[index]!;
    result.push(`-c:v:${index}`, encoder);
    if (encoder === "libx264") {
      result.push(`-preset:v:${index}`, heights[index]! <= 480 ? "superfast" : "veryfast", `-crf:v:${index}`, "25");
    } else if (encoder === "h264_nvenc") {
      result.push(`-preset:v:${index}`, "p4", `-cq:v:${index}`, "27");
    } else if (encoder === "h264_qsv") {
      result.push(`-global_quality:v:${index}`, "27");
    }
    result.push(
      `-b:v:${index}`,
      bitrate,
      `-maxrate:v:${index}`,
      bitrate,
      `-bufsize:v:${index}`,
      `${Number.parseInt(bitrate, 10) * 2}k`,
      `-pix_fmt:v:${index}`,
      "yuv420p",
      `-profile:v:${index}`,
      "main",
    );
  }
  return result;
}

function toneMapPrefix(policy: TranscodeHdrPolicy): string {
  if (policy !== "tone-map") return "";
  return "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,";
}

// Optimized playback trades high-frame-rate output for producer headroom. Keep
// known lower rates intact; unknown nominal rates still need a valid fps value.
const OPTIMIZED_MAX_FRAME_RATE = 30;
const OPTIMIZED_FRAME_RATE_FILTER = `fps=fps='if(gt(source_fps,0),min(source_fps,${OPTIMIZED_MAX_FRAME_RATE}),${OPTIMIZED_MAX_FRAME_RATE})'`;
// At 30 fps, a 144-frame GOP inserts a keyframe at 4.8 seconds. After a
// nonzero seek with preserved subtitle timestamps, the HLS muxer can split
// there and again 1.2 seconds later. Keep the encoder's cap at the full HLS
// cadence; time-based keyframes still control segmenting at lower rates.
const OPTIMIZED_MAX_GOP = String(OPTIMIZED_MAX_FRAME_RATE * TRANSCODE_SEGMENT_SECONDS);

function optimizedScaleFlags(height: number): string {
  // Low-resolution optimized playback favors producer headroom. Keep higher
  // quality selections on the existing scaler rather than weakening them.
  return height <= 480 ? ":flags=fast_bilinear" : "";
}

/** The whole-second input seek FFmpeg receives (0 means none). */
function normalizedStartSeconds(options: HlsTranscodeOptions): number {
  return options.startSeconds != null &&
    Number.isFinite(options.startSeconds) &&
    options.startSeconds > 0
    ? Math.min(86_400, Math.floor(options.startSeconds))
    : 0;
}

/** Build seek-aware HLS without duplicate source-sized Auto encodes. Unknown
 * source dimensions retain the full ladder; fixed qualities stay unchanged.
 * The source is never upscaled. */
function buildHlsArgs(
  upstreamUrl: string,
  dir: string,
  options: HlsTranscodeOptions = {},
  ladder = autoRenditions(options.sourceVideoHeight),
): string[] {
  const quality = options.quality ?? qualityForProfile(options.profile ?? "adaptive");
  const startSeconds = normalizedStartSeconds(options);
  const hdrPolicy = options.hdrPolicy ?? "auto";
  const encoder = options.videoEncoder ?? "libx264";
  const includeAudio = options.includeAudio !== false;
  const audioTrack =
    options.audioTrack != null &&
    Number.isInteger(options.audioTrack) &&
    options.audioTrack >= 0 &&
    options.audioTrack < 32
      ? options.audioTrack
      : 0;
  const audioMap = `0:a:${audioTrack}`;
  const includeSubtitle =
    options.preserveSubtitles === true && options.includeSubtitle === true;
  const args = [
    "-nostdin",
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
  ];
  // Resume short, seekable HTTP reads without looping EOF or restarting streams.
  if (/^https?:\/\//i.test(upstreamUrl)) {
    args.push(
      "-reconnect", "1",
      "-reconnect_on_network_error", "1",
      "-reconnect_delay_max", "5",
    );
  }
  // Keep VIDEO and WebVTT in the same input clock domain, including at zero
  // start. Otherwise input normalization can shift only the generated cues.
  if (includeSubtitle) args.push("-copyts");
  if (startSeconds > 0) {
    args.push("-ss", String(startSeconds));
  }
  args.push(
    "-i",
    upstreamUrl,
  );

  if (quality === "auto") {
    const prefix = toneMapPrefix(hdrPolicy);
    // Drop surplus frames once, before per-rendition scaling or tone mapping.
    const input = `[0:v:0]${OPTIMIZED_FRAME_RATE_FILTER},`;
    const split = ladder.length === 1 ? "" :
      `${input}split=${ladder.length}${ladder.map((level) => `[v${level.height}i]`).join("")};`;
    const filters = ladder.map((level) =>
      `${ladder.length === 1 ? input : `[v${level.height}i]`}${prefix}scale=w=-2:h='min(${level.height},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2${optimizedScaleFlags(level.height)}[v${level.height}]`).join(";");
    args.push(
      "-filter_complex",
      split + filters,
      ...ladder.flatMap((level) => ["-map", `[v${level.height}]`]),
      ...(includeAudio ? ladder.flatMap(() => ["-map", audioMap]) : []),
      ...(includeSubtitle ? ["-map", "0:s:0"] : []),
      ...encoderArgs(encoder, ladder.map((level) => level.video), ladder.map((level) => level.height)),
      ...(includeAudio
        ? [
            "-c:a",
            "aac",
            ...ladder.flatMap((level, index) => [`-b:a:${index}`, level.audio]),
            "-ac",
            "2",
          ]
        : []),
      ...(includeSubtitle ? ["-c:s", "webvtt"] : []),
      "-g",
      OPTIMIZED_MAX_GOP,
      "-keyint_min",
      OPTIMIZED_MAX_GOP,
      "-sc_threshold",
      "0",
      "-force_key_frames",
      `expr:gte(t,n_forced*${TRANSCODE_SEGMENT_SECONDS})`,
      ...(includeSubtitle ? [] : ["-sn"]),
      "-dn",
      "-max_muxing_queue_size",
      "1024",
      // Preserve the shared output clock in both HLS and its inner TS muxer.
      ...(includeSubtitle ? [
        "-avoid_negative_ts", "disabled",
        "-hls_segment_options", "mpegts_copyts=1:avoid_negative_ts=disabled",
      ] : []),
      "-f",
      "hls",
      "-hls_time",
      String(TRANSCODE_SEGMENT_SECONDS),
      "-hls_playlist_type",
      "event",
      "-hls_list_size",
      "0",
      "-master_pl_name",
      MANIFEST_NAME,
      "-var_stream_map",
      ladder.map((level, index) => `v:${index}${includeAudio ? `,a:${index}` : ""}${includeSubtitle && index === 0 ? ",s:0,sgroup:subs" : ""},name:${level.name}`).join(" "),
      ...(includeSubtitle
        ? ["-hls_subtitle_path", join(dir, TRANSCODE_SUBTITLE_PLAYLIST_PATTERN)]
        : []),
      "-hls_segment_filename",
      join(dir, "%v_seg_%05d.ts"),
      join(dir, "%v.m3u8"),
    );
  } else {
    const fixed = {
      "1080p": { height: 1080, videoBitrate: "8000k", audioBitrate: "192k" },
      "720p": { height: 720, videoBitrate: "4500k", audioBitrate: "160k" },
      "480p": { height: 480, videoBitrate: "1800k", audioBitrate: "96k" },
      "360p": { height: 360, videoBitrate: "700k", audioBitrate: "64k" },
    }[quality];
    const videoFilter =
      `${OPTIMIZED_FRAME_RATE_FILTER},${toneMapPrefix(hdrPolicy)}scale=w=-2:h='min(${fixed.height},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2${optimizedScaleFlags(fixed.height)}`;
    args.push(
      "-map",
      "0:v:0",
      ...(includeAudio ? ["-map", audioMap] : []),
      ...(includeSubtitle ? ["-map", "0:s:0"] : []),
      "-vf",
      videoFilter,
      ...encoderArgs(encoder, [fixed.videoBitrate], [fixed.height]),
      ...(includeAudio
        ? [
            "-c:a",
            "aac",
            "-b:a",
            fixed.audioBitrate,
            "-ac",
            "2",
          ]
        : []),
      ...(includeSubtitle ? ["-c:s", "webvtt"] : []),
      "-g",
      OPTIMIZED_MAX_GOP,
      "-keyint_min",
      OPTIMIZED_MAX_GOP,
      "-sc_threshold",
      "0",
      "-force_key_frames",
      `expr:gte(t,n_forced*${TRANSCODE_SEGMENT_SECONDS})`,
      ...(includeSubtitle ? [] : ["-sn"]),
      "-dn",
      "-max_muxing_queue_size",
      "1024",
      ...(includeSubtitle ? [
        "-avoid_negative_ts", "disabled",
        "-hls_segment_options", "mpegts_copyts=1:avoid_negative_ts=disabled",
      ] : []),
      "-f",
      "hls",
      "-hls_time",
      String(TRANSCODE_SEGMENT_SECONDS),
      "-hls_playlist_type",
      "event",
      "-hls_list_size",
      "0",
      "-master_pl_name",
      MANIFEST_NAME,
      "-var_stream_map",
      includeAudio
        ? includeSubtitle
          ? `v:0,a:0,s:0,sgroup:subs,name:${quality}`
          : `v:0,a:0,name:${quality}`
        : includeSubtitle
          ? `v:0,s:0,sgroup:subs,name:${quality}`
          : `v:0,name:${quality}`,
      ...(includeSubtitle
        ? ["-hls_subtitle_path", join(dir, TRANSCODE_SUBTITLE_PLAYLIST_PATTERN)]
        : []),
      "-hls_segment_filename",
      join(dir, "%v_seg_%05d.ts"),
      join(dir, "%v.m3u8"),
    );
  }
  return args;
}

export function hlsArgs(
  upstreamUrl: string,
  dir: string,
  options: HlsTranscodeOptions = {},
): string[] {
  return buildHlsArgs(upstreamUrl, dir, options);
}

interface Job {
  children: ChildProcess[];
  dir: string;
  fingerprint: string;
  lastAccess: number;
  failed: boolean;
  cancelled: boolean;
  disposed: boolean;
  disposal?: Promise<void>;
  assetGeneration: string;
  lifecycleGeneration: number;
  startSeconds: number;
  subtitleVideoMpegTsTimestamp: number | null;
  /** Cues still showing at the start point (see createJob). */
  carriedSubtitleCues: readonly WebVttCueBlock[];
}

interface PendingJob {
  fingerprint: string;
  promise: Promise<string>;
  controller: AbortController;
  waiters: Set<symbol>;
  cancelled: boolean;
  published: boolean;
  /** Assigned immediately after FFmpeg has spawned so lifecycle operations own it. */
  job?: Job;
}

interface StreamProbeCacheEntry {
  upstreamUrl: string;
  promise: Promise<TranscoderStreamProbe | null>;
  settle: (value: TranscoderStreamProbe | null) => void;
  controller: AbortController;
  lastAccess: number;
  state: "pending" | "succeeded" | "failed";
  settledAt: number | null;
  waiters: number;
  invalidated: boolean;
}

export class TranscodeRegistry {
  private lifecycle: "open" | "closing" | "closed" = "open";
  private stopPromise: Promise<void> | null = null;
  private readonly jobs = new Map<string, Job>();
  private readonly generationReleases = new Map<string, { generation: string; closed: boolean; job?: Job; result?: "released" | "conflict" | "unconfirmed"; promise: Promise<"released" | "conflict" | "unconfirmed"> }>();
  private readonly childSessions = new WeakMap<ChildProcess, string>();
  /** Ready replacements remain inert until a client reads their rendition. */
  private readonly prepared = new Map<string, Job>();
  /** Child processes remain here until Node reports exit or close.
   * Completed jobs keep their cached assets in `jobs`, but no longer consume
   * an execution slot. Conversely, a disposed child still consumes a slot
   * until the OS has actually reported its termination. */
  private readonly liveChildren = new Set<ChildProcess>();
  private readonly childExits = new WeakMap<ChildProcess, Promise<void>>();
  // In-flight job creations keyed by session, so concurrent ensureJob() calls
  // for the same session share ONE creation instead of racing (which would
  // orphan an ffmpeg + temp dir and bypass the maxTranscodes cap).
  private readonly pending = new Map<string, PendingJob>();
  /** Recently promoted output directories remain readable briefly so a player
   * can finish in-flight manifest and segment requests during a safe swap. */
  private readonly retired = new Map<string, Job[]>();
  /** Invalidate staging jobs when a session is revoked or the registry stops. */
  private readonly generations = new Map<string, number>();
  /** One bounded ffprobe per stream session. The same result drives both the
   * client inventory and FFmpeg job construction, avoiding duplicate reads of
   * short-lived provider URLs. */
  private readonly streamProbes = new Map<string, StreamProbeCacheEntry>();
  private activeProbes = 0;
  private reaper: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: AppDatabase,
    private readonly config: ServerConfig,
    private readonly transcoder: Transcoder,
  ) {}

  private activeWorkCount(ownReservation?: PendingJob): number {
    let pendingReservations = 0;
    for (const pending of this.pending.values()) {
      if (pending !== ownReservation && pending.job == null) pendingReservations += 1;
    }
    return this.liveChildren.size + pendingReservations + this.activeProbes;
  }

  private trackChild(child: ChildProcess, sessionId: string): void {
    this.childSessions.set(child, sessionId);
    this.liveChildren.add(child);
    let resolveExit!: () => void;
    this.childExits.set(child, new Promise<void>((resolve) => { resolveExit = resolve; }));
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      this.liveChildren.delete(child);
      resolveExit();
    };
    // `exit` is the process-capacity boundary. `close` follows after stdio is
    // closed and is also emitted after a spawn error. An `error` alone can mean
    // a later kill/send failure, so it must not prematurely release a process
    // that has not actually terminated.
    child.once("exit", finish);
    child.once("close", finish);
  }

  /** Boot sweep (rm temp dirs left by a previous crash) + start the idle/expiry
   *  reaper. Only called when transcoding is active. */
  start(): void {
    if (this.lifecycle !== "open") return;
    const rows = this.db.sqlite
      .prepare("SELECT transcode_dir FROM stream_sessions WHERE transcode_dir IS NOT NULL")
      .all() as Array<{ transcode_dir: string | null }>;
    for (const r of rows) {
      if (r.transcode_dir != null) {
        void rm(r.transcode_dir, { recursive: true, force: true }).catch(() => {});
      }
    }
    this.db.sqlite.prepare("UPDATE stream_sessions SET transcode_dir = NULL").run();
    this.reaper = setInterval(() => this.reap(), REAP_INTERVAL_MS);
    this.reaper.unref?.();
  }

  stop(): Promise<void> {
    if (this.stopPromise != null) return this.stopPromise;
    this.lifecycle = "closing";
    this.stopPromise = this.finishStop();
    return this.stopPromise;
  }

  private async finishStop(): Promise<void> {
    if (this.reaper != null) {
      clearInterval(this.reaper);
      this.reaper = null;
    }
    for (const [id, probe] of this.streamProbes) {
      this.invalidateProbe(id, probe);
    }
    const pendingCreations = [...this.pending.values()].map((entry) => entry.promise);
    const ids = new Set([
      ...this.jobs.keys(),
      ...this.prepared.keys(),
      ...this.pending.keys(),
      ...this.retired.keys(),
    ]);
    try {
      await Promise.all([...ids].map((id) => this.kill(id)));
      await Promise.all(pendingCreations.map((creation) => creation.catch(() => undefined)));
      await Promise.all([...this.generationReleases.values()].map((release) => release.promise));
    } finally {
      this.generationReleases.clear();
      this.lifecycle = "closed";
    }
  }

  private invalidateProbe(
    sessionId: string,
    entry: StreamProbeCacheEntry,
  ): void {
    if (this.streamProbes.get(sessionId) === entry) {
      this.streamProbes.delete(sessionId);
    }
    if (entry.invalidated) return;
    entry.invalidated = true;
    entry.settle(null);
    entry.controller.abort();
  }

  private waitForProbe(
    sessionId: string,
    entry: StreamProbeCacheEntry,
    options: TranscodeSourceInfoOptions,
  ): Promise<TranscoderStreamProbe | null> {
    if (entry.state !== "pending") return entry.promise;
    const timeoutMs = options.retryFailed === true
      ? PROBE_RETRY_CALLER_TIMEOUT_MS
      : PROBE_FAST_CALLER_TIMEOUT_MS;
    entry.waiters += 1;
    return new Promise((resolve) => {
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (
        value: TranscoderStreamProbe | null,
        detached: boolean,
      ) => {
        if (finished) return;
        finished = true;
        if (timer != null) clearTimeout(timer);
        options.signal?.removeEventListener("abort", detach);
        entry.waiters = Math.max(0, entry.waiters - 1);
        if (
          detached &&
          entry.waiters === 0 &&
          entry.state === "pending" &&
          this.streamProbes.get(sessionId) === entry
        ) {
          this.invalidateProbe(sessionId, entry);
        }
        resolve(value);
      };
      const detach = () => finish(null, true);
      timer = setTimeout(detach, timeoutMs);
      timer.unref?.();
      options.signal?.addEventListener("abort", detach, { once: true });
      if (options.signal?.aborted === true) {
        detach();
        return;
      }
      void entry.promise.then((value) => finish(value, false));
    });
  }

  private probeStreams(
    sessionId: string,
    upstreamUrl: string,
    options: TranscodeSourceInfoOptions & { reservation?: PendingJob } = {},
  ): Promise<TranscoderStreamProbe | null> {
    if (this.lifecycle !== "open" || options.signal?.aborted === true) {
      return Promise.resolve(null);
    }
    const now = Date.now();
    const cached = this.streamProbes.get(sessionId);
    let retryingFailed = false;
    if (cached?.upstreamUrl === upstreamUrl) {
      cached.lastAccess = now;
      retryingFailed =
        options.retryFailed === true &&
        cached.state === "failed" &&
        cached.settledAt != null &&
        now - cached.settledAt >= FAILED_PROBE_RETRY_COOLDOWN_MS;
      if (!retryingFailed) return this.waitForProbe(sessionId, cached, options);
    } else if (cached != null) {
      this.invalidateProbe(sessionId, cached);
    }
    // ffprobe is an external process too. Count it against the same global
    // admission budget as active and warming ffmpeg jobs so opening audio menus
    // across many sessions cannot bypass maxTranscodes.
    // A job's own probe runs inside the slot that job already reserved, so it
    // does not count that reservation against itself. Otherwise a server
    // limited to one transcode could never read the stream table and would
    // drop embedded subtitles from every optimized stream.
    if (
      this.activeWorkCount(options.reservation) >= this.config.maxTranscodes ||
      (this.streamProbes.size >= MAX_PROBE_CACHE_ENTRIES && !retryingFailed)
    ) {
      // Keep an eligible failed entry in place unless its replacement reserves
      // the normal process budget. This avoids an eviction gap that could turn
      // a later ordinary read into an automatic retry.
      return retryingFailed
        ? this.waitForProbe(sessionId, cached!, options)
        : Promise.resolve(null);
    }
    this.activeProbes += 1;
    let resolveProbe: (value: TranscoderStreamProbe | null) => void = () => {};
    let callersSettled = false;
    const promise = new Promise<TranscoderStreamProbe | null>((resolve) => {
      resolveProbe = resolve;
    });
    const settle = (value: TranscoderStreamProbe | null) => {
      if (callersSettled) return;
      callersSettled = true;
      resolveProbe(value);
    };
    const entry: StreamProbeCacheEntry = {
      upstreamUrl,
      promise,
      settle,
      controller: new AbortController(),
      lastAccess: now,
      state: "pending",
      settledAt: null,
      waiters: 0,
      invalidated: false,
    };
    // Publish the pending entry before the adapter is called. Test adapters can
    // settle synchronously, and concurrent callers must still share this exact
    // promise without resurrecting an entry removed by kill().
    this.streamProbes.set(sessionId, entry);
    let adapterSettled = false;
    let childReported = false;
    let childClosed = false;
    let admissionReleased = false;
    const releaseAdmission = () => {
      if (
        admissionReleased ||
        !adapterSettled ||
        (childReported && !childClosed)
      ) {
        return;
      }
      admissionReleased = true;
      this.activeProbes = Math.max(0, this.activeProbes - 1);
    };
    const onSpawn = (child: ChildProcess) => {
      if (childReported) {
        entry.controller.abort();
        return;
      }
      childReported = true;
      child.once("close", () => {
        childClosed = true;
        releaseAdmission();
      });
    };
    const finish = (value: TranscoderStreamProbe | null) => {
      if (adapterSettled) return;
      adapterSettled = true;
      releaseAdmission();
      if (
        entry.invalidated ||
        this.streamProbes.get(sessionId) !== entry
      ) {
        settle(null);
        return;
      }
      entry.state = value == null ? "failed" : "succeeded";
      entry.settledAt = Date.now();
      settle(value);
    };
    if (this.transcoder.probeStreams == null) {
      finish(null);
      return this.waitForProbe(sessionId, entry, options);
    }
    try {
      void this.transcoder.probeStreams(upstreamUrl, {
        timeoutMs: options.retryFailed === true
          ? STREAM_PROBE_RETRY_TIMEOUT_MS
          : STREAM_PROBE_FAST_TIMEOUT_MS,
        signal: entry.controller.signal,
        onSpawn,
      }).then(
        (value) => finish(value),
        () => finish(null),
      );
    } catch {
      entry.controller.abort();
      finish(null);
    }
    return this.waitForProbe(sessionId, entry, options);
  }

  async audioTracksFor(
    sessionId: string,
    upstreamUrl: string,
  ): Promise<TranscoderAudioTrack[] | null> {
    return (await this.sourceInfoFor(sessionId, upstreamUrl)).audioTracks;
  }

  async subtitleAvailableFor(
    sessionId: string,
    upstreamUrl: string,
    options: TranscodeSourceInfoOptions = {},
  ): Promise<boolean | null> {
    const probe = await this.probeStreams(sessionId, upstreamUrl, options);
    return probe == null ? null : probe.subtitle === true;
  }

  /** Language of the subtitle track that preserved subtitles come from. */
  async subtitleLanguageFor(
    sessionId: string,
    upstreamUrl: string,
    options: TranscodeSourceInfoOptions = {},
  ): Promise<string | null> {
    const probe = await this.probeStreams(sessionId, upstreamUrl, options);
    return probe?.subtitleLanguage ?? null;
  }

  async sourceInfoFor(
    sessionId: string,
    upstreamUrl: string,
    options: TranscodeSourceInfoOptions = {},
  ): Promise<TranscodeSourceInfo> {
    const probe = await this.probeStreams(sessionId, upstreamUrl, options);
    const durationSeconds = probe?.durationSeconds;
    return {
      audioTracks:
        probe?.audioTracks == null
          ? null
          : probe.audioTracks.map((track) => ({ ...track })),
      durationSeconds:
        typeof durationSeconds === "number" &&
        Number.isFinite(durationSeconds) &&
        durationSeconds > 0 &&
        durationSeconds <= 86_400
          ? durationSeconds
          : null,
    };
  }

  /** Kill jobs whose session is gone/revoked/expired, or idle (client left). */
  private reap(): void {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    for (const [id, release] of this.generationReleases) {
      const row = this.db.sqlite.prepare("SELECT revoked_at, expires_at FROM stream_sessions WHERE id = ?").get(id) as { revoked_at: string | null; expires_at: string | null } | undefined;
      // Keep a still-running child's fence even after authorization expires.
      // Such entries are bounded by process admission, not retained sessions.
      if (release.result != null && ![...this.liveChildren].some(child => this.childSessions.get(child) === id) &&
          (row == null || row.revoked_at != null || (row.expires_at != null && row.expires_at <= nowIso))) {
        this.generationReleases.delete(id);
      }
    }
    for (const [id, job] of [...this.jobs.entries()]) {
      const row = this.db.sqlite
        .prepare("SELECT revoked_at, expires_at FROM stream_sessions WHERE id = ?")
        .get(id) as { revoked_at: string | null; expires_at: string | null } | undefined;
      const dead =
        row == null ||
        row.revoked_at != null ||
        (row.expires_at != null && row.expires_at <= nowIso) ||
        now - job.lastAccess > IDLE_MS;
      if (dead) void this.kill(id);
    }
    for (const [id, job] of [...this.prepared.entries()]) {
      const row = this.db.sqlite
        .prepare("SELECT revoked_at, expires_at FROM stream_sessions WHERE id = ?")
        .get(id) as { revoked_at: string | null; expires_at: string | null } | undefined;
      if (row == null || row.revoked_at != null || (row.expires_at != null && row.expires_at <= nowIso)) {
        void this.kill(id);
      } else if (now - job.lastAccess > IDLE_MS && this.prepared.get(id) === job) {
        this.prepared.delete(id);
        job.cancelled = true;
        void this.disposeJob(id, job, false);
      }
    }
    for (const id of this.pending.keys()) {
      const row = this.db.sqlite
        .prepare("SELECT revoked_at, expires_at FROM stream_sessions WHERE id = ?")
        .get(id) as { revoked_at: string | null; expires_at: string | null } | undefined;
      if (row == null || row.revoked_at != null || (row.expires_at != null && row.expires_at <= nowIso)) {
        void this.kill(id);
      }
    }
    for (const [id, probe] of this.streamProbes) {
      const row = this.db.sqlite
        .prepare("SELECT revoked_at, expires_at FROM stream_sessions WHERE id = ?")
        .get(id) as { revoked_at: string | null; expires_at: string | null } | undefined;
      if (
        row == null ||
        row.revoked_at != null ||
        (row.expires_at != null && row.expires_at <= nowIso) ||
        now - probe.lastAccess > PROBE_CACHE_IDLE_MS
      ) {
        this.invalidateProbe(id, probe);
      }
    }
  }

  /** Recovery relinquishes exactly one current generation, not its session's
   * other prepared/pending/retired work. A tombstone prevents late GETs from
   * resurrecting a released producer while a fresh session is resolving.
   * `closed` means the viewer closed the film: nothing replaces it, and the
   * same session may start a new encoder later. */
  releaseGeneration(sessionId: string, generation: string, closed = false): Promise<"released" | "conflict" | "unconfirmed"> {
    if (this.lifecycle !== "open") return Promise.resolve("conflict");
    const prior = this.generationReleases.get(sessionId);
    const job = this.jobs.get(sessionId);
    if (this.prepared.has(sessionId) || this.pending.has(sessionId) || (job == null && this.retired.has(sessionId)) ||
        (job != null && (job.assetGeneration !== generation || job.disposed || job.cancelled))) {
      return Promise.resolve("conflict");
    }
    if (prior != null) {
      if (prior.generation !== generation || job != null) return Promise.resolve("conflict");
      if (prior.result !== "unconfirmed" || prior.job == null ||
          prior.job.children.some(child => this.liveChildren.has(child))) return prior.promise;
      // A later real exit can make an uncertain cleanup confirmable. Reuse
      // only this captured job, never a new current/prepared/pending producer.
      return this.finishGenerationRelease(sessionId, prior.generation, prior.job, prior.closed);
    }
    if (job == null && [...this.liveChildren].some(child => this.childSessions.get(child) === sessionId)) {
      return Promise.resolve("conflict");
    }
    if (job != null) {
      job.cancelled = true;
      this.jobs.delete(sessionId);
    }
    this.generations.set(sessionId, (this.generations.get(sessionId) ?? 0) + 1);
    return this.finishGenerationRelease(sessionId, generation, job, closed);
  }

  private finishGenerationRelease(sessionId: string, generation: string, job: Job | undefined, closed: boolean): Promise<"released" | "conflict" | "unconfirmed"> {
    let settle!: (value: "released" | "conflict" | "unconfirmed") => void;
    const promise = new Promise<"released" | "conflict" | "unconfirmed">((resolve) => { settle = resolve; });
    const entry: { generation: string; closed: boolean; job?: Job; result?: "released" | "conflict" | "unconfirmed"; promise: typeof promise } = { generation, closed, job, promise };
    this.generationReleases.set(sessionId, entry);
    void (async () => {
      if (job != null) {
        await this.disposeJob(sessionId, job, false);
        if (job.children.some((child) => this.liveChildren.has(child))) return "unconfirmed" as const;
        await rm(job.dir, { recursive: true, force: true });
        if (existsSync(job.dir)) return "unconfirmed" as const;
        this.db.sqlite.prepare("UPDATE stream_sessions SET transcode_dir = NULL WHERE id = ? AND transcode_dir = ?")
          .run(sessionId, job.dir);
      }
      // An already-reaped session with no owned work is a safe no-op. Its
      // unknown directory pointer is deliberately not inferred or cleared.
      return "released" as const;
    })().then(value => {
      entry.result = value;
      if (closed && value === "released" && this.generationReleases.get(sessionId) === entry) this.generationReleases.delete(sessionId);
      settle(value);
    }, () => { entry.result = "unconfirmed"; settle("unconfirmed"); });
    return promise;
  }

  async kill(sessionId: string): Promise<void> {
    const probe = this.streamProbes.get(sessionId);
    if (probe != null) this.invalidateProbe(sessionId, probe);
    this.generations.set(sessionId, (this.generations.get(sessionId) ?? 0) + 1);
    const prepared = this.prepared.get(sessionId);
    this.prepared.delete(sessionId);
    if (prepared != null) prepared.cancelled = true;
    const job = this.jobs.get(sessionId);
    if (job != null) {
      this.jobs.delete(sessionId);
      await this.disposeJob(sessionId, job, false);
    }
    if (prepared != null) await this.disposeJob(sessionId, prepared, false);
    const pending = this.pending.get(sessionId);
    const hadPendingJob = pending?.job != null;
    if (pending?.job != null) {
      pending.job.cancelled = true;
      await this.disposeJob(sessionId, pending.job, false);
      pending.job = undefined;
    }
    await pending?.promise.catch(() => undefined);
    const retired = this.retired.get(sessionId) ?? [];
    this.retired.delete(sessionId);
    await Promise.all(retired.map((item) => this.disposeJob(sessionId, item, false)));
    if (job != null || prepared != null || hadPendingJob || retired.length > 0) {
      try {
        this.db.sqlite.prepare("UPDATE stream_sessions SET transcode_dir = NULL WHERE id = ?").run(sessionId);
      } catch {
        /* db may be closing */
      }
    }
  }

  /** Stop one job and remove its staging/output directory. A replacement calls
   * this only after its successor has become the active job, so the database
   * pointer is never cleared while a new manifest is serving. */
  private disposeJob(
    sessionId: string,
    job: Job,
    clearSessionDir: boolean,
  ): Promise<void> {
    if (job.disposal != null) return job.disposal;
    job.disposed = true;
    job.disposal = this.finishDisposal(sessionId, job, clearSessionDir);
    return job.disposal;
  }

  private async finishDisposal(sessionId: string, job: Job, clearSessionDir: boolean): Promise<void> {
    const exited = Promise.all(job.children.map((child) => this.childExits.get(child)));
    try {
      for (const child of job.children) child.kill("SIGTERM");
    } catch {
      /* already stopped */
    }
    const force = setTimeout(() => {
      try {
        for (const child of job.children) {
          if (this.liveChildren.has(child)) child.kill("SIGKILL");
        }
      } catch {
        /* ignore */
      }
    }, KILL_GRACE_MS);
    force.unref?.();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const stopped = await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => {
        deadline = setTimeout(() => resolve(false), KILL_GRACE_MS + 1000);
      }),
    ]);
    clearTimeout(force);
    clearTimeout(deadline);
    if (!stopped) {
      // A signal is not process exit. Keep admission charged and remove output
      // only after a later actual exit, without holding callers indefinitely.
      void exited.then(() => rm(job.dir, { recursive: true, force: true })).catch(() => {});
      return;
    }
    await rm(job.dir, { recursive: true, force: true }).catch(() => {});
    if (clearSessionDir) {
      try {
        this.db.sqlite.prepare("UPDATE stream_sessions SET transcode_dir = NULL WHERE id = ?").run(sessionId);
      } catch {
        /* db may be closing */
      }
    }
  }

  private retireJob(sessionId: string, job: Job): void {
    try {
      for (const child of job.children) child.kill("SIGTERM");
    } catch {
      /* already stopped */
    }
    const entries = this.retired.get(sessionId) ?? [];
    entries.push(job);
    this.retired.set(sessionId, entries);
    const timer = setTimeout(() => {
      const current = this.retired.get(sessionId) ?? [];
      this.retired.set(sessionId, current.filter((item) => item !== job));
      if ((this.retired.get(sessionId)?.length ?? 0) === 0) {
        this.retired.delete(sessionId);
      }
      void this.disposeJob(sessionId, job, false);
    }, RETIRED_ASSET_GRACE_MS);
    timer.unref?.();
  }

  /** The output dir for a live job (touches lastAccess), or null. */
  dirFor(sessionId: string): string | null {
    const job = this.jobs.get(sessionId);
    if (job == null) return null;
    job.lastAccess = Date.now();
    return job.dir;
  }

  /** Renew only the current, still-live output. A lease never creates work or
   * extends the fixed grace period of a replaced generation. Authorization is
   * checked by the asset route before calling this method. */
  touchCurrentGeneration(sessionId: string, asset: string, generation: string): boolean {
    return this.touchGeneration(this.jobs.get(sessionId), asset, generation);
  }

  /** HEAD may retain a prepared rendition before the decoder's first GET.
   * Retention never activates output or retires another reader. */
  touchRetainedGeneration(sessionId: string, asset: string, generation: string): boolean {
    if (this.lifecycle !== "open") return false;
    const current = this.jobs.get(sessionId);
    const prepared = this.prepared.get(sessionId);
    const job = current?.assetGeneration === generation ? current
      : prepared?.assetGeneration === generation ? prepared : undefined;
    if (job != null && job === prepared &&
        job.lifecycleGeneration !== (this.generations.get(sessionId) ?? 0)) return false;
    return this.touchGeneration(job, asset, generation);
  }

  private touchGeneration(job: Job | undefined, asset: string, generation: string): boolean {
    const now = Date.now();
    if (
      job == null || job.assetGeneration !== generation ||
      job.failed || job.cancelled || job.disposed ||
      now - job.lastAccess > IDLE_MS ||
      !/^(?:1080p|720p|480p|360p)\.m3u8$/.test(asset) ||
      !existsSync(join(job.dir, asset))
    ) return false;
    job.lastAccess = now;
    return true;
  }

  generationFor(sessionId: string, dir: string): string | null {
    const candidates = [
      this.jobs.get(sessionId),
      this.prepared.get(sessionId),
      ...(this.retired.get(sessionId) ?? []),
    ];
    return candidates.find((job) => job?.dir === dir)?.assetGeneration ?? null;
  }

  dirForAsset(sessionId: string, asset: string, generation?: string, activatePrepared = false): string | null {
    const current = this.jobs.get(sessionId);
    const prepared = this.prepared.get(sessionId);
    const candidates = [current, prepared, ...(this.retired.get(sessionId) ?? [])]
      .filter((job): job is Job => job != null);
    const match = generation == null
      ? current
      : candidates.find((job) => job.assetGeneration === generation);
    const now = Date.now();
    // Retired output keeps its fixed grace, including intentional SIGTERM exit.
    if (match == null || match.disposed || match.cancelled ||
        ((match === current || match === prepared) && match.failed) ||
        (match === prepared && now - match.lastAccess > IDLE_MS) ||
        !existsSync(join(match.dir, asset))) return null;
    if (activatePrepared && match === prepared && generation === match.assetGeneration &&
        /^(?:1080p|720p|480p|360p)\.m3u8$/.test(asset)) {
      if (this.lifecycle !== "open" || match.lifecycleGeneration !== (this.generations.get(sessionId) ?? 0)) return null;
      const row = this.db.sqlite
        .prepare("SELECT revoked_at, expires_at FROM stream_sessions WHERE id = ?")
        .get(sessionId) as { revoked_at: string | null; expires_at: string | null } | undefined;
      if (row == null || row.revoked_at != null || (row.expires_at != null && row.expires_at <= new Date(now).toISOString())) return null;
      // Commit durable ownership before touching either live map or old reader.
      this.db.sqlite.prepare("UPDATE stream_sessions SET transcode_dir = ? WHERE id = ?").run(match.dir, sessionId);
      this.prepared.delete(sessionId);
      this.jobs.set(sessionId, match);
      if (current != null) this.retireJob(sessionId, current);
    }
    match.lastAccess = now;
    return match.dir;
  }

  startSecondsForAsset(sessionId: string, generation?: string): number | null {
    const candidates = [
      this.jobs.get(sessionId),
      this.prepared.get(sessionId),
      ...(this.retired.get(sessionId) ?? []),
    ].filter((job): job is Job => job != null);
    const match = generation == null
      ? candidates[0]
      : candidates.find((job) => job.assetGeneration === generation);
    return match?.startSeconds ?? null;
  }

  subtitleReadyForAsset(
    sessionId: string,
    generation?: string,
  ): boolean {
    const candidates = [
      this.jobs.get(sessionId),
      this.prepared.get(sessionId),
      ...(this.retired.get(sessionId) ?? []),
    ].filter((job): job is Job => job != null);
    const match = generation == null
      ? candidates[0]
      : candidates.find((job) => job.assetGeneration === generation);
    return match?.subtitleVideoMpegTsTimestamp != null;
  }

  /** Cues to add to a served WebVTT fragment: those that began before it,
   *  in an earlier fragment or before the stream's start point, and are still
   *  showing when it starts. FFmpeg writes a cue only into the fragment where
   *  it begins, and a player that turns subtitles on mid-stream loads only the
   *  fragment at the playhead, so a cue already on screen would never appear.
   *  Players drop a cue they already have, as HLS expects for cues that span
   *  fragments. */
  async subtitleCarryForAsset(
    sessionId: string,
    asset: string,
    generation?: string,
  ): Promise<readonly string[]> {
    const name = /^(1080p|720p|480p|360p)(\d{1,5})\.vtt$/.exec(asset);
    if (name == null) return [];
    const candidates = [
      this.jobs.get(sessionId),
      this.prepared.get(sessionId),
      ...(this.retired.get(sessionId) ?? []),
    ].filter((job): job is Job => job != null);
    const job = generation == null
      ? candidates[0]
      : candidates.find((entry) => entry.assetGeneration === generation);
    if (job == null) return [];
    const prefix = name[1]!;
    const index = Number(name[2]);
    let fragmentStartMs = Math.floor(job.startSeconds) * 1000;
    let earlier: WebVttCueBlock[] = [];
    if (index > 0) {
      let playlist: string;
      try {
        playlist = await readFile(join(job.dir, `${prefix}_subtitles.m3u8`), "utf8");
      } catch {
        return [];
      }
      const durations = [...playlist.matchAll(/^#EXTINF:(\d+(?:\.\d+)?)/gm)].map((match) => Number(match[1]));
      if (durations.length < index) return [];
      for (let i = 0; i < index; i += 1) fragmentStartMs += Math.round(durations[i]! * 1000);
      const first = Math.max(0, index - SUBTITLE_CARRY_LOOKBACK_FRAGMENTS);
      const files = await Promise.all(
        Array.from({ length: index - first }, (_, offset) =>
          readFile(join(job.dir, `${prefix}${first + offset}.vtt`), "utf8").catch(() => ""),
        ),
      );
      earlier = files.flatMap((file) => parseWebVttCueBlocks(file));
    }
    const blocks = [...job.carriedSubtitleCues, ...earlier]
      .filter((cue) => cue.start < fragmentStartMs && cue.end > fragmentStartMs)
      .map((cue) => cue.block);
    return [...new Set(blocks)];
  }

  /** Ensure an HLS job exists for this session and return its output dir once the
   *  manifest + first segment are available. Reuses a live job; otherwise spawns
   *  one (subject to the concurrency cap). */
  async ensureJob(
    sessionId: string,
    upstreamUrl: string,
    options: HlsTranscodeOptions = {},
    lifecycle: TranscodeJobLifecycle = {},
  ): Promise<string> {
    if (lifecycle.signal?.aborted === true) throw preparationCancelled();
    if (this.lifecycle !== "open") {
      throw Object.assign(new Error("The transcode registry is closed."), { statusCode: 410 });
    }
    // Someone who closed a film can open it again straight away, so wait for the
    // old encoder to go. Any other release is final for this session.
    const releasing = this.generationReleases.get(sessionId);
    if (releasing?.closed === true) await releasing.promise;
    if (this.generationReleases.has(sessionId)) {
      throw Object.assign(new Error("The transcode generation was released."), { statusCode: 410 });
    }
    const requestGeneration = this.generations.get(sessionId) ?? 0;
    const normalizedOptions: HlsTranscodeOptions = {
      profile: options.profile ?? "adaptive",
      quality: options.quality ?? qualityForProfile(options.profile ?? "adaptive"),
      startSeconds: Math.max(0, Math.floor(options.startSeconds ?? 0)),
      audioTrack:
        options.audioTrack != null && Number.isInteger(options.audioTrack)
          ? Math.min(31, Math.max(0, options.audioTrack))
          : 0,
      hdrPolicy: options.hdrPolicy ?? "auto",
      preserveSubtitles: options.preserveSubtitles === true,
      videoEncoder: options.videoEncoder ?? this.config.transcodeVideoEncoder,
    };
    const fingerprint = JSON.stringify(normalizedOptions);
    const existing = this.jobs.get(sessionId);
    if (existing != null && !existing.failed && existing.fingerprint === fingerprint) {
      existing.lastAccess = Date.now();
      return existing.dir;
    }
    const prepared = this.prepared.get(sessionId);
    if (prepared != null && !prepared.failed && !prepared.cancelled && !prepared.disposed &&
        prepared.fingerprint === fingerprint && Date.now() - prepared.lastAccess <= IDLE_MS) {
      prepared.lastAccess = Date.now();
      return prepared.dir;
    }
    // Coalesce concurrent creations for the same session into one promise.
    const inflight = this.pending.get(sessionId);
    if (inflight != null) {
      if (!inflight.cancelled && inflight.fingerprint === fingerprint) {
        return this.waitForCreation(sessionId, inflight, lifecycle.signal, true);
      }
      // A request changed profile/offset while the first FFmpeg startup was in
      // flight. Let that creation settle, then re-evaluate and replace it so we
      // never return a manifest for the wrong playback timeline.
      try {
        await this.waitForCreation(sessionId, inflight, lifecycle.signal, false);
      } catch {
        if (lifecycle.signal?.aborted) throw preparationCancelled();
      }
      if (
        this.lifecycle !== "open" ||
        (this.generations.get(sessionId) ?? 0) !== requestGeneration
      ) {
        throw Object.assign(new Error("The transcode session was closed."), { statusCode: 410 });
      }
      return this.ensureJob(sessionId, upstreamUrl, options, lifecycle);
    }
    const generation = requestGeneration;
    const pendingEntry: PendingJob = {
      fingerprint,
      promise: Promise.resolve(""),
      controller: new AbortController(),
      waiters: new Set(),
      cancelled: false,
      published: false,
    };
    const created = (async () => {
      if (prepared != null && this.prepared.get(sessionId) === prepared) {
        this.prepared.delete(sessionId);
        prepared.cancelled = true;
        await this.disposeJob(sessionId, prepared, false);
      }
      return this.createJob(
        sessionId,
        upstreamUrl,
        normalizedOptions,
        fingerprint,
        existing,
        generation,
        pendingEntry,
        (job) => {
          pendingEntry.job = job;
          if (
            this.lifecycle !== "open" ||
            (this.generations.get(sessionId) ?? 0) !== generation
          ) {
            job.cancelled = true;
            void this.disposeJob(sessionId, job, false);
          }
        },
      );
    })().finally(async () => {
      if (pendingEntry.cancelled && pendingEntry.job != null) {
        await this.disposeJob(sessionId, pendingEntry.job, false);
      }
      if (this.pending.get(sessionId) === pendingEntry) {
        this.pending.delete(sessionId);
      }
    });
    pendingEntry.promise = created;
    this.pending.set(sessionId, pendingEntry);
    return this.waitForCreation(sessionId, pendingEntry, lifecycle.signal, true);
  }

  private waitForCreation(sessionId: string, entry: PendingJob, signal: AbortSignal | undefined, owns: boolean): Promise<string> {
    const waiter = Symbol();
    if (owns) entry.waiters.add(waiter);
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (aborted: boolean, value?: string, error?: unknown) => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener("abort", abort);
        if (owns) entry.waiters.delete(waiter);
        if (aborted && owns && entry.waiters.size === 0 && !entry.published &&
          this.pending.get(sessionId) === entry) {
          entry.cancelled = true;
          entry.controller.abort();
          if (entry.job != null) {
            entry.job.cancelled = true;
            void this.disposeJob(sessionId, entry.job, false);
          }
        }
        if (aborted) reject(preparationCancelled());
        else if (error != null) reject(error);
        else resolve(value!);
      };
      const abort = () => finish(true);
      signal?.addEventListener("abort", abort, { once: true });
      void entry.promise.then((value) => finish(false, value), (error: unknown) => finish(false, undefined, error));
      if (signal?.aborted === true) abort();
    });
  }

  private async createJob(
    sessionId: string,
    upstreamUrl: string,
    options: HlsTranscodeOptions,
    fingerprint: string,
    previous: Job | undefined,
    generation: number,
    creation: PendingJob,
    registerStaged: (job: Job) => void,
  ): Promise<string> {
    const assertCurrent = () => {
      if (creation.cancelled) throw preparationCancelled();
      if (this.lifecycle !== "open" || (this.generations.get(sessionId) ?? 0) !== generation) {
        throw Object.assign(new Error("The transcode session was closed."), { statusCode: 410 });
      }
    };
    assertCurrent();
    // Count actual live ffmpeg work, including a staged replacement. A quality
    // switch at a saturated cap fails honestly while the current job remains
    // playable, rather than exceeding the operator's process limit.
    if (this.activeWorkCount(creation) >= this.config.maxTranscodes) {
      throw Object.assign(new Error("The transcoder is busy. Try again shortly."), { statusCode: 503, userMessage: true });
    }

    await mkdir(this.config.dataDir, { recursive: true });
    assertCurrent();
    if (
      this.lifecycle !== "open" ||
      (this.generations.get(sessionId) ?? 0) !== generation
    ) {
      throw Object.assign(new Error("The transcode session was closed."), { statusCode: 410 });
    }
    const dir = await mkdtemp(join(this.config.dataDir, "transcode-"));
    if (creation.cancelled) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw preparationCancelled();
    }
    if (
      this.lifecycle !== "open" ||
      (this.generations.get(sessionId) ?? 0) !== generation
    ) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw Object.assign(new Error("The transcode session was closed."), { statusCode: 410 });
    }
    let child: ChildProcess;
    const streamProbe = await this.probeStreams(sessionId, upstreamUrl, {
      signal: creation.controller.signal,
      reservation: creation,
    });
    if (creation.cancelled) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw preparationCancelled();
    }
    if (
      this.lifecycle !== "open" ||
      (this.generations.get(sessionId) ?? 0) !== generation
    ) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw Object.assign(new Error("The transcode session was closed."), { statusCode: 410 });
    }
    const ladder = autoRenditions(streamProbe?.videoHeight);
    const processOptions = {
      ...options,
      sourceVideoHeight: streamProbe?.videoHeight,
      includeAudio: streamProbe?.audio ?? true,
      includeSubtitle:
        options.preserveSubtitles === true && streamProbe?.subtitle === true,
    };
    // A resume or seek starts FFmpeg part-way in, and its input seek drops a
    // subtitle that began earlier and is still on screen. Look just before the
    // start point first. This runs in this job's reserved slot, before the
    // encoder, and gives up quietly on a slow or missing track.
    const seekSeconds = normalizedStartSeconds(processOptions);
    let carriedSubtitleCues: readonly WebVttCueBlock[] = [];
    if (processOptions.includeSubtitle && seekSeconds > 0 && this.transcoder.readSubtitleOverlap != null) {
      const seekMs = seekSeconds * 1000;
      const cues = await this.transcoder
        .readSubtitleOverlap(upstreamUrl, seekSeconds, { signal: creation.controller.signal })
        .catch(() => []);
      carriedSubtitleCues = cues.filter((cue) => cue.start < seekMs && cue.end > seekMs);
      try {
        assertCurrent();
      } catch (error) {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }
    try {
      child = this.transcoder.spawnHls(
        buildHlsArgs(upstreamUrl, dir, processOptions, ladder),
      );
    } catch (err) {
      // spawn threw synchronously (e.g. fd/memory exhaustion) BEFORE the job was
      // registered - rm the orphaned dir now (the boot sweep only knows about
      // dirs recorded on a session row, so it could never reclaim this one).
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    const children = [child];
    const job: Job = {
      children,
      dir,
      fingerprint,
      lastAccess: Date.now(),
      failed: false,
      cancelled: false,
      disposed: false,
      assetGeneration: basename(dir),
      lifecycleGeneration: generation,
      startSeconds: options.startSeconds ?? 0,
      subtitleVideoMpegTsTimestamp: null,
      carriedSubtitleCues,
    };
    for (const process of children) this.trackChild(process, sessionId);
    registerStaged(job);
    // Prevent an unhandled spawn error from crashing the server and let startup
    // fail immediately when FFmpeg exits before producing a playable segment.
    for (const process of children) {
      process.once("error", () => {
        job.failed = true;
      });
      process.once("exit", (code) => {
        if (code !== 0) job.failed = true;
      });
    }
    if (creation.cancelled) {
      job.cancelled = true;
      await this.disposeJob(sessionId, job, false);
      throw preparationCancelled();
    }

    const manifest = join(dir, MANIFEST_NAME);
    const quality = options.quality ?? qualityForProfile(options.profile ?? "adaptive");
    const firstSeg = join(
      dir,
      `${quality === "auto" ? ladder[0]!.name : quality}_seg_00000.ts`,
    );
    const firstSubtitlePrefix = quality === "auto" ? ladder[0]!.name : quality;
    const subtitlePlaylist = join(dir, `${firstSubtitlePrefix}_subtitles.m3u8`);
    const firstSubtitleSegment = join(
      dir,
      `${firstSubtitlePrefix}0.vtt`,
    );
    const deadline = Date.now() + this.config.transcodeStartTimeoutMs;
    while (Date.now() < deadline) {
      if (job.cancelled) {
        await this.disposeJob(sessionId, job, false);
        if (creation.cancelled) throw preparationCancelled();
        throw Object.assign(new Error("The transcode session was closed."), { statusCode: 410 });
      }
      if (
        processOptions.includeSubtitle === true &&
        job.subtitleVideoMpegTsTimestamp == null &&
        existsSync(firstSeg)
      ) {
        job.subtitleVideoMpegTsTimestamp =
          await readInitialMpegTsVideoPresentationTimestamp(firstSeg);
      }
      const subtitleReady =
        processOptions.includeSubtitle !== true ||
        (
          existsSync(subtitlePlaylist) &&
          existsSync(firstSubtitleSegment) &&
          job.subtitleVideoMpegTsTimestamp != null
        );
      if (existsSync(manifest) && existsSync(firstSeg) && subtitleReady) {
        // Readiness alone does not mean the client adopted a replacement.
        // Keep the active process and durable pointer until its exact successor
        // rendition is read after preparation completes.
        if (
          creation.cancelled || job.cancelled || this.lifecycle !== "open" ||
          (this.generations.get(sessionId) ?? 0) !== generation
        ) {
          await this.disposeJob(sessionId, job, false);
          if (creation.cancelled) throw preparationCancelled();
          throw Object.assign(new Error("The transcode session was closed."), { statusCode: 410 });
        }
        // Readiness files can survive a failed process. Recheck health after
        // cancellation fences and any awaited subtitle-clock read, before swap.
        if (job.failed) {
          await this.disposeJob(sessionId, job, false);
          throw Object.assign(
            new Error("The transcode process stopped before playback was ready."),
            { statusCode: 502, userMessage: true },
          );
        }
        job.lastAccess = Date.now();
        if (previous != null) {
          this.prepared.set(sessionId, job);
        } else {
          try {
            this.db.sqlite
              .prepare("UPDATE stream_sessions SET transcode_dir = ? WHERE id = ?")
              .run(dir, sessionId);
          } catch (error) {
            await this.disposeJob(sessionId, job, false);
            throw error;
          }
          this.jobs.set(sessionId, job);
        }
        creation.published = true;
        return dir;
      }
      if (job.failed) {
        await this.disposeJob(sessionId, job, false);
        throw Object.assign(
          new Error("The transcode process stopped before playback was ready."),
          { statusCode: 502, userMessage: true },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await this.disposeJob(sessionId, job, false);
    throw Object.assign(new Error("The transcode did not start in time."), { statusCode: 504, userMessage: true });
  }
}
