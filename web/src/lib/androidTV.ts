export interface AndroidTVPlaybackRequest {
  url: string;
  /** Explicit media type so Media3 does not infer HLS from a capability URL. */
  contentType: string | null;
  title: string;
  subtitle: string | null;
  startPositionSeconds: number;
  authorization: string | null;
  audioLanguage: string | null;
  subtitleLanguage: string | null;
  subtitlesEnabled: boolean;
  /** Present when the stream holds only part of the title and the page can
   *  prepare another part. Older TV apps ignore it. */
  titleTimeline?: {
    /** Where in the title the stream starts. */
    offsetSeconds: number;
    durationSeconds: number | null;
    /** This is another part of the title that is already playing. */
    continued: boolean;
  };
}

export interface AndroidTVPlaybackProgress {
  positionSeconds: number;
  durationSeconds: number | null;
  /** Present from TV app versions that a paired phone can control. */
  playing?: boolean;
  volume?: number;
  muted?: boolean;
}

/** What a paired phone can ask the native TV player to do. Times are in
 *  seconds of the native player's own timeline. The last two come from the
 *  page: the title's length once it is known, and that a jump failed. */
export type AndroidTVControlCommand =
  | { type: "play" | "pause" }
  | { type: "seek-relative" | "seek-absolute" | "volume"; value: number }
  | { type: "mute"; value: boolean }
  | { type: "title-duration"; value: number }
  | { type: "seek-failed" };

interface AndroidTVBridge {
  play(payload: string): void;
  stop(): void;
  /** Missing in TV app versions before the phone remote could control it. */
  control?(payload: string): void;
}

declare global {
  interface Window {
    YawfAndroidTV?: AndroidTVBridge;
  }
}

export function hasAndroidTVBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.YawfAndroidTV?.play === "function" &&
    typeof window.YawfAndroidTV?.stop === "function"
  );
}

/** True when the TV app can take phone remote commands for its player. */
export function hasAndroidTVControl(): boolean {
  return hasAndroidTVBridge() && typeof window.YawfAndroidTV?.control === "function";
}

let playbacks = 0;

export function startAndroidTVPlayback(
  request: AndroidTVPlaybackRequest,
): boolean {
  if (!hasAndroidTVBridge()) return false;
  playbacks += 1;
  try {
    window.YawfAndroidTV!.play(JSON.stringify(request));
    return true;
  } catch {
    return false;
  }
}

export function stopAndroidTVPlayback(): void {
  try {
    if (typeof window !== "undefined") window.YawfAndroidTV?.stop();
  } catch {
    // The native view may already be gone during Activity teardown.
  }
}

/** Stops the player unless another playback starts in the same step. The TV app
 *  swaps those itself, and its answer to a stop would reach the page as the new
 *  playback being closed. */
export function leaveAndroidTVPlayback(): void {
  const playback = playbacks;
  queueMicrotask(() => {
    if (playback === playbacks) stopAndroidTVPlayback();
  });
}

/** Sends a phone remote command to the native TV player. Returns false when
 *  this TV app version cannot take one, so the caller can say so. */
export function controlAndroidTVPlayback(command: AndroidTVControlCommand): boolean {
  if (typeof window === "undefined") return false;
  const bridge = window.YawfAndroidTV;
  if (typeof bridge?.control !== "function") return false;
  if ("value" in command && typeof command.value === "number" && !Number.isFinite(command.value)) {
    return false;
  }
  try {
    bridge.control(JSON.stringify(command));
    return true;
  } catch {
    return false;
  }
}
