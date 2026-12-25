import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  castController,
  castKey,
  useCastState,
  type CastHandback,
  type CastMedia,
  type CastPhase,
} from "../lib/cast";
import { useServerSession } from "../lib/ServerSessionContext";
import { isTauri, type CastDevice } from "../lib/tauri";
import { getStore } from "../storage";
import { Icon } from "./Icon";
import "./CastControls.css";
import { useModalA11y } from "./useModalA11y";

interface CastControlsProps {
  media: CastMedia;
  buttonClassName: string;
  /** Where this player is now, read when the film moves to the TV. */
  startSeconds?: () => number;
  /** The place the TV had reached arrives with the change back. */
  onLocalPlaybackChange?: (suspended: boolean, handback?: CastHandback) => void;
}

export interface CastDevicePickerProps {
  phase: Extract<CastPhase, "discovering" | "selecting" | "loading" | "error">;
  devices: CastDevice[];
  device: CastDevice | null;
  error: string | null;
  onSelect: (device: CastDevice) => void;
  onRetry: () => void;
  onClose: () => void;
}

/** Pure picker surface, exported so its list, empty state, and retry stay testable. */
export function CastDevicePicker({
  phase,
  devices,
  device,
  error,
  onSelect,
  onRetry,
  onClose,
}: CastDevicePickerProps) {
  const busy = phase === "discovering" || phase === "loading";
  const ref = useModalA11y<HTMLElement>(() => {
    if (!busy) onClose();
  });
  return (
    <div className="cast-picker-scrim" onClick={busy ? undefined : onClose}>
      <section
        ref={ref}
        tabIndex={-1}
        className="cast-picker glass-raised"
        role="dialog"
        aria-modal="true"
        aria-label="Cast to a device"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="cast-picker-heading">
          <div>
            <span className="cast-eyebrow">DLNA / UPnP</span>
            <h2>Cast to a device</h2>
          </div>
          {!busy && (
            <button
              type="button"
              className="cast-icon-button"
              onClick={onClose}
              aria-label="Close cast device picker"
            >
              <Icon name="xmark" size={18} />
            </button>
          )}
        </div>

        {phase === "discovering" && (
          <div className="cast-picker-message" role="status">
            <span className="cast-spinner" aria-hidden />
            Searching your network for TVs and media renderers...
          </div>
        )}

        {phase === "loading" && (
          <div className="cast-picker-message" role="status">
            <span className="cast-spinner" aria-hidden />
            Connecting to {device?.name ?? "device"}...
          </div>
        )}

        {phase === "selecting" && devices.length > 0 && (
          <div className="cast-device-list" role="list">
            {devices.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                className="cast-device-row"
                onClick={() => onSelect(candidate)}
              >
                <span className="cast-device-icon">
                  <Icon name="cast" size={19} />
                </span>
                <span>{candidate.name}</span>
                <Icon name="play" size={14} />
              </button>
            ))}
          </div>
        )}

        {phase === "selecting" && devices.length === 0 && (
          <div className="cast-picker-empty">
            <Icon name="cast" size={28} />
            <p>No cast devices found on your network</p>
            <button type="button" className="btn" onClick={onRetry}>
              <Icon name="refresh" size={14} />
              Retry
            </button>
          </div>
        )}

        {phase === "error" && (
          <div className="cast-picker-empty" role="alert">
            <Icon name="info" size={26} />
            <p>{error ?? "Could not connect to the cast device."}</p>
            <button type="button" className="btn" onClick={onRetry}>
              <Icon name="refresh" size={14} />
              Search again
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remaining = safe % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`
    : `${minutes}:${String(remaining).padStart(2, "0")}`;
}

/** Hold a slider where the finger is and act once it settles. A TV asked to jump
 * at every step of a drag stops and buffers each time. */
function useSettled(value: number, commit: (next: number) => void, delayMs: number) {
  const [draft, setDraft] = useState<number | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    if (draft == null) return;
    const timer = setTimeout(() => {
      commitRef.current(draft);
      setDraft(null);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, draft]);
  return [draft ?? value, setDraft] as const;
}

/** Tells the controller who is watching, so the TV's place is saved for the
 * person who started it and nobody else. */
function useCastViewer(): void {
  const profileId = useServerSession()?.profileId ?? null;
  const store = getStore();
  const viewer = useMemo(() => ({ store, profileId }), [profileId, store]);
  useEffect(() => castController.attach(viewer), [viewer]);
}

/** The TV's controls when no player is open to hold them. */
export function CastDock() {
  useCastViewer();
  return <CastingBar docked />;
}

function CastingBar({ docked = false }: { docked?: boolean }) {
  const state = useCastState();
  const duration = state.status?.durationSecs ?? 0;
  const [position, movePosition] = useSettled(
    state.status?.positionSecs ?? 0,
    (next) => void castController.control("seek", next),
    300,
  );
  const [volume, moveVolume] = useSettled(
    state.volume,
    (next) => void castController.setVolume(next),
    120,
  );
  if (state.phase !== "casting" || state.device == null) return null;
  const starting = state.status?.state === "TRANSITIONING";
  const playing = state.status?.state === "PLAYING";
  return (
    <aside
      className={`casting-bar${docked ? " is-docked" : ""}`}
      aria-label={`Casting to ${state.device.name}`}
    >
      <div className="casting-device">
        <span className="casting-indicator">
          <Icon name="cast" size={18} />
        </span>
        <span>
          <strong>{starting ? "Starting on" : playing ? "Playing on" : "Paused on"}</strong>
          <span title={state.device.name}>{state.device.name}</span>
          {docked && state.media != null && (
            <span className="casting-title" title={state.media.title}>{state.media.title}</span>
          )}
        </span>
      </div>

      <div className="casting-transport">
        <button
          type="button"
          className="cast-icon-button"
          onClick={() => void castController.control(playing ? "pause" : "play")}
          disabled={starting}
          aria-label={playing || starting ? "Pause cast" : "Play cast"}
        >
          <Icon
            name={playing || starting ? "pause" : "play"}
            size={18}
            filled={!playing && !starting}
          />
        </button>
        <span className="casting-time">{formatTime(position)}</span>
        <input
          type="range"
          min={0}
          max={Math.max(1, duration)}
          value={Math.min(position, Math.max(1, duration))}
          onChange={(event) => movePosition(Number(event.target.value))}
          disabled={duration <= 0}
          aria-label="Cast position"
          aria-valuetext={`${formatTime(position)} of ${formatTime(duration)}`}
        />
        <span className="casting-time">{duration > 0 ? formatTime(duration) : ""}</span>
      </div>

      <div className="casting-actions">
        {state.device.renderingControlUrl != null && (
          <label className="casting-volume">
            <Icon name="volume" size={16} />
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(event) => moveVolume(Number(event.target.value))}
              aria-label="Cast volume"
            />
          </label>
        )}
        <button
          type="button"
          className="btn cast-stop-button"
          onClick={() => void castController.stop()}
        >
          Stop casting
        </button>
      </div>
      {state.error != null && (
        <span className="casting-error" role="status">
          {state.error}
        </span>
      )}
    </aside>
  );
}

/** What the player shows in place of the picture while the TV has it. */
export function CastPlaceholder() {
  const device = useCastState().device;
  return (
    <div className="cast-local-placeholder" aria-hidden="true">
      <Icon name="cast" size={36} />
      <span>Showing on {device?.name ?? "your TV"}</span>
    </div>
  );
}

export function CastControls({
  media,
  buttonClassName,
  startSeconds,
  onLocalPlaybackChange,
}: CastControlsProps) {
  const state = useCastState();
  useCastViewer();
  // A TV fetches the film itself, so a downloaded file or a protected address
  // cannot be cast.
  const available = isTauri() && /^https?:\/\//i.test(media.url);
  const key = castKey(media);
  // The TV can be busy with another film while this one plays here.
  const mine = state.media == null || castKey(state.media) === key;
  const localSuspended = mine && (state.phase === "loading" || state.phase === "casting");
  const handback = state.handback?.key === key ? state.handback : undefined;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [portalOwner, setPortalOwner] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!available) return;
    // Resolve after mount: an already-active cast must not escape a player pane
    // whose parent ref was still null during render. The same owner works before
    // and during standard fullscreen, without moving or duplicating controls.
    const player = buttonRef.current?.closest(".player");
    setPortalOwner(player instanceof HTMLElement ? player : document.body);
  }, [available]);

  const handbackRef = useRef(handback);
  handbackRef.current = handback;
  const wasSuspendedRef = useRef(false);
  useEffect(() => {
    // Only to the player that lent the film out, not to one opened later.
    const returned = wasSuspendedRef.current && !localSuspended ? handbackRef.current : undefined;
    wasSuspendedRef.current = localSuspended;
    if (returned != null) onLocalPlaybackChange?.(false, returned);
    else onLocalPlaybackChange?.(localSuspended);
    return () => onLocalPlaybackChange?.(false);
  }, [localSuspended, onLocalPlaybackChange]);

  const send = (device: CastDevice) =>
    void castController.load(device, { ...media, key, startSeconds: startSeconds?.() ?? 0 });

  if (!available) return null;
  const pickerPhase: CastDevicePickerProps["phase"] | null =
    state.phase === "discovering" ||
    state.phase === "selecting" ||
    state.phase === "loading" ||
    state.phase === "error"
      ? state.phase
      : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`${buttonClassName}${state.phase === "casting" && mine ? " is-active" : ""}`}
        onClick={() => {
          if (state.phase === "idle") void castController.discover();
          else if (state.phase === "casting" && !mine && state.device != null) send(state.device);
        }}
        aria-label={
          state.phase !== "casting"
            ? "Cast to a device"
            : mine
              ? `Casting to ${state.device?.name ?? "device"}`
              : `Play this on ${state.device?.name ?? "the TV"} instead`
        }
        aria-pressed={state.phase === "casting" && mine}
        title={
          state.phase === "casting" && !mine
            ? `Play this on ${state.device?.name ?? "the TV"} instead`
            : "Cast to a DLNA device"
        }
      >
        <Icon name="cast" size={18} />
      </button>

      {pickerPhase != null && portalOwner != null &&
        createPortal(
          <CastDevicePicker
            phase={pickerPhase}
            devices={state.devices}
            device={state.device}
            error={state.error}
            onSelect={send}
            onRetry={() => void castController.discover()}
            onClose={() => castController.dismissPicker()}
          />,
          portalOwner,
        )}

      {state.phase === "casting" && mine && portalOwner != null &&
        createPortal(<CastingBar />, portalOwner)}
    </>
  );
}

// MVP scope: only TV-reachable public HTTP provider stream URLs are cast. Local
// downloaded files need a local media server and are intentionally out of scope.
