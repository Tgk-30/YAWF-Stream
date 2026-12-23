// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  castController,
  CastController,
  useCastState,
  type CastBridge,
  type CastPollEnvironment,
} from "./cast";
import type { CastAction, CastDevice, CastStatus } from "./tauri";

const device: CastDevice = {
  id: "uuid:tv-1",
  name: "Living Room TV",
  avControlUrl: "http://10.0.0.10/av",
  renderingControlUrl: "http://10.0.0.10/volume",
  location: "http://10.0.0.10/device.xml",
};

function setup() {
  let hidden = false;
  let parked = false;
  let environmentListener = () => {};
  let intervalCallback = () => {};
  const setIntervalMock = vi.fn((callback: () => void) => {
    intervalCallback = callback;
    return 7 as unknown as ReturnType<typeof setInterval>;
  });
  const clearIntervalMock = vi.fn();
  const environment: CastPollEnvironment = {
    hidden: () => hidden,
    parked: () => parked,
    subscribe: (listener) => {
      environmentListener = listener;
      return vi.fn(() => {
        environmentListener = () => {};
      });
    },
    setInterval: setIntervalMock,
    clearInterval: clearIntervalMock,
  };
  const statusValues: CastStatus[] = [
    { state: "PLAYING", positionSecs: 8, durationSecs: 120 },
    { state: "PLAYING", positionSecs: 10, durationSecs: 120 },
  ];
  const bridge: CastBridge = {
    discover: vi.fn(async () => [device]),
    load: vi.fn(async () => {}),
    control: vi.fn(async () => {}),
    status: vi.fn(async () => statusValues.shift() ?? {
      state: "PLAYING",
      positionSecs: 10,
      durationSecs: 120,
    }),
    setVolume: vi.fn(async () => {}),
  };
  const controller = new CastController(bridge, environment, 50);
  return {
    bridge,
    controller,
    setIntervalMock,
    clearIntervalMock,
    runInterval: () => intervalCallback(),
    setHidden: (value: boolean) => {
      hidden = value;
      environmentListener();
    },
    setParked: (value: boolean) => {
      parked = value;
      environmentListener();
    },
  };
}

const mockAttention = vi.hoisted(() => ({
  parked: false,
  listener: null as (() => void) | null,
}));

// The native module is typed exactly like `./tauri` so the mock keeps the real
// call signatures under vitest 4's single-signature `vi.fn<Fn>()` generic.
const mockNativeBridge = vi.hoisted(() => ({
  discover: vi.fn<(timeoutMs?: number) => Promise<CastDevice[]>>(async () => [
    device,
  ]),
  load: vi.fn<
    (
      device: CastDevice,
      url: string,
      title: string,
      subtitleUrl?: string | null,
    ) => Promise<void>
  >(async () => {}),
  control: vi.fn<
    (
      device: CastDevice,
      action: CastAction,
      positionSecs?: number | null,
    ) => Promise<void>
  >(async () => {}),
  status: vi.fn<(device: CastDevice) => Promise<CastStatus>>(async () => ({
    state: "PLAYING" as const,
    positionSecs: 10,
    durationSecs: 120,
  })),
  setVolume: vi.fn<(device: CastDevice, level: number) => Promise<void>>(
    async () => {},
  ),
}));

vi.mock("./attention", () => ({
  getAttentionParked: () => mockAttention.parked,
  subscribeAttention: (listener: () => void) => {
    mockAttention.listener = listener;
    return () => {
      mockAttention.listener = null;
    };
  },
}));

vi.mock("./tauri", () => ({
  castDiscover: mockNativeBridge.discover,
  castLoad: mockNativeBridge.load,
  castControl: mockNativeBridge.control,
  castStatus: mockNativeBridge.status,
  castSetVolume: mockNativeBridge.setVolume,
}));

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("CastController", () => {
  it("runs discover, pick, load, status poll, controls, and stop", async () => {
    const context = setup();
    const { bridge, controller } = context;

    await controller.discover();
    expect(controller.getSnapshot()).toMatchObject({
      phase: "selecting",
      devices: [device],
    });

    await controller.load(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
      subtitleUrl: "https://cdn.example/movie.srt",
    });
    await flush();
    expect(bridge.load).toHaveBeenCalledWith(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
      subtitleUrl: "https://cdn.example/movie.srt",
    });
    expect(controller.getSnapshot()).toMatchObject({
      phase: "casting",
      device,
      status: { positionSecs: 8 },
    });
    expect(context.setIntervalMock).toHaveBeenCalledWith(
      expect.any(Function),
      50,
    );

    context.runInterval();
    await flush();
    expect(controller.getSnapshot().status?.positionSecs).toBe(10);

    await controller.control("pause");
    await controller.control("seek", 42);
    await controller.setVolume(73);
    expect(bridge.control).toHaveBeenCalledWith(device, "pause", undefined);
    expect(bridge.control).toHaveBeenCalledWith(device, "seek", 42);
    expect(bridge.setVolume).toHaveBeenCalledWith(device, 73);

    await controller.stop();
    expect(bridge.control).toHaveBeenCalledWith(device, "stop");
    expect(controller.getSnapshot().phase).toBe("idle");
    expect(context.clearIntervalMock).toHaveBeenCalled();
    controller.dispose();
  });

  it("asks the TV less often while the window is out of sight, and never stops", async () => {
    const context = setup();
    await context.controller.discover();
    await context.controller.load(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
    });
    await flush();
    const callsWhileVisible = vi.mocked(context.bridge.status).mock.calls.length;

    context.setHidden(true);
    expect(context.setIntervalMock).toHaveBeenLastCalledWith(expect.any(Function), 30_000);
    expect(context.bridge.status).toHaveBeenCalledTimes(callsWhileVisible);
    context.runInterval();
    await flush();
    expect(context.bridge.status).toHaveBeenCalledTimes(callsWhileVisible + 1);

    context.setHidden(false);
    await flush();
    expect(context.setIntervalMock).toHaveBeenLastCalledWith(expect.any(Function), 50);
    expect(context.bridge.status).toHaveBeenCalledTimes(callsWhileVisible + 2);
    context.setParked(true);
    expect(context.setIntervalMock).toHaveBeenLastCalledWith(expect.any(Function), 30_000);
    context.controller.dispose();
  });

  it("supports subscribe and unsubscribe from cast state updates", async () => {
    const context = setup();
    const unsubscribe = context.controller.subscribe(vi.fn());

    await context.controller.discover();
    unsubscribe();
    expect(context.controller.getSnapshot().phase).toBe("selecting");
    context.controller.dispose();
  });

  it("dismisses picker when not already loading or casting", async () => {
    const context = setup();
    await context.controller.discover();

    expect(context.controller.getSnapshot().phase).toBe("selecting");
    context.controller.dismissPicker();
    expect(context.controller.getSnapshot()).toMatchObject({ phase: "idle" });

    context.controller.dispose();
  });

  it("uses default environment and native bridge when constructed without injection", async () => {
    const removeInterval = vi
      .spyOn(globalThis, "clearInterval")
      .mockImplementation(() => {});
    const addListener = vi.spyOn(document, "addEventListener");
    const removeListener = vi.spyOn(document, "removeEventListener");
    // A throwing default keeps the "an interval callback was registered"
    // expectation while staying callable for TypeScript's flow analysis.
    let pollCallback: () => void = (): void => {
      throw new Error("cast poller never registered an interval callback");
    };
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation((callback) => {
        pollCallback = callback as () => void;
        return 99 as unknown as ReturnType<typeof setInterval>;
      });

    mockNativeBridge.discover.mockResolvedValue([device]);
    const controller = new CastController();

    await controller.discover();
    await controller.load(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
    });

    expect(mockNativeBridge.discover).toHaveBeenCalledWith(2500);
    expect(mockNativeBridge.load).toHaveBeenCalledWith(device, "https://cdn.example/movie.mkv", "Movie", undefined);
    expect(addListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    expect(interval).toHaveBeenCalled();
    pollCallback();
    await flushMicrotasks();
    expect(mockNativeBridge.status).toHaveBeenCalled();

    mockAttention.parked = true;
    mockAttention.listener?.();
    expect(removeInterval).toHaveBeenCalled();

    mockAttention.parked = false;
    mockAttention.listener?.();
    // Out of sight it asks less often, so each change sets a new pace.
    expect(interval).toHaveBeenCalledTimes(3);

    await controller.stop();
    expect(mockNativeBridge.control).toHaveBeenCalledWith(device, "stop", undefined);

    controller.dispose();
    expect(removeListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));

    interval.mockRestore();
    removeInterval.mockRestore();
    addListener.mockRestore();
    removeListener.mockRestore();
  });

  it("surfaces bridge errors for discover, load, control, and setVolume", async () => {
    const controller = new CastController();
    mockNativeBridge.discover.mockRejectedValueOnce(new Error("discover failed"));

    await controller.discover();
    expect(controller.getSnapshot()).toMatchObject({
      phase: "error",
      error: expect.stringMatching(/^Couldn't look for devices\./),
    });

    mockNativeBridge.discover.mockResolvedValue([device]);
    mockNativeBridge.load.mockRejectedValueOnce(new Error("load failed"));
    await controller.load(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
    });
    expect(controller.getSnapshot()).toMatchObject({ phase: "error", error: "load failed" });

    mockNativeBridge.load.mockResolvedValue();
    mockNativeBridge.control
      .mockRejectedValueOnce(new Error("control failed"));
    mockNativeBridge.setVolume.mockRejectedValueOnce(new Error("volume failed"));

    await controller.load(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
    });
    await flush();

    await controller.setVolume(145);
    expect(mockNativeBridge.setVolume).toHaveBeenLastCalledWith(device, 100);
    expect(controller.getSnapshot().error).toBe("volume failed");

    await controller.control("pause");
    expect(mockNativeBridge.control).toHaveBeenCalledWith(device, "pause", undefined);
    expect(controller.getSnapshot().error).toBe("control failed");
    controller.dispose();
  });

  it("surfaces status polling errors", async () => {
    const context = setup();
    context.bridge.status = vi.fn(async () => {
      throw new Error("status failed");
    });

    await context.controller.load(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
    });
    await flush();

    context.runInterval();
    await flushMicrotasks();
    expect(context.controller.getSnapshot().error).toBe("status failed");
    context.controller.dispose();
  });

  it("does not clear state while loading when dismissPicker is called", async () => {
    let release: () => void = (): void => {
      throw new Error("pending load promise never exposed its resolver");
    };
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockNativeBridge.load.mockImplementationOnce(async () => pending);

    const controller = new CastController();
    const loading = controller.load(device, {
      url: "https://cdn.example/movie.mkv",
      title: "Movie",
    });

    await flush();
    expect(controller.getSnapshot().phase).toBe("loading");
    controller.dismissPicker();
    expect(controller.getSnapshot().phase).toBe("loading");

    release();
    await loading;
    controller.dispose();
  });

  it("normalizes volume values and exits cleanly when no casting target exists", async () => {
    const controller = new CastController();
    await controller.setVolume(25);
    await controller.control("pause");
    expect(controller.getSnapshot().phase).toBe("idle");

    await controller.stop();
    expect(controller.getSnapshot().phase).toBe("idle");
    controller.dispose();
  });

  it("notifies hook consumers through useSyncExternalStore", async () => {
    castController.dispose();
    const hook = renderHook(() => useCastState());
    await act(async () => {
      await castController.discover();
      await castController.load(device, {
        url: "https://cdn.example/movie.mkv",
        title: "Movie",
      });
    });

    await act(async () => {
      await castController.stop();
    });

    expect(hook.result.current.phase).toBe("idle");
    hook.unmount();
  });
});

describe("a film shared between the player and a TV", () => {
  const film = {
    url: "https://cdn.example/movie.mkv",
    title: "Movie",
    key: "Movie",
  };
  /** A set that follows commands, one step of the status poll at a time. */
  function tv(options: { startsAfterMs?: number } = {}) {
    let state = "NO_MEDIA_PRESENT";
    let at = 0;
    let since = 0;
    const position = () => Math.floor(at + (state === "PLAYING" ? (Date.now() - since) / 1000 : 0));
    const run = () => { state = "PLAYING"; since = Date.now(); };
    const bridge: CastBridge = {
      discover: vi.fn(async () => [device]),
      load: vi.fn(async () => {
        state = "TRANSITIONING";
        at = 0;
        setTimeout(run, options.startsAfterMs ?? 2_000);
      }),
      control: vi.fn(async (_device, action, to) => {
        if (action === "seek") {
          if (state !== "PLAYING" && state !== "PAUSED_PLAYBACK") throw "DLNA Seek refused: 701 Transition not available";
          at = to ?? 0;
          since = Date.now();
        }
        if (action === "pause") { at = position(); state = "PAUSED_PLAYBACK"; }
        if (action === "stop") { at = 0; state = "STOPPED"; }
      }),
      status: vi.fn(async () => ({ state, positionSecs: position(), durationSecs: 7_200, volume: 20 })),
      setVolume: vi.fn(async () => {}),
    };
    return { bridge, stopAtTheSet: () => { at = 0; state = "STOPPED"; }, never: () => { state = "STOPPED"; } };
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); mockAttention.parked = false; });

  it("carries on from where the viewer was, once the TV is ready to jump", async () => {
    const set = tv();
    const controller = new CastController(set.bridge);
    await controller.load(device, { ...film, startSeconds: 101.4 });
    // The set has the film but would refuse to jump yet, and the bar already
    // shows where it is going rather than 0:00.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(set.bridge.control).not.toHaveBeenCalled();
    expect(controller.getSnapshot().status).toMatchObject({ state: "TRANSITIONING", positionSecs: 101 });

    await vi.advanceTimersByTimeAsync(3_000);
    expect(set.bridge.control).toHaveBeenCalledTimes(1);
    expect(set.bridge.control).toHaveBeenCalledWith(device, "seek", 101);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(controller.getSnapshot().status?.positionSecs).toBeGreaterThanOrEqual(103);
    controller.dispose();
  });

  it("starts a film that was barely begun from the beginning", async () => {
    const set = tv();
    const controller = new CastController(set.bridge);
    await controller.load(device, { ...film, startSeconds: 4 });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(set.bridge.control).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("hands back the TV's place on Stop, and saves it along the way", async () => {
    const set = tv();
    const controller = new CastController(set.bridge);
    const onProgress = vi.fn();
    await controller.load(device, { ...film, startSeconds: 100, onProgress });
    await vi.advanceTimersByTimeAsync(63_000);
    expect(onProgress.mock.calls.length).toBeGreaterThan(5);
    await controller.stop();
    const { phase, handback } = controller.getSnapshot();
    expect(phase).toBe("idle");
    expect(handback).toMatchObject({ key: "Movie", byTv: false });
    expect(handback!.positionSecs).toBeGreaterThan(155);
    expect(handback!.positionSecs).toBeLessThan(165);
    expect(onProgress.mock.lastCall![0]).toBeCloseTo(handback!.positionSecs, 0);
    controller.dispose();
  });

  it("keeps the last known place when the film is stopped with the TV's remote", async () => {
    const set = tv();
    const controller = new CastController(set.bridge);
    const onEnded = vi.fn();
    await controller.load(device, { ...film, startSeconds: 600, onEnded });
    await vi.advanceTimersByTimeAsync(20_000);
    set.stopAtTheSet();
    await vi.advanceTimersByTimeAsync(5_000);
    const { phase, handback } = controller.getSnapshot();
    expect(phase).toBe("idle");
    expect(handback).toMatchObject({ byTv: true });
    expect(handback!.positionSecs).toBeGreaterThan(610);
    expect(onEnded).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("counts the film as finished when the TV stops at the end", async () => {
    const set = tv();
    const controller = new CastController(set.bridge);
    const onEnded = vi.fn();
    await controller.load(device, { ...film, startSeconds: 7_170, onEnded });
    await vi.advanceTimersByTimeAsync(30_000);
    set.stopAtTheSet();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(onEnded.mock.lastCall![0]).toBeGreaterThan(7_190);
    controller.dispose();
  });

  it("saves the TV's place only for the viewer who started it", async () => {
    const set = tv();
    const controller = new CastController(set.bridge);
    const onProgress = vi.fn();
    const store = {};
    const leave = controller.attach({ store, profileId: "ana" });
    await controller.load(device, { ...film, onProgress });
    await vi.advanceTimersByTimeAsync(10_000);
    const saved = onProgress.mock.calls.length;
    expect(saved).toBeGreaterThan(0);
    leave();
    controller.attach({ store, profileId: "ben" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onProgress).toHaveBeenCalledTimes(saved);
    controller.attach({ store, profileId: "ana" });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(onProgress.mock.calls.length).toBeGreaterThan(saved);
    controller.dispose();
  });

  it("shows the TV's own volume without fighting the slider", async () => {
    const set = tv();
    const controller = new CastController(set.bridge);
    await controller.load(device, film);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(controller.getSnapshot().volume).toBe(20);
    await controller.setVolume(35);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(controller.getSnapshot().volume).toBe(35);
    controller.dispose();
  });

  it("says so when a set takes the film but never shows it", async () => {
    const set = tv({ startsAfterMs: 1e9 });
    const controller = new CastController(set.bridge);
    await controller.load(device, { ...film, startSeconds: 60 });
    set.never();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(controller.getSnapshot()).toMatchObject({
      phase: "error",
      error: expect.stringMatching(/^Living Room TV couldn't play this\./),
    });
    controller.dispose();
  });

  it.each([
    ["DLNA SetAVTransportURI refused: 714 Illegal MIME-type", /couldn't play this\. .*another source/],
    ["Renderer returned HTTP 500 Internal Server Error", /couldn't play this\./],
    ["DLNA SetAVTransportURI request failed: error sending request", /didn't answer\. Check that it's switched on/],
  ])("explains %s in plain words", async (raw, shown) => {
    const set = tv();
    set.bridge.load = vi.fn(async () => { throw raw; });
    const controller = new CastController(set.bridge);
    await controller.load(device, film);
    expect(controller.getSnapshot().error).toMatch(shown);
    expect(controller.getSnapshot().error).not.toMatch(/DLNA|HTTP|Renderer/);
    controller.dispose();
  });

  it("explains a server address the TV cannot use", async () => {
    const set = tv();
    set.bridge.load = vi.fn(async () => { throw "DLNA SetAVTransportURI refused: 716 Resource not found"; });
    const controller = new CastController(set.bridge);
    await controller.load(device, { ...film, url: "http://127.0.0.1:43110/api/external-stream/a/b" });
    expect(controller.getSnapshot().error).toMatch(/home network address/);
    controller.dispose();
  });
});
