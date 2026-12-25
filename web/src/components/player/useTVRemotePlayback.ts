import { useEffect, useRef } from "react";
import {
  fetchTVRemoteSession,
  updateTVRemoteState,
  type TVRemoteCommand,
} from "../../lib/serverApi";
import { controlAndroidTVPlayback } from "../../lib/androidTV";
import { isTVMode } from "../../lib/tvMode";
import {
  acknowledgeRemoteSequence,
  acknowledgedRemoteSequence,
  setTVRemoteSession,
  useTVRemoteSession,
} from "../../lib/tvRemoteSession";

function finiteDuration(video: HTMLVideoElement): number | null {
  return Number.isFinite(video.duration) && video.duration >= 0
    ? video.duration
    : null;
}

function seek(video: HTMLVideoElement, position: number): void {
  const duration = finiteDuration(video);
  video.currentTime =
    duration == null
      ? Math.max(0, position)
      : Math.min(duration, Math.max(0, position));
}

/** The native Android TV player's latest report, in title time. */
export interface NativeRemoteState {
  positionSeconds: number;
  durationSeconds: number | null;
  playing: boolean;
  volume: number;
  muted: boolean;
  /** Where in the title the stream the TV has now ends, if it is known. */
  streamEndSeconds?: number | null;
  /** performance.now() when the TV app sent it. */
  receivedAt: number;
}

/** Playback in the TV app's own player rather than a page video element. */
export interface NativeRemotePlayback {
  stateRef: React.RefObject<NativeRemoteState | null>;
  /** Title time minus the native player's time, for an HLS window. */
  timelineOffsetRef: React.RefObject<number>;
  /** Prepares another part of the title, for a point outside this one. */
  seekTitle?: (titleSeconds: number) => void;
}

/**
 * Title time for a page player. A server optimized stream can hold only part
 * of the title, so the video's own clock and length are not the title's.
 */
export interface RemoteTitleTimeline {
  /** Title seconds now. */
  positionSeconds: () => number;
  /** The whole title's length, or null while it is unknown. */
  durationSeconds: () => number | null;
  /** Seeks to a title position, preparing another part if needed. */
  seekTo: (titleSeconds: number) => void;
}

/** Whether a point in the title is one the TV's stream does not hold. */
function outsideNativeStream(titleSeconds: number, native: NativeRemotePlayback): boolean {
  const end = native.stateRef.current?.streamEndSeconds;
  return (
    titleSeconds < (native.timelineOffsetRef.current ?? 0) ||
    (end != null && titleSeconds > end + 2)
  );
}

function nativeCommand(
  command: TVRemoteCommand,
  native: NativeRemotePlayback,
  onClose: () => void,
  onNext?: () => void,
): void {
  switch (command.type) {
    case "play":
    case "pause":
      controlAndroidTVPlayback({ type: command.type });
      return;
    case "seek-relative": {
      const value = Number(command.value ?? 0);
      const now = nativeSnapshot(native.stateRef.current, performance.now());
      const target = now == null ? null : Math.max(0, now.positionSeconds + value);
      if (native.seekTitle != null && target != null && outsideNativeStream(target, native)) {
        native.seekTitle(target);
        return;
      }
      controlAndroidTVPlayback({ type: "seek-relative", value });
      return;
    }
    case "seek-absolute": {
      const duration = native.stateRef.current?.durationSeconds;
      let target = Math.max(0, Number(command.value ?? 0));
      if (duration != null) target = Math.min(duration, target);
      if (native.seekTitle != null && outsideNativeStream(target, native)) {
        native.seekTitle(target);
        return;
      }
      controlAndroidTVPlayback({
        type: "seek-absolute",
        value: Math.max(0, target - (native.timelineOffsetRef.current ?? 0)),
      });
      return;
    }
    case "volume":
      controlAndroidTVPlayback({
        type: "volume",
        value: Math.min(1, Math.max(0, Number(command.value ?? 1))),
      });
      return;
    case "mute":
      controlAndroidTVPlayback({ type: "mute", value: command.value === true });
      return;
    case "fullscreen":
      // The native player always fills the screen.
      return;
    case "next":
      onNext?.();
      return;
    case "close":
      onClose();
      return;
  }
}

function nativeSnapshot(state: NativeRemoteState | null, now: number) {
  if (state == null) return null;
  // The TV app reports every few seconds. Between reports a playing title
  // moves on, so the phone's position should too.
  const elapsed = state.playing ? Math.max(0, now - state.receivedAt) / 1_000 : 0;
  const position = state.positionSeconds + elapsed;
  return {
    playing: state.playing,
    positionSeconds:
      state.durationSeconds == null ? position : Math.min(state.durationSeconds, position),
    durationSeconds: state.durationSeconds,
    volume: state.volume,
    muted: state.muted,
  };
}

function seekTitle(timeline: RemoteTitleTimeline, position: number): void {
  const duration = timeline.durationSeconds();
  const target = Math.max(0, position);
  timeline.seekTo(duration == null ? target : Math.min(duration, target));
}

async function applyCommand(
  command: TVRemoteCommand,
  video: HTMLVideoElement,
  timeline: RemoteTitleTimeline | null,
  onClose: () => void,
  onNext?: () => void,
): Promise<void> {
  if (timeline != null && command.type === "seek-relative") {
    seekTitle(timeline, timeline.positionSeconds() + Number(command.value ?? 0));
    return;
  }
  if (timeline != null && command.type === "seek-absolute") {
    seekTitle(timeline, Number(command.value ?? 0));
    return;
  }
  switch (command.type) {
    case "play":
      await video.play().catch(() => {});
      return;
    case "pause":
      video.pause();
      return;
    case "seek-relative":
      seek(video, video.currentTime + Number(command.value ?? 0));
      return;
    case "seek-absolute":
      seek(video, Number(command.value ?? 0));
      return;
    case "volume":
      video.volume = Math.min(1, Math.max(0, Number(command.value ?? 1)));
      if (video.volume > 0) video.muted = false;
      return;
    case "mute":
      video.muted = command.value === true;
      return;
    case "fullscreen":
      if (document.fullscreenElement != null) {
        await document.exitFullscreen().catch(() => {});
      } else {
        await video.closest<HTMLElement>(".player")?.requestFullscreen?.().catch(() => {});
      }
      return;
    case "next":
      onNext?.();
      return;
    case "close":
      onClose();
      return;
  }
}

export function useTVRemotePlayback(input: {
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  /** Title time for videoRef when it differs from the video's own clock. */
  timelineRef?: React.RefObject<RemoteTitleTimeline | null>;
  /** Set instead of videoRef while the TV app's own player plays. */
  native?: NativeRemotePlayback;
  title: string;
  subtitle?: string | null;
  onClose: () => void;
  onNext?: () => void;
}): void {
  const session = useTVRemoteSession();
  // Tells the paired phone nothing is playing once this player goes away.
  // Otherwise it keeps the last title, with buttons that do nothing.
  const clearOnUnmountRef = useRef<(() => void) | null>(null);
  useEffect(() => () => clearOnUnmountRef.current?.(), []);

  useEffect(() => {
    if (!isTVMode() || session == null) return;
    if (input.native == null && input.videoRef == null) return;
    let stopped = false;
    let timer: number | undefined;

    const poll = async () => {
      try {
        const snapshot = await fetchTVRemoteSession(
          session.id,
          acknowledgedRemoteSequence(session.id),
        );
        for (const command of snapshot.commands) {
          const native = input.native;
          const video = input.videoRef?.current ?? null;
          if (native == null && video == null) break;
          // Mark before an action that can unmount this player, so a later
          // player does not replay a stale Next or Close command.
          acknowledgeRemoteSequence(session.id, command.sequence);
          if (native != null) {
            nativeCommand(command, native, input.onClose, input.onNext);
          } else if (video != null) {
            await applyCommand(
              command,
              video,
              input.timelineRef?.current ?? null,
              input.onClose,
              input.onNext,
            );
          }
        }
      } catch (reason) {
        if (
          reason instanceof Error &&
          "status" in reason &&
          (reason as Error & { status: number }).status === 404
        ) {
          setTVRemoteSession(null);
          return;
        }
      }
      if (!stopped) timer = window.setTimeout(poll, 650);
    };

    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [
    input.native,
    input.onClose,
    input.onNext,
    input.timelineRef,
    input.videoRef,
    session,
  ]);

  useEffect(() => {
    if (!isTVMode() || session == null) return;
    if (input.native == null && input.videoRef == null) return;
    let stopped = false;
    const report = () => {
      if (stopped) return;
      let playback: ReturnType<typeof nativeSnapshot>;
      if (input.native != null) {
        playback = nativeSnapshot(input.native.stateRef.current, performance.now());
      } else {
        const video = input.videoRef?.current ?? null;
        const timeline = input.timelineRef?.current ?? null;
        const position = timeline != null
          ? timeline.positionSeconds()
          : video?.currentTime ?? 0;
        playback = video == null
          ? null
          : {
            playing: !video.paused && !video.ended,
            positionSeconds: Number.isFinite(position) ? Math.max(0, position) : 0,
            durationSeconds: timeline != null
              ? timeline.durationSeconds()
              : finiteDuration(video),
            volume: video.volume,
            muted: video.muted,
          };
      }
      if (playback == null) return;
      void updateTVRemoteState(session.id, {
        title: input.title,
        subtitle: input.subtitle?.trim() || null,
        ...playback,
      }).catch(() => {});
      const sessionId = session.id;
      clearOnUnmountRef.current = () => {
        void updateTVRemoteState(sessionId, {
          title: null,
          subtitle: null,
          playing: false,
          positionSeconds: 0,
          durationSeconds: null,
          volume: playback.volume,
          muted: playback.muted,
        }).catch(() => {});
      };
    };
    report();
    const timer = window.setInterval(report, 1_500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [
    input.native,
    input.subtitle,
    input.timelineRef,
    input.title,
    input.videoRef,
    session,
  ]);
}
