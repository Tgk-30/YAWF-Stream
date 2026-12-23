// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { TVRemoteCommand } from "../../lib/serverApi";

const api = vi.hoisted(() => ({
  fetchTVRemoteSession: vi.fn(),
  updateTVRemoteState: vi.fn(),
}));
vi.mock("../../lib/serverApi", () => api);
vi.mock("../../lib/tvMode", () => ({ isTVMode: () => true }));

import { controlAndroidTVPlayback, hasAndroidTVControl } from "../../lib/androidTV";
import { setTVRemoteSession } from "../../lib/tvRemoteSession";
import {
  useTVRemotePlayback,
  type RemoteTitleTimeline,
  type NativeRemotePlayback,
  type NativeRemoteState,
} from "./useTVRemotePlayback";

let sessionCount = 0;

function command(sequence: number, type: TVRemoteCommand["type"], value?: number | boolean): TVRemoteCommand {
  return { sequence, type, value, createdAt: "2026-12-21T00:00:00.000Z" };
}

function nativeTarget(
  state: NativeRemoteState | null,
  offset = 0,
): NativeRemotePlayback & { stateRef: { current: NativeRemoteState | null } } {
  return {
    stateRef: { current: state },
    timelineOffsetRef: { current: offset },
  };
}

function useSession(): void {
  sessionCount += 1;
  setTVRemoteSession({
    id: `session-${sessionCount}`,
    pairingCode: "123456",
    expiresAt: "2026-12-21T01:00:00.000Z",
  } as never);
}

beforeEach(() => {
  api.fetchTVRemoteSession.mockReset();
  api.updateTVRemoteState.mockReset().mockResolvedValue({});
  useSession();
});

afterEach(() => {
  setTVRemoteSession(null);
  delete window.YawfAndroidTV;
  vi.restoreAllMocks();
});

describe("controlAndroidTVPlayback", () => {
  it("says no when the TV app cannot take remote commands", () => {
    window.YawfAndroidTV = { play: vi.fn(), stop: vi.fn() };
    expect(hasAndroidTVControl()).toBe(false);
    expect(controlAndroidTVPlayback({ type: "pause" })).toBe(false);
  });

  it("sends a command and refuses a time that is not a number", () => {
    const control = vi.fn();
    window.YawfAndroidTV = { play: vi.fn(), stop: vi.fn(), control };
    expect(hasAndroidTVControl()).toBe(true);
    expect(controlAndroidTVPlayback({ type: "seek-relative", value: 10 })).toBe(true);
    expect(controlAndroidTVPlayback({ type: "seek-relative", value: Number.NaN })).toBe(false);
    expect(control.mock.calls.map(([payload]) => JSON.parse(payload))).toEqual([
      { type: "seek-relative", value: 10 },
    ]);
  });
});

describe("useTVRemotePlayback with the native TV player", () => {
  it("passes each phone command to the TV app's player", async () => {
    const control = vi.fn();
    window.YawfAndroidTV = { play: vi.fn(), stop: vi.fn(), control };
    api.fetchTVRemoteSession
      .mockResolvedValueOnce({
        commands: [
          command(1, "pause"),
          command(2, "seek-relative", 10),
          // Title time 300 is native time 180 in a window that starts at 120.
          command(3, "seek-absolute", 300),
          // Past the end of the title, so the end of the title.
          command(4, "seek-absolute", 900),
          command(5, "volume", 1.5),
          command(6, "mute", true),
          command(7, "fullscreen"),
          command(8, "play"),
          command(9, "next"),
          command(10, "close"),
        ],
      })
      .mockResolvedValue({ commands: [] });
    const onClose = vi.fn();
    const onNext = vi.fn();
    const native = nativeTarget(
      {
        positionSeconds: 150,
        durationSeconds: 600,
        playing: true,
        volume: 1,
        muted: false,
        receivedAt: performance.now(),
      },
      120,
    );

    renderHook(() =>
      useTVRemotePlayback({ native, title: "Film", onClose, onNext }),
    );

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(control.mock.calls.map(([payload]) => JSON.parse(payload))).toEqual([
      { type: "pause" },
      { type: "seek-relative", value: 10 },
      { type: "seek-absolute", value: 180 },
      { type: "seek-absolute", value: 480 },
      { type: "volume", value: 1 },
      { type: "mute", value: true },
      { type: "play" },
    ]);
  });

  it("reports the TV player's state, moving a playing position on between reports", async () => {
    window.YawfAndroidTV = { play: vi.fn(), stop: vi.fn(), control: vi.fn() };
    api.fetchTVRemoteSession.mockResolvedValue({ commands: [] });
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    const native = nativeTarget({
      positionSeconds: 100,
      durationSeconds: 600,
      playing: true,
      volume: 0.4,
      muted: true,
      receivedAt: 7_000,
    });

    renderHook(() =>
      useTVRemotePlayback({ native, title: "Film", subtitle: " S1 E2 ", onClose: vi.fn() }),
    );

    await waitFor(() => expect(api.updateTVRemoteState).toHaveBeenCalled());
    expect(api.updateTVRemoteState.mock.calls[0]![1]).toEqual({
      title: "Film",
      subtitle: "S1 E2",
      playing: true,
      positionSeconds: 103,
      durationSeconds: 600,
      volume: 0.4,
      muted: true,
    });
  });

  it("holds a paused position and waits for a first report", async () => {
    window.YawfAndroidTV = { play: vi.fn(), stop: vi.fn(), control: vi.fn() };
    api.fetchTVRemoteSession.mockResolvedValue({ commands: [] });
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    const native = nativeTarget(null);

    const { rerender } = renderHook(() =>
      useTVRemotePlayback({ native, title: "Film", onClose: vi.fn() }),
    );
    await waitFor(() => expect(api.fetchTVRemoteSession).toHaveBeenCalled());
    expect(api.updateTVRemoteState).not.toHaveBeenCalled();

    native.stateRef.current = {
      positionSeconds: 42,
      durationSeconds: null,
      playing: false,
      volume: 1,
      muted: false,
      receivedAt: 1_000,
    };
    useSession();
    rerender();
    await waitFor(() => expect(api.updateTVRemoteState).toHaveBeenCalled());
    expect(api.updateTVRemoteState.mock.calls[0]![1]).toMatchObject({
      playing: false,
      positionSeconds: 42,
      durationSeconds: null,
    });
  });

  it("tells the phone nothing is playing once the player closes", async () => {
    window.YawfAndroidTV = { play: vi.fn(), stop: vi.fn(), control: vi.fn() };
    api.fetchTVRemoteSession.mockResolvedValue({ commands: [] });
    const native = nativeTarget({
      positionSeconds: 79,
      durationSeconds: 300,
      playing: true,
      volume: 0.5,
      muted: false,
      receivedAt: performance.now(),
    });

    const { unmount } = renderHook(() =>
      useTVRemotePlayback({ native, title: "Film", onClose: vi.fn() }),
    );
    await waitFor(() => expect(api.updateTVRemoteState).toHaveBeenCalled());
    unmount();

    expect(api.updateTVRemoteState).toHaveBeenLastCalledWith(expect.any(String), {
      title: null,
      subtitle: null,
      playing: false,
      positionSeconds: 0,
      durationSeconds: null,
      volume: 0.5,
      muted: false,
    });
  });

  it("does nothing without a player to control", async () => {
    api.fetchTVRemoteSession.mockResolvedValue({ commands: [command(1, "pause")] });
    renderHook(() => useTVRemotePlayback({ title: "Film", onClose: vi.fn() }));
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(api.fetchTVRemoteSession).not.toHaveBeenCalled();
    expect(api.updateTVRemoteState).not.toHaveBeenCalled();
  });
});

describe("useTVRemotePlayback with a page video in part of the title", () => {
  // A server optimized stream that starts 120 seconds into a 600 second title
  // and has encoded 90 seconds so far.
  function partialVideo(): HTMLVideoElement {
    const video = document.createElement("video");
    Object.defineProperty(video, "duration", { configurable: true, value: 90 });
    video.currentTime = 30;
    Object.defineProperty(video, "paused", { configurable: true, value: false });
    return video;
  }

  function titleTimeline(video: HTMLVideoElement) {
    const seekTo = vi.fn();
    const timeline: RemoteTitleTimeline = {
      positionSeconds: () => video.currentTime + 120,
      durationSeconds: () => 600,
      seekTo,
    };
    return { ref: { current: timeline }, seekTo };
  }

  it("reports title time, not the time inside the stream part", async () => {
    api.fetchTVRemoteSession.mockResolvedValue({ commands: [] });
    const video = partialVideo();
    const { ref } = titleTimeline(video);

    renderHook(() =>
      useTVRemotePlayback({
        videoRef: { current: video },
        timelineRef: ref,
        title: "Film",
        onClose: vi.fn(),
      }),
    );

    await waitFor(() => expect(api.updateTVRemoteState).toHaveBeenCalled());
    expect(api.updateTVRemoteState.mock.calls[0]![1]).toMatchObject({
      playing: true,
      positionSeconds: 150,
      durationSeconds: 600,
    });
  });

  it("seeks in title time, so the player can reach a part not yet encoded", async () => {
    api.fetchTVRemoteSession
      .mockResolvedValueOnce({
        commands: [
          command(1, "seek-relative", 10),
          command(2, "seek-absolute", 400),
          // Past the end of the title, so the end of the title.
          command(3, "seek-absolute", 900),
          command(4, "seek-relative", -500),
        ],
      })
      .mockResolvedValue({ commands: [] });
    const video = partialVideo();
    const { ref, seekTo } = titleTimeline(video);

    renderHook(() =>
      useTVRemotePlayback({
        videoRef: { current: video },
        timelineRef: ref,
        title: "Film",
        onClose: vi.fn(),
      }),
    );

    await waitFor(() => expect(seekTo).toHaveBeenCalledTimes(4));
    expect(seekTo.mock.calls.map(([seconds]) => seconds)).toEqual([160, 400, 600, 0]);
    // The video's own clock is left to the player.
    expect(video.currentTime).toBe(30);
  });
});
