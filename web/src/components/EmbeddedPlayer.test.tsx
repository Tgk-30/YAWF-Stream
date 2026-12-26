// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { Suspense } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const renderPlayerMock = vi.hoisted(() => ({
  callback: null as ((ev: { name: string; data: unknown }) => void) | null,
  init: vi.fn(),
  destroy: vi.fn(),
  command: vi.fn(),
  observeProperties: vi.fn(),
  setProperty: vi.fn(),
  getProperty: vi.fn(),
}));
const iconMock = vi.hoisted(() => vi.fn(({ name }: { name: string }) => <span data-icon={name} />));
const storeMock = vi.hoisted(() => ({
  settings: { subtitleFontScale: 1, subtitleTextColor: "#ffffff", subtitleBgOpacity: 0.55 },
  updateSettings: vi.fn(),
}));
const openInExternalPlayerMock = vi.hoisted(() => vi.fn(async () => "opened"));

const tauriWindowMock = vi.hoisted(() => ({
  setFullscreen: vi.fn(async (_fullscreen: boolean) => {}),
  isFullscreen: vi.fn(async () => false),
  onResized: vi.fn(async (_callback: () => void) => () => {}),
}));

vi.mock("../lib/renderPlayer", () => ({
  init: renderPlayerMock.init,
  destroy: renderPlayerMock.destroy,
  command: renderPlayerMock.command,
  setProperty: renderPlayerMock.setProperty,
  getProperty: renderPlayerMock.getProperty,
  observeProperties: renderPlayerMock.observeProperties,
  setVideoMarginRatio: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/window", () => {
  return { getCurrentWindow: () => tauriWindowMock };
});

vi.mock("../lib/tauri", () => ({
  openInExternalPlayer: openInExternalPlayerMock,
  isTauri: () => false,
}));

vi.mock("./Icon", () => ({
  Icon: iconMock,
}));

// The player's subtitle panel reads its look from here.
vi.mock("../store/AppStore", () => ({
  useAppStore: () => ({
    settings: storeMock.settings,
    updateSettings: storeMock.updateSettings,
  }),
}));

import { EmbeddedPlayer } from "./EmbeddedPlayer";
import { POST_START_STALL_TIMEOUT_MS } from "../lib/playbackStall";
import * as castModule from "../lib/cast";

const initialViewport = {
  width: window.innerWidth,
  height: window.innerHeight,
  scale: window.devicePixelRatio,
};

function setViewport(width: number, height: number, scale = 1): void {
  Object.defineProperties(window, {
    innerWidth: { configurable: true, value: width },
    innerHeight: { configurable: true, value: height },
    devicePixelRatio: { configurable: true, value: scale },
  });
}

function emitProperty(name: string, data: unknown): void {
  const callback = renderPlayerMock.callback;
  if (callback == null) throw new Error("mpv property listener is not ready");
  act(() => callback({ name, data }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  renderPlayerMock.callback = null;
  renderPlayerMock.init.mockReset();
  renderPlayerMock.init.mockResolvedValue(undefined);
  renderPlayerMock.destroy.mockReset();
  renderPlayerMock.destroy.mockResolvedValue(undefined);
  renderPlayerMock.command.mockReset();
  renderPlayerMock.command.mockResolvedValue(undefined);
  renderPlayerMock.observeProperties.mockImplementation(
    async (
      _properties: unknown,
      callback: (ev: { name: string; data: unknown }) => void,
    ) => {
      renderPlayerMock.callback = callback;
      return () => {};
    },
  );
  renderPlayerMock.setProperty.mockResolvedValue(undefined);
  renderPlayerMock.getProperty.mockResolvedValue([]);
  tauriWindowMock.setFullscreen.mockResolvedValue(undefined);
  tauriWindowMock.isFullscreen.mockResolvedValue(false);
  tauriWindowMock.onResized.mockResolvedValue(() => {});
  iconMock.mockClear();
  openInExternalPlayerMock.mockClear();
  setViewport(1024, 768);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  setViewport(initialViewport.width, initialViewport.height, initialViewport.scale);
});

describe("EmbeddedPlayer listener cleanup", () => {
  it("unsubscribes an observation listener that resolves after unmount", async () => {
    let resolveObserve: ((unlisten: () => void) => void) | undefined;
    const unlisten = vi.fn();
    renderPlayerMock.observeProperties.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveObserve = resolve;
      }),
    );
    const { unmount } = render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.observeProperties).toHaveBeenCalled());
    unmount();
    await act(async () => {
      resolveObserve?.(unlisten);
      await Promise.resolve();
    });
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes a late Tauri resize listener after unmount", async () => {
    let resolveResize: ((unlisten: () => void) => void) | undefined;
    const unlisten = vi.fn();
    tauriWindowMock.onResized.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveResize = resolve;
      }),
    );
    const { unmount } = render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(tauriWindowMock.onResized).toHaveBeenCalled());
    unmount();
    await act(async () => {
      resolveResize?.(unlisten);
      await Promise.resolve();
    });
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});

describe("EmbeddedPlayer control geometry", () => {
  it("keeps transport controls in the true center column", () => {
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Test movie"
        onClose={() => {}}
        onPlayNext={() => {}}
      />,
    );

    const center = screen
      .getByRole("button", { name: "Pause" })
      .closest(".embed-buttons-center");
    expect(center).not.toBeNull();
    expect(center).toContainElement(
      screen.getByRole("button", { name: "Back 10 seconds" }),
    );
    expect(center).toContainElement(
      screen.getByRole("button", { name: "Forward 10 seconds" }),
    );

    expect(
      screen.getByRole("slider", { name: "Volume" }).closest(".embed-buttons-left"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Fullscreen" }).closest(".embed-buttons-right"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Next episode" }).closest(".embed-buttons-right"),
    ).not.toBeNull();
  });

  it("uses equal flexible side columns so the center column stays at 50%", () => {
    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    expect(css).toContain(
      "grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);",
    );
  });
});

describe("EmbeddedPlayer precise native seeking", () => {
  async function renderReadyPlayer(): Promise<void> {
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", false),
    );
  }

  it("uses the paused fractional position for an exact absolute skip", async () => {
    await renderReadyPlayer();
    emitProperty("time-pos", 25.3);
    emitProperty("pause", true);
    renderPlayerMock.command.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Back 10 seconds" }));

    expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [15.3, "absolute"]);
    expect(renderPlayerMock.command).not.toHaveBeenCalledWith(
      "seek",
      expect.arrayContaining(["relative"]),
    );
  });

  it("accumulates repeated rapid skips from the optimistic position", async () => {
    await renderReadyPlayer();
    emitProperty("time-pos", 25.3);
    renderPlayerMock.command.mockClear();
    const forward = screen.getByRole("button", { name: "Forward 10 seconds" });

    fireEvent.click(forward);
    fireEvent.click(forward);

    expect(renderPlayerMock.command).toHaveBeenNthCalledWith(1, "seek", [35.3, "absolute"]);
    expect(renderPlayerMock.command).toHaveBeenNthCalledWith(2, "seek", [45.3, "absolute"]);
  });

  it("clamps a backward skip at the lower boundary", async () => {
    await renderReadyPlayer();
    emitProperty("time-pos", 3.25);
    renderPlayerMock.command.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Back 10 seconds" }));

    expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [0, "absolute"]);
  });

  it("clamps repeated forward skips at a known duration", async () => {
    await renderReadyPlayer();
    emitProperty("duration", 30);
    emitProperty("time-pos", 25.3);
    renderPlayerMock.command.mockClear();
    const forward = screen.getByRole("button", { name: "Forward 10 seconds" });

    fireEvent.click(forward);
    fireEvent.click(forward);

    expect(renderPlayerMock.command).toHaveBeenNthCalledWith(1, "seek", [30, "absolute"]);
    expect(renderPlayerMock.command).toHaveBeenNthCalledWith(2, "seek", [30, "absolute"]);
  });

  it("keeps forward seeking available while duration is unknown", async () => {
    await renderReadyPlayer();
    emitProperty("time-pos", 25.3);
    renderPlayerMock.command.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Forward 10 seconds" }));

    expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [35.3, "absolute"]);
  });

  it("uses the absolute path for a modified keyboard skip", async () => {
    await renderReadyPlayer();
    emitProperty("time-pos", 100.25);
    renderPlayerMock.command.mockClear();

    fireEvent.keyDown(window, { key: "ArrowLeft", shiftKey: true });

    expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [40.25, "absolute"]);
  });

  it("keeps the shortcuts working after a control was clicked with the mouse", async () => {
    await renderReadyPlayer();
    emitProperty("time-pos", 100);
    renderPlayerMock.command.mockClear();
    renderPlayerMock.setProperty.mockClear();
    const forward = screen.getByRole("button", { name: "Forward 10 seconds" });
    fireEvent.pointerDown(forward);
    forward.focus();

    fireEvent.keyDown(forward, { key: "ArrowLeft" });
    expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [95, "absolute"]);
    fireEvent.keyDown(forward, { key: " " });
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", true);
    expect(forward).not.toHaveFocus();
  });

  it("does not implicitly resume paused playback while skipping", async () => {
    await renderReadyPlayer();
    emitProperty("time-pos", 25.3);
    emitProperty("pause", true);
    renderPlayerMock.setProperty.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Forward 10 seconds" }));

    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("pause", false);
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });
});

describe("EmbeddedPlayer playback controls", () => {
  it("pauses native playback before using the owned external-player handoff", async () => {
    const onOpenExternalPlayer = vi.fn(async () => {});
    render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        onOpenExternalPlayer={onOpenExternalPlayer}
        externalActionStatus="Opened in VLC."
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.command).toHaveBeenCalledWith(
      "loadfile",
      ["https://server.example/api/stream/session-1"],
    ));
    renderPlayerMock.setProperty.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Open in external player" }));

    await waitFor(() => {
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", true);
      expect(onOpenExternalPlayer).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Opened in VLC.");
    expect(screen.getByRole("status")).toHaveClass("embed-menu-status");
    expect(screen.getByRole("status")).not.toHaveClass("embed-menu-error");
  });

  it("marks the chosen aspect ratio and HDR output", async () => {
    render(<EmbeddedPlayer url="https://server.example/movie.mkv" title="Movie" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const wide = screen.getByRole("button", { name: "16:9" });
    expect(screen.getAllByRole("button", { name: "Auto", pressed: true })).toHaveLength(2);
    expect(wide).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(wide);

    await waitFor(() => expect(wide).toHaveAttribute("aria-pressed", "true"));
    expect(wide).toHaveClass("is-active");
    expect(screen.getAllByRole("button", { name: "Auto", pressed: true })).toHaveLength(1);
    // The row said "1.777778", the value the engine gets.
    expect(screen.getByText("Aspect ratio").parentElement).toHaveTextContent("Aspect ratio16:9");
    // The class alone did nothing here: the menu had no style for it.
    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    expect(css).toMatch(/\.embed-menu \.chip\.is-active \{[^}]*background:/);
  });

  it("does not offer an active external-player action without an owned callback", () => {
    render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        externalActionStatus="A stale status"
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.queryByRole("button", { name: "Open in external player" })).toBeNull();
    expect(screen.queryByText("A stale status")).toBeNull();
  });

  it("coalesces duplicate external handoffs while native pause is pending", async () => {
    const pause = deferred<void>();
    renderPlayerMock.setProperty.mockImplementation(async (name, value) => {
      if (name === "pause" && value === true) await pause.promise;
    });
    const onOpenExternalPlayer = vi.fn(async () => {});
    render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        onOpenExternalPlayer={onOpenExternalPlayer}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const action = screen.getByRole("button", { name: "Open in external player" });
    fireEvent.click(action);
    fireEvent.click(action);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Opening external player…" })).toBeDisabled();

    await act(async () => pause.resolve());
    await waitFor(() => expect(onOpenExternalPlayer).toHaveBeenCalledTimes(1));
  });

  it("does not launch after a pending native pause becomes stale or unmounts", async () => {
    const stalePause = deferred<void>();
    renderPlayerMock.setProperty.mockImplementation(async (name, value) => {
      if (name === "pause" && value === true) await stalePause.promise;
    });
    const onOpenExternalPlayer = vi.fn(async () => {});
    const view = render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        onOpenExternalPlayer={onOpenExternalPlayer}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Open in external player" }));
    act(() => {
      view.rerender(
        <EmbeddedPlayer
          url="https://server.example/api/stream/session-2"
          title="Movie"
          onOpenExternalPlayer={onOpenExternalPlayer}
          onClose={() => {}}
        />,
      );
    });
    await act(async () => stalePause.resolve());
    expect(onOpenExternalPlayer).not.toHaveBeenCalled();

    const unmountPause = deferred<void>();
    renderPlayerMock.setProperty.mockImplementation(async (name, value) => {
      if (name === "pause" && value === true) await unmountPause.promise;
    });
    if (screen.queryByRole("button", { name: "Open in external player" }) == null) {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Open in external player" }));
    view.unmount();
    await act(async () => unmountPause.resolve());
    expect(onOpenExternalPlayer).not.toHaveBeenCalled();
  });

  it("does not launch after the player closes during a pending native pause", async () => {
    const pause = deferred<void>();
    renderPlayerMock.setProperty.mockImplementation(async (name, value) => {
      if (name === "pause" && value === true) await pause.promise;
    });
    const onOpenExternalPlayer = vi.fn(async () => {});
    const onClose = vi.fn();
    render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        onOpenExternalPlayer={onOpenExternalPlayer}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Open in external player" }));
    fireEvent.click(screen.getByRole("button", { name: "Close player" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => pause.resolve());
    expect(onOpenExternalPlayer).not.toHaveBeenCalled();
  });

  it("surfaces external handoff failures and allows a retry", async () => {
    const onOpenExternalPlayer = vi.fn()
      .mockRejectedValueOnce("No supported player")
      .mockResolvedValueOnce(undefined);
    render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        onOpenExternalPlayer={onOpenExternalPlayer}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Open in external player" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No other player could be opened. Install VLC, IINA or mpv, then try again.",
    );
    const retry = screen.getByRole("button", { name: "Open in external player" });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(onOpenExternalPlayer).toHaveBeenCalledTimes(2));
  });

  it("offers Server Optimized controls in native playback settings and preserves position", async () => {
    const switchOptimized = vi.fn(async () => {});
    const switchOriginal = vi.fn();
    render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        serverOptimized={{ qualities: ["auto", "720p", "480p", "360p"] }}
        onSwitchServerOptimized={switchOptimized}
        onSwitchDeviceOriginal={switchOriginal}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.observeProperties).toHaveBeenCalled());
    emitProperty("time-pos", 42);
    emitProperty("pause", true);
    emitProperty("volume", 64);
    emitProperty("mute", true);
    emitProperty("speed", 1.25);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("button", { name: "Device Original" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "360p" }));
    expect(switchOptimized).toHaveBeenCalledWith("360p", 42, {
      paused: true,
      volume: 0.64,
      muted: true,
      playbackRate: 1.25,
    });
  });

  it("restores paused optimized playback state when returning to native", async () => {
    render(
      <EmbeddedPlayer
        url="https://server.example/api/stream/session-1"
        title="Movie"
        startPositionSeconds={42}
        sourceSwitchState={{
          paused: true,
          volume: 0.64,
          muted: true,
          playbackRate: 1.25,
        }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.command).toHaveBeenCalledWith(
      "loadfile",
      ["https://server.example/api/stream/session-1", "replace", "-1", "start=+42"],
    ));
    await waitFor(() => {
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("volume", 64);
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("mute", true);
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("speed", 1.25);
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", true);
    });
  });

  it("only shows the Next episode control when a next target exists", () => {
    const { rerender } = render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    expect(screen.queryByRole("button", { name: "Next episode" })).toBeNull();

    rerender(
      <EmbeddedPlayer
        url="https://example.test/episode.mkv"
        title="Show"
        onClose={() => {}}
        onPlayNext={() => {}}
        nextLabel="S2 E6 - The Arrival"
      />,
    );
    expect(screen.getByRole("button", { name: "Next episode" })).toBeInTheDocument();
  });

  it("toggles mute and restores the remembered volume level", async () => {
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("volume", 72);

    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("mute", true);
    expect(screen.getByRole("button", { name: "Unmute" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("mute", false);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("volume", 72);
  });

  it("keeps native mute state separate from the actual volume property events", async () => {
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    const slider = screen.getByRole("slider", { name: "Volume" });

    emitProperty("volume", 64);
    emitProperty("mute", true);
    expect(slider).toHaveValue("64");
    expect(screen.getByRole("button", { name: "Unmute" })).toBeInTheDocument();

    emitProperty("volume", 0);
    emitProperty("mute", false);
    expect(slider).toHaveValue("0");
    expect(screen.getByRole("button", { name: "Unmute" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("volume", 64);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("mute", false);
  });

  it("keeps the Audio control in place while native track discovery is pending", () => {
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    expect(screen.getByRole("button", { name: "Audio" })).toBeInTheDocument();
  });

  it("expands native audio codes while retaining titles and subtitle labels", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 7, type: "audio", lang: "eng", title: "eng", codec: "aac", selected: true },
      {
        id: 9,
        type: "audio",
        lang: "eng",
        title: "English commentary 5.1",
        codec: "eac3",
      },
      { id: 11, type: "sub", lang: "eng", title: "eng" },
    ]);
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 3);

    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(screen.getByRole("menuitemradio", { name: "English · aac" })).toBeInTheDocument();
    const commentary = screen.getByRole("menuitemradio", {
      name: "English commentary 5.1 · English · eac3",
    });
    fireEvent.click(commentary);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("aid", "9");

    fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
    expect(screen.getByRole("menuitemradio", { name: "English" })).toBeInTheDocument();
  });

  it("lists the file's own subtitles in the search panel, where Off turns them off", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 11, type: "sub", lang: "eng", title: "eng", selected: true },
      { id: 12, type: "sub", lang: "fre", title: "fre" },
    ]);
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);
    fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "English" }));

    fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Search and translate/ }));
    const panel = await screen.findByRole("dialog", { name: "Subtitles" });
    expect(within(panel).getByRole("button", { name: "English" })).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).getByRole("button", { name: "French" })).toHaveAttribute("aria-pressed", "false");
    const off = within(panel).getByRole("button", { name: "Off" });
    expect(off).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(off);
    expect(renderPlayerMock.setProperty).toHaveBeenLastCalledWith("sid", "no");
    expect(off).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(panel).getByRole("button", { name: "French" }));
    expect(renderPlayerMock.setProperty).toHaveBeenLastCalledWith("sid", "12");
  });

  it("lifts the subtitle line above the time bar while the controls show", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return (this.classList.contains("embed-scrub")
        ? { top: window.innerHeight * 0.83, height: 24 }
        : { top: 0, height: 0 }) as DOMRect;
    });
    onTestFinished(() => rect.mockRestore());
    const places = () => renderPlayerMock.setProperty.mock.calls
      .filter(([name]) => name === "sub-pos").map(([, value]) => value);
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}}
        savedPrefs={{ subtitlePosition: 95 } as never} />,
    );
    await waitFor(() => expect(places()).toEqual([83]));

    // The slider in Playback settings shows where the line really goes.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(places()).toEqual([83, 95]));
    fireEvent.change(screen.getByRole("slider", { name: /^Subtitle position/ }), { target: { value: "60" } });
    await waitFor(() => expect(places()).toEqual([83, 95, 60]));
    // A place that is above the bar anyway stays when the menu closes.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await act(async () => {});
    expect(places()).toEqual([83, 95, 60]);
  });

  it("names subtitles by language, without their format, and numbers twins", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "sub", lang: "eng", codec: "subrip" },
      { id: 2, type: "sub", lang: "fre", title: "Forced", codec: "hdmv_pgs_subtitle" },
      { id: 3, type: "sub", lang: "spa", codec: "subrip" },
      { id: 4, type: "sub", lang: "spa", codec: "ass" },
      { id: 5, type: "sub", lang: "und", codec: "ass" },
    ]);
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 5);
    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
    await screen.findByRole("menuitemradio", { name: "English" });
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "Off", "English", "Forced · French", "Spanish · 1", "Spanish · 2", "Track 5",
    ]);
    // The spoken summary uses the same names, also for a track without a title.
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Spanish · 2" }));
    expect(await screen.findByText(/Subtitles Spanish · 2\. Subtitle delay/)).toBeInTheDocument();
  });

  it("preserves the predecessor casing for unknown native language labels", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 12, type: "audio", lang: "xyz", title: "", codec: "eac3", selected: true },
    ]);
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 1);
    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(screen.getByRole("menuitemradio", { name: "xyz · eac3" })).toBeInTheDocument();
  });

  it("uses numbered fallbacks for blank native original and undetermined languages", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 4, type: "audio", lang: "und", title: "", codec: "aac", selected: true },
      { id: 5, type: "audio", lang: "original", title: "", codec: "eac3" },
    ]);
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);
    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(screen.getByRole("menuitemradio", { name: "Track 1 · aac" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "Track 2 · eac3" })).toBeInTheDocument();
  });

  it("keeps an explicit Original native title when the language is original", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 4, type: "audio", lang: "original", title: "Original", codec: "aac", selected: true },
    ]);
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 1);
    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(screen.getByRole("menuitemradio", { name: "Original · aac" })).toBeInTheDocument();
  });

  it("suppresses undetermined language beside an explicit Original native title", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 4, type: "audio", lang: "und", title: "Original", codec: "aac", selected: true },
    ]);
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 1);
    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(screen.getByRole("menuitemradio", { name: "Original · aac" })).toBeInTheDocument();
  });

  it("keeps meaningful titles and explicit unknown title casing in native labels", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 4, type: "audio", lang: "xyz", title: "Director channel", codec: "eac3", selected: true },
      { id: 5, type: "audio", lang: "xyz", title: "xYz", codec: "aac" },
    ]);
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);
    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(screen.getByRole("menuitemradio", { name: "Director channel · XYZ · eac3" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "xYz · aac" })).toBeInTheDocument();
  });

  it("refreshes tracks from the native track-list count event and matches a title when lang is und", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "audio", lang: "eng", title: "English 5.1", selected: true },
      { id: 2, type: "audio", lang: "und", title: "Deutsch 5.1" },
    ]);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        playerPreferences={{ defaultAudioLanguage: "deu" }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);

    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("aid", "2"),
    );
  });

  it("leaves the stream-selected native audio unchanged when no global language matches", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "audio", lang: "eng", title: "English", selected: true },
    ]);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        playerPreferences={{ defaultAudioLanguage: "Japanese" }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 1);

    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("aid", "1");
  });

  it("prefers remembered audio only when remembering track choices is enabled", async () => {
    const tracks = [
      { id: 1, type: "audio", lang: "eng", title: "English", selected: true },
      { id: 2, type: "audio", lang: "deu", title: "German" },
    ];
    renderPlayerMock.getProperty.mockResolvedValue(tracks);
    const { rerender } = render(
      <EmbeddedPlayer
        url="https://example.test/remembered.mkv"
        title="Movie"
        savedPrefs={{ preferredAudioLang: "eng" }}
        playerPreferences={{ defaultAudioLanguage: "deu", rememberPerTitleTrackChoices: true }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("aid", "1"),
    );

    renderPlayerMock.setProperty.mockClear();
    rerender(
      <EmbeddedPlayer
        url="https://example.test/default.mkv"
        title="Movie"
        savedPrefs={{ preferredAudioLang: "eng" }}
        playerPreferences={{ defaultAudioLanguage: "deu", rememberPerTitleTrackChoices: false }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("aid", "2"),
    );
  });

  it("applies configured native volume and speed using Settings units", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "audio", lang: "eng", title: "English", selected: true },
    ]);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        playerPreferences={{ defaultVolume: 35, defaultPlaybackSpeed: 1.5 }}
        onClose={() => {}}
      />,
    );
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("volume", 35),
    );
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("mute", false);
    emitProperty("track-list/count", 1);
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("speed", 1.5),
    );
  });

  it("keeps a remembered subtitle over a global subtitle-off default", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "audio", lang: "eng", title: "English", selected: true },
      { id: 2, type: "sub", lang: "deu", title: "German subtitles" },
    ]);
    render(
      <EmbeddedPlayer
        url="https://example.test/subtitles.mkv"
        title="Movie"
        savedPrefs={{ preferredSubId: "2" }}
        playerPreferences={{ defaultSubtitleBehavior: "off", rememberPerTitleTrackChoices: true }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("sid", "2"),
    );
    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("sid", "no");
  });

  // Another player knows the file's first subtitle only by its common name, and
  // the number of a track means nothing outside this file.
  it.each([
    { chosen: "English", carried: "Embedded subtitles", saved: "eng" },
    { chosen: "French", carried: "fre", saved: "fre" },
    { chosen: "Songs · French", carried: "fre", saved: "3" },
    { chosen: "Off", carried: "no", saved: "no" },
  ])("takes the subtitle $chosen along to a smaller quality and to the next time", async ({ chosen, carried, saved }) => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "sub", lang: "eng", codec: "subrip" },
      { id: 2, type: "sub", lang: "fre", codec: "subrip" },
      { id: 3, type: "sub", lang: "fre", title: "Songs", codec: "ass" },
    ]);
    const switchOptimized = vi.fn();
    const onProgress = vi.fn();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onProgress={onProgress}
        serverOptimized={{ qualities: ["360p"] }} onSwitchServerOptimized={switchOptimized}
        onSwitchDeviceOriginal={vi.fn()} onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 3);
    fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: chosen }));
    emitProperty("duration", 600);
    emitProperty("time-pos", 42);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "360p" }));
    expect(switchOptimized).toHaveBeenCalledWith("360p", 42, expect.objectContaining({ subtitlePreference: carried }));
    cleanup();
    expect(onProgress.mock.lastCall?.[2]).toMatchObject({ preferredSubId: saved });
  });

  it.each([
    ["Embedded subtitles", "1"], ["subtitle_0", "1"], ["fr", "2"], ["no", "no"],
  ])("shows the subtitle %s chosen in the player before", async (carried, id) => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "sub", lang: "eng" },
      { id: 2, type: "sub", lang: "fre" },
    ]);
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}}
        savedPrefs={{ preferredSubId: id === "2" ? "1" : "2" }}
        sourceSwitchState={{ paused: false, volume: 1, muted: false, playbackRate: 1, subtitlePreference: carried }} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 2);
    await waitFor(() => expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("sid", id));
    // Only ever this one, so no other subtitle flashes up on the way.
    const sent = renderPlayerMock.setProperty.mock.calls.filter(([name]) => name === "sid");
    expect(new Set(sent.map(([, value]) => value))).toEqual(new Set([id]));
  });

  it.each([
    ["a film remembered with subtitles off", { preferredSubId: "no" }, {}],
    ["subtitles off by default", undefined, { defaultSubtitleBehavior: "off" as const }],
  ])("starts without subtitles, before the first picture: %s", async (_name, savedPrefs, playerPreferences) => {
    // The native player ignores a property sent before it has been created.
    const created = deferred<void>();
    renderPlayerMock.init.mockReturnValueOnce(created.promise);
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "audio", lang: "eng", title: "English", selected: true },
      { id: 1, type: "sub", lang: "eng", title: "English subtitles", selected: true },
    ]);
    render(
      <EmbeddedPlayer
        url="https://example.test/off.mkv"
        title="Movie"
        savedPrefs={savedPrefs}
        playerPreferences={playerPreferences}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.init).toHaveBeenCalled());
    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("sid", "no");
    created.resolve();
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", false),
    );
    const calls = renderPlayerMock.setProperty.mock.calls.map((call) => call.join(" "));
    expect(calls).toContain("sid no");
    expect(calls.indexOf("sid no")).toBeLessThan(calls.indexOf("pause false"));
  });

  it("switches full screen with F11 too", async () => {
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    fireEvent.keyDown(window, { key: "F11" });
    await waitFor(() => expect(tauriWindowMock.setFullscreen).toHaveBeenCalledWith(true));
  });

  it("sets native default volume before unpausing", async () => {
    render(
      <EmbeddedPlayer
        url="https://example.test/quiet.mkv"
        title="Movie"
        playerPreferences={{ defaultVolume: 0 }}
        onClose={() => {}}
      />,
    );
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", false),
    );
    const calls = renderPlayerMock.setProperty.mock.calls;
    const volumeAt = calls.findIndex(([name, value]) => name === "volume" && value === 0);
    const muteAt = calls.findIndex(([name, value]) => name === "mute" && value === true);
    const unpauseAt = calls.findIndex(([name, value]) => name === "pause" && value === false);
    expect(volumeAt).toBeGreaterThanOrEqual(0);
    expect(muteAt).toBeGreaterThanOrEqual(0);
    expect(volumeAt).toBeLessThan(unpauseAt);
    expect(muteAt).toBeLessThan(unpauseAt);
  });

  it("does not let an empty stream-default language delay the configured speed", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([{ id: 9, type: "video", title: "Video" }]);
    render(
      <EmbeddedPlayer
        url="https://example.test/video-only.mkv"
        title="Movie"
        playerPreferences={{ defaultAudioLanguage: "", defaultPlaybackSpeed: 1.25 }}
        onClose={() => {}}
      />,
    );
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("speed", 1.25),
    );
    emitProperty("track-list/count", 1);
    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("aid", "9");
  });

  it("does not consume the restore when a video-only track list arrives first", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([{ id: 9, type: "video", title: "Video" }]);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        playerPreferences={{ defaultAudioLanguage: "German" }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("track-list/count", 1);
    await waitFor(() => expect(renderPlayerMock.getProperty).toHaveBeenCalled());
    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("aid", "2");

    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "video", title: "Video" },
      { id: 2, type: "audio", lang: "deu", title: "German" },
    ]);
    emitProperty("track-list/count", 2);
    await waitFor(() =>
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("aid", "2"),
    );
  });

  it("draws the buffered range from the absolute demuxer cache timestamp", async () => {
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("duration", 100);
    emitProperty("time-pos", 25);
    // demuxer-cache-time is the ABSOLUTE last buffered timestamp, not a
    // time-ahead delta: 40s cached of a 100s file must draw 40%, not 65%.
    emitProperty("demuxer-cache-time", 40);

    await waitFor(() => {
      const buffered = document.body.querySelector(".embed-scrub-buffered") as HTMLElement;
      expect(buffered.style.width).toBe("40%");
    });
  });

  it("toggles the right time readout between remaining and total duration", async () => {
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("duration", 100);
    emitProperty("time-pos", 25);

    const readout = await screen.findByRole("button", { name: "Show total duration" });
    await waitFor(() => expect(readout).toHaveTextContent("-1:15"));
    fireEvent.click(readout);
    expect(screen.getByRole("button", { name: "Show remaining time" })).toHaveTextContent(
      "1:40",
    );
  });

  it("maps seek-offset native progress back to the original timeline", async () => {
    const onProgress = vi.fn();
    render(
      <EmbeddedPlayer
        url="https://example.test/stream/index.m3u8"
        title="Movie"
        timelineOffsetSeconds={700}
        onProgress={onProgress}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    await waitFor(() =>
      expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", [
        "https://example.test/stream/index.m3u8",
      ]),
    );
    emitProperty("duration", 100);
    emitProperty("time-pos", 12);

    await waitFor(() =>
      expect(onProgress).toHaveBeenCalledWith(
        712,
        800,
        expect.any(Object),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute(
        "aria-valuenow",
        "712",
      ),
    );
    expect(document.querySelector(".embed-time")).toHaveTextContent("11:52");
  });

  it("coalesces rapid native clock/cache events into scrubber-only updates", async () => {
    vi.useFakeTimers();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    emitProperty("duration", 100);
    // First position also drops the initial spinner. Settle that one parent
    // render, then assert the rapid steady-state events do not recreate icons.
    emitProperty("time-pos", 0.8);
    emitProperty("time-pos", 1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    iconMock.mockClear();

    for (let pos = 2; pos <= 20; pos += 1) {
      emitProperty("time-pos", pos);
      emitProperty("demuxer-cache-time", pos + 20);
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute(
      "aria-valuenow",
      "1",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute(
      "aria-valuenow",
      "20",
    );
    expect(document.body.querySelector<HTMLElement>(".embed-scrub-buffered")?.style.width).toBe("40%");
    expect(iconMock).not.toHaveBeenCalled();
  });

  it("pauses on a single stage click but fullscreen toggles on double click without pausing", async () => {
    vi.useFakeTimers();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    renderPlayerMock.setProperty.mockClear();
    const stage = document.querySelector<HTMLElement>(".embed-stage");
    if (stage == null) throw new Error("stage missing");

    fireEvent.click(stage);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(220);
    });
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", true);

    renderPlayerMock.setProperty.mockClear();
    fireEvent.click(stage);
    fireEvent.doubleClick(stage);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(tauriWindowMock.setFullscreen).toHaveBeenCalledWith(true);
    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("pause", true);
  });

  it("opens the merged details panel to Shortcuts and Escape closes it before closing the player", () => {
    const onClose = vi.fn();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={onClose} />,
    );

    fireEvent.keyDown(window, { key: "?" });
    const panel = screen.getByRole("dialog", { name: "Player details and shortcuts" });
    expect(panel).toHaveTextContent("Info");
    expect(panel).toHaveTextContent("Shortcuts");
    expect(screen.getByRole("tabpanel", { name: "Shortcuts" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Player details and shortcuts" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("uses distinct conventional icons for audio and subtitle controls", async () => {
    renderPlayerMock.getProperty.mockResolvedValue([
      { id: 1, type: "audio", title: "English" },
      { id: 2, type: "sub", title: "English CC" },
    ]);
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    fireEvent.keyDown(window, { key: "c" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Audio" })).toBeInTheDocument());

    const audioButton = screen.getByRole("button", { name: "Audio" });
    const subtitleButton = screen.getByRole("button", { name: "Subtitles" });
    expect(audioButton.querySelector('[data-icon="audio"]')).not.toBeNull();
    expect(subtitleButton.querySelector('[data-icon="captions"]')).not.toBeNull();
  });

  it("uses the Tauri window API from the fullscreen button in both directions", async () => {
    let fullscreenState = false;
    tauriWindowMock.isFullscreen.mockImplementation(async () => fullscreenState);
    tauriWindowMock.setFullscreen.mockImplementation(async (next) => {
      fullscreenState = next;
    });
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    await waitFor(() => expect(tauriWindowMock.setFullscreen).toHaveBeenCalledWith(true));
    await screen.findByRole("button", { name: "Exit fullscreen" });

    fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));
    await waitFor(() => expect(tauriWindowMock.setFullscreen).toHaveBeenCalledWith(false));
  });

  it("keeps the top buttons below a Mac window's title bar, and only in a window", async () => {
    let fullscreenState = false;
    tauriWindowMock.isFullscreen.mockImplementation(async () => fullscreenState);
    tauriWindowMock.setFullscreen.mockImplementation(async (next) => {
      fullscreenState = next;
    });
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    const player = document.querySelector(".embed-player")!;
    expect(player).not.toHaveClass("is-fullscreen");

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    await screen.findByRole("button", { name: "Exit fullscreen" });
    expect(player).toHaveClass("is-fullscreen");

    // The strip is measured by the app (set_film_title_bar_on_main). Every part
    // of the player that hangs from the top edge moves with it.
    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    const popover = readFileSync("src/components/player/PlayerInfoPopover.css", "utf8");
    expect(css).toMatch(
      /\.embed-player:not\(\.is-fullscreen\) \{\s*--player-top-shift: max\(0px, calc\(var\(--film-title-bar\) - 14px\)\);/,
    );
    for (const [name, rule] of [
      ["the title row", css.match(/\.embed-top \{[^}]*\}/)?.[0]],
      ["the fullscreen message", css.match(/\.embed-fullscreen-error \{[^}]*\}/)?.[0]],
      ["player details", popover.match(/\.player-info-popover \{[^}]*\}/)?.[0]],
    ] as const) {
      expect(rule, name).toContain("+ var(--player-top-shift, 0px)");
    }
  });

  it("keeps the libmpv lifecycle alive through a native fullscreen round trip", async () => {
    let fullscreenState = false;
    let onResized: (() => void) | undefined;
    tauriWindowMock.isFullscreen.mockImplementation(async () => fullscreenState);
    tauriWindowMock.setFullscreen.mockImplementation(async (next) => {
      fullscreenState = next;
    });
    tauriWindowMock.onResized.mockImplementation(async (callback) => {
      onResized = callback;
      return () => {};
    });
    const onClose = vi.fn();
    const { rerender } = render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={onClose} />,
    );

    await waitFor(() => {
      expect(renderPlayerMock.init).toHaveBeenCalledTimes(1);
      expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", [
        "https://example.test/movie.mkv",
      ]);
      expect(tauriWindowMock.onResized).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    await screen.findByRole("button", { name: "Exit fullscreen" });
    fullscreenState = true;
    await act(async () => {
      onResized?.();
      await Promise.resolve();
    });

    fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));
    await waitFor(() => expect(tauriWindowMock.setFullscreen).toHaveBeenLastCalledWith(false));
    fullscreenState = false;
    await act(async () => {
      onResized?.();
      await Promise.resolve();
    });
    await screen.findByRole("button", { name: "Fullscreen" });

    rerender(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={onClose} />,
    );
    expect(renderPlayerMock.init).toHaveBeenCalledTimes(1);
    expect(renderPlayerMock.destroy).not.toHaveBeenCalled();
  });

  it("shows the paused now-playing screen and resumes immediately", async () => {
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Example Show"
        nowPlaying={{
          year: 2026,
          runtimeMinutes: 48,
          rating: 8.4,
          episodeLabel: "S2 E5 - The Arrival",
          overview: "The crew make a difficult discovery.",
          backdropUrl: "https://image.test/backdrop.jpg",
        }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("pause", true);

    expect(screen.getByLabelText(/^Paused:/)).toBeInTheDocument();
    expect(
      screen.getByText(
        (_, element) =>
          element?.classList.contains("player-pause-meta") === true &&
          element.textContent === "S2 E5 - The Arrival202648m★ 8.4",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("The crew make a difficult discovery.")).toBeInTheDocument();

    // The whole pause screen is the resume affordance (no separate button).
    fireEvent.click(screen.getByLabelText(/^Paused:/));
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", false);
    expect(screen.queryByLabelText(/^Paused:/)).toBeNull();
  });

  it("keeps native chrome interactive above the pause overlay", async () => {
    const onClose = vi.fn();
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onClose={onClose}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("pause", true);
    renderPlayerMock.setProperty.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Close player" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("pause", false);

    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    expect(css).toMatch(/\.embed-controls\s*\{[^}]*z-index:\s*7;[^}]*pointer-events:\s*none;/s);
    expect(css).toMatch(
      /\.embed-player\.show-controls \.embed-top,[\s\S]*?\.embed-player\.show-controls \.embed-bottom,[\s\S]*?pointer-events:\s*auto;/,
    );
  });

  it("reserves native paused content above the complete native bottom-control stack", () => {
    const embeddedCss = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    const pauseCss = readFileSync(
      "src/components/player/PlayerPauseOverlay.css",
      "utf8",
    );
    const nativeRoot = embeddedCss.match(/\.embed-player\s*\{([^}]*)\}/)?.[1];
    const nativePause = pauseCss.match(
      /\.embed-player \.player-pause-content\s*\{([^}]*)\}/,
    )?.[1];

    expect(nativeRoot).toBeDefined();
    expect(nativeRoot).toMatch(
      /--player-native-osd-reserve:\s*calc\([\s\S]*52px[\s\S]*\+ 24px[\s\S]*\+ calc\(12px[\s\S]*\+ 60px[\s\S]*var\(--safe-area-bottom\)/,
    );
    expect(nativePause).toBeDefined();
    expect(nativePause).toMatch(
      /max-height:\s*calc\(\s*var\(--screen-height\)[\s\S]*var\(--player-native-osd-reserve\)/,
    );
    expect(nativePause).toMatch(
      /margin-bottom:\s*calc\(\s*var\(--player-native-osd-reserve\)\s*\+ calc\(10px \* var\(--density-scale\)\)/,
    );
    expect(nativePause).toMatch(/overflow:\s*hidden;/);
  });

  it("bounds native short-landscape pause copy without clipping the title", () => {
    const pauseCss = readFileSync(
      "src/components/player/PlayerPauseOverlay.css",
      "utf8",
    );
    const shortLandscapeStart = pauseCss.indexOf(
      "@media (min-width: 561px) and (max-width: 950px) and (max-height: 500px)",
    );
    const reducedMotionStart = pauseCss.indexOf(
      "@media (prefers-reduced-motion: reduce)",
      shortLandscapeStart,
    );
    const shortLandscape = pauseCss.slice(shortLandscapeStart, reducedMotionStart);

    expect(shortLandscapeStart).toBeGreaterThanOrEqual(0);
    expect(reducedMotionStart).toBeGreaterThan(shortLandscapeStart);
    expect(shortLandscape).toMatch(
      /\.webview-player \.player-pause-content,\s*\.embed-player \.player-pause-content\s*\{[^}]*width:\s*calc\([^}]*var\(--safe-area-left\)[^}]*var\(--safe-area-right\)/,
    );
    expect(shortLandscape).toMatch(
      /\.embed-player \.player-pause-content\s*\{[^}]*margin:\s*0\s+0\s+calc\(var\(--player-native-osd-reserve\)[^}]*max\(calc\(22px \* var\(--density-scale\)\), var\(--safe-area-left\)\)/,
    );
    expect(shortLandscape).toMatch(
      /\.embed-player \.player-pause-content h2\s*\{[^}]*overflow:\s*hidden;[^}]*line-height:\s*1\.1;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/,
    );
    expect(shortLandscape).toMatch(
      /\.embed-player \.player-pause-overview\s*\{[^}]*margin-top:[^}]*line-height:\s*1\.4;[^}]*-webkit-line-clamp:\s*1;/,
    );
    expect(shortLandscape).not.toMatch(
      /\.embed-player \.player-pause-(?:content h2|overview)\s*\{[^}]*display:\s*none;/,
    );
  });

  it("compacts native pause metadata at 750px-wide short desktop heights", () => {
    const pauseCss = readFileSync(
      "src/components/player/PlayerPauseOverlay.css",
      "utf8",
    );
    const shortDesktopStart = pauseCss.indexOf(
      "@media (min-width: 750px) and (max-height: 700px)",
    );
    const reducedMotionStart = pauseCss.indexOf(
      "@media (prefers-reduced-motion: reduce)",
      shortDesktopStart,
    );
    const shortDesktop = pauseCss.slice(shortDesktopStart, reducedMotionStart);

    expect(shortDesktopStart).toBeGreaterThanOrEqual(0);
    expect(reducedMotionStart).toBeGreaterThan(shortDesktopStart);
    expect(shortDesktop).not.toContain(".webview-player");
    expect(shortDesktop).toMatch(
      /\.embed-player \.player-pause-content h2\s*\{[^}]*display:\s*-webkit-box;[^}]*overflow:\s*hidden;[^}]*font-size:\s*clamp\(1\.75rem,[^}]*2\.5rem\);[^}]*line-height:\s*1\.08;[^}]*text-overflow:\s*ellipsis;[^}]*-webkit-box-orient:\s*vertical;[^}]*-webkit-line-clamp:\s*2;/,
    );
    expect(shortDesktop).toMatch(
      /\.embed-player \.player-pause-eyebrow\s*\{[^}]*margin-bottom:\s*calc\(8px \* var\(--density-scale\)\);/,
    );
    expect(shortDesktop).toMatch(
      /\.embed-player \.player-pause-meta\s*\{[^}]*gap:\s*calc\(6px \* var\(--density-scale\)\);[^}]*margin-top:\s*calc\(10px \* var\(--density-scale\)\);/,
    );
    expect(shortDesktop).toMatch(
      /\.embed-player \.player-pause-overview\s*\{[^}]*margin-top:\s*calc\(8px \* var\(--density-scale\)\);[^}]*font-size:\s*0\.875rem;[^}]*line-height:\s*1\.4;[^}]*-webkit-line-clamp:\s*2;/,
    );
    expect(shortDesktop).not.toMatch(
      /\.embed-player \.player-pause-(?:eyebrow|meta|overview)\s*\{[^}]*display:\s*none;/,
    );
    expect(shortDesktop).not.toMatch(
      /\.embed-player \.player-pause-content\s*\{/,
    );
  });

  it("falls back to a title-only pause screen when Detail metadata is absent", async () => {
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Just the title"
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("pause", true);

    expect(screen.getByLabelText(/^Paused:/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Just the title" })).toBeInTheDocument();
    expect(document.querySelector(".player-pause-meta")).toBeNull();
  });

  it("keeps Escape layering: close a menu first, then close the player", () => {
    const onClose = vi.fn();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={onClose} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Speed" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on one Escape after the auto-hide timer hides clean player chrome", async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={onClose} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    emitProperty("duration", 120);
    emitProperty("time-pos", 8);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3200);
    });
    expect(document.querySelector(".embed-player")).not.toHaveClass("show-controls");

    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("EmbeddedPlayer under the cast picker", () => {
  it("leaves Escape and Space to the picker instead of closing or pausing", async () => {
    const onClose = vi.fn();
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={onClose} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    renderPlayerMock.setProperty.mockClear();
    const picker = document.createElement("section");
    picker.className = "cast-picker";
    document.body.append(picker);
    try {
      fireEvent.keyDown(document.body, { key: "Escape" });
      fireEvent.keyDown(document.body, { key: " " });
      expect(onClose).not.toHaveBeenCalled();
      expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("pause", expect.anything());
    } finally {
      picker.remove();
    }
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

describe("EmbeddedPlayer while a TV has the film", () => {
  const media = { url: "https://example.test/movie.mkv", title: "Movie", key: "Movie\n" };
  const idle: castModule.CastState = {
    phase: "idle", devices: [], device: null, status: null, volume: 50, error: null, media: null, handback: null,
  };

  it.each([
    [{ key: "Movie\n", positionSecs: 191, byTv: false }, true],
    [{ key: "Movie\n", positionSecs: 191, byTv: true }, false],
  ])("hides its own screens, then carries on from the TV's place (%o)", async (handback, playsOn) => {
    let castState = idle;
    const spy = vi.spyOn(castModule, "useCastState").mockImplementation(() => castState);
    try {
      const player = () => <EmbeddedPlayer url={media.url} title="Movie" onClose={() => {}} />;
      const { rerender } = render(player());
      await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
      emitProperty("duration", 300);
      emitProperty("time-pos", 101);

      castState = {
        ...idle,
        phase: "casting",
        media,
        device: { id: "tv", name: "Living Room TV", avControlUrl: "", renderingControlUrl: null, location: "" },
        status: { state: "PLAYING", positionSecs: 101, durationSecs: 300 },
      };
      rerender(player());
      emitProperty("pause", true);
      expect(screen.getByText("Showing on Living Room TV")).toBeInTheDocument();
      expect(screen.queryByLabelText(/^Paused:/), "the film is playing, just not here").toBeNull();

      renderPlayerMock.command.mockClear();
      renderPlayerMock.setProperty.mockClear();
      castState = { ...idle, handback };
      rerender(player());
      expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [191, "absolute"]);
      if (playsOn) expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", false);
      else {
        expect(renderPlayerMock.setProperty).not.toHaveBeenCalledWith("pause", false);
        expect(screen.getByLabelText(/^Paused:/)).toBeInTheDocument();
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("does not save its own older place over the TV's when closed", async () => {
    const casting: castModule.CastState = {
      ...idle,
      phase: "casting",
      media,
      device: { id: "tv", name: "Living Room TV", avControlUrl: "", renderingControlUrl: null, location: "" },
      status: { state: "PLAYING", positionSecs: 191, durationSecs: 300 },
    };
    const onProgress = vi.fn();
    const onClose = vi.fn();
    const spy = vi.spyOn(castModule, "useCastState").mockReturnValue(casting);
    try {
      render(<EmbeddedPlayer url={media.url} title="Movie" onProgress={onProgress} onClose={onClose} />);
      await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
      emitProperty("duration", 300);
      onProgress.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /^Close/ }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onProgress).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps its controls hidden under the TV's, against the rule that shows the player", () => {
    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    expect(css).toMatch(
      /html\.mpv-active \.embed-player\.is-casting \.embed-bottom,\s*html\.mpv-active \.embed-player\.is-casting \.embed-bottom \*\s*\{[^}]*visibility:\s*hidden/,
    );
  });
});

describe("EmbeddedPlayer popover material", () => {
  it("player popovers must not sample live video through a backdrop blur", () => {
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Speed" }));
    const menu = screen.getByRole("menu");
    expect(menu.classList).not.toContain("glass-raised");
    expect((menu as HTMLElement).style.backdropFilter).toBe("");
    expect((menu as HTMLElement).style.getPropertyValue("-webkit-backdrop-filter")).toBe("");

    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    expect(css).not.toMatch(/\.embed-menu\s*\{[^}]*backdrop-filter/);
    expect(css).toMatch(/\.embed-menu\s*\{[^}]*background:\s*rgba\(12, 14, 22, 1\);/s);
    // All nine speeds fit into the smallest window, and a longer list shows that it goes on.
    expect(css).toMatch(/\.embed-menu\s*\{[^}]*max-height:\s*max\(46vh, calc\(100vh - 200px\)\);/s);
    expect(css).toMatch(/\.embed-menu\s*\{[^}]*background-attachment:\s*local, scroll;/s);
  });

  it("player details must not sample live video through a backdrop blur", () => {
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Player details and shortcuts" }));
    const panel = screen.getByRole("dialog", { name: "Player details and shortcuts" });
    expect(panel.classList).not.toContain("glass-raised");
    expect((panel as HTMLElement).style.backdropFilter).toBe("");
    expect((panel as HTMLElement).style.getPropertyValue("-webkit-backdrop-filter")).toBe("");

    const css = readFileSync("src/components/player/PlayerInfoPopover.css", "utf8");
    expect(css).not.toMatch(/\.player-info-popover\s*\{[^}]*backdrop-filter/);
    expect(css).toMatch(
      /\.player-info-popover\s*\{[^}]*background:\s*rgba\(12, 14, 22, 1\);/s,
    );
  });

  it("moves popover menu focus with arrow and home/end keys", async () => {
    const user = userEvent.setup();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );

    await user.click(screen.getByRole("button", { name: "Speed" }));
    const menu = screen.getByRole("menu");
    const items = screen.getAllByRole("menuitemradio");
    expect(items).toHaveLength(9);

    // It opens on the choice in use, so Enter changes nothing by accident.
    const normal = items.findIndex((item) => item.textContent === "Normal");
    expect(normal).toBeGreaterThan(0);
    expect(items[normal]).toHaveFocus();

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(items[normal + 1]).toHaveFocus();

    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(items[normal]).toHaveFocus();

    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement).toBe(items[items.length - 1]);

    fireEvent.keyDown(menu, { key: "Home" });
    expect(document.activeElement).toBe(items[0]);
  });

  it("returns focus to the exact popover trigger after item selection", async () => {
    const user = userEvent.setup();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    const trigger = screen.getByRole("button", { name: "Speed" });

    await user.click(trigger);
    await user.click(screen.getByRole("menuitemradio", { name: "1.25×" }));

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("returns focus to the exact popover trigger after Escape", async () => {
    const user = userEvent.setup();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    const trigger = screen.getByRole("button", { name: "Speed" });

    await user.click(trigger);
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("returns focus to the exact popover trigger after scrim dismissal", async () => {
    const user = userEvent.setup();
    render(
      <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />,
    );
    const trigger = screen.getByRole("button", { name: "Speed" });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Close menu" }));

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("updates subtitle delay settings from the slider component", async () => {
    renderPlayerMock.setProperty.mockClear();

    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onClose={() => {}}
        savedPrefs={{
          playbackSpeed: 1,
          preferredAudioId: null,
          preferredAudioLang: null,
          preferredSubId: "no",
          subtitleDelay: 0,
        }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    const subtitleSize = screen.getByRole("slider", { name: /Subtitle size/ });
    fireEvent.change(subtitleSize, { target: { value: "1.7" } });

    expect(storeMock.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ subtitleFontScale: 1.7 }));
  });

  it("lists each sound device once", async () => {
    // Every property answers with this list; only the menu of devices reads it as one.
    renderPlayerMock.getProperty.mockResolvedValue([
      { name: "auto", description: "Autoselect device" },
      { name: "coreaudio/a", description: "Headphones" },
      { name: "coreaudio/b", description: "USB DAC" },
      { name: "coreaudio/c", description: "USB DAC" },
      { name: "avfoundation/a", description: "Headphones" },
    ]);
    render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const list = await screen.findByRole("combobox", { name: /Audio output device/ });
    await waitFor(() => expect(within(list).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["System default", "Headphones", "USB DAC", "USB DAC"]));
  });

  it("shows subtitles in the look chosen in Settings, and in the panel's", async () => {
    const usual = storeMock.settings;
    storeMock.settings = { subtitleFontScale: 1.4, subtitleTextColor: "#ffe066", subtitleBgOpacity: 0.85 };
    onTestFinished(() => { storeMock.settings = usual; });
    const player = <EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />;
    const { rerender } = render(player);
    // One that an older mpv doesn't know must not keep the film from starting.
    renderPlayerMock.setProperty.mockImplementation(async (name: string) => {
      if (name === "sub-border-style") throw new Error("property unavailable");
    });
    await waitFor(() => expect(renderPlayerMock.setProperty.mock.calls).toEqual(expect.arrayContaining([
      ["sub-scale", 1.4], ["sub-color", "#ffe066"], ["sub-border-style", "background-box"], ["sub-back-color", "#d9000000"],
    ])));

    fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Search and translate/ }));
    const panel = await screen.findByRole("dialog", { name: "Subtitles" });
    fireEvent.click(within(panel).getByRole("button", { name: "Larger subtitles" }));
    expect(storeMock.updateSettings).toHaveBeenLastCalledWith(expect.objectContaining({ subtitleFontScale: 1.5 }));

    renderPlayerMock.setProperty.mockClear();
    storeMock.settings = { ...storeMock.settings, subtitleFontScale: 1.5, subtitleBgOpacity: 0 };
    rerender(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
    // Only what changed; without a background the words keep their dark edge.
    expect(renderPlayerMock.setProperty.mock.calls).toEqual([
      ["sub-scale", 1.5], ["sub-border-style", "outline-and-shadow"], ["sub-back-color", "#00000000"],
    ]);
  });

  it("applies a playback speed selection and closes the popover", async () => {
    const user = userEvent.setup();
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onClose={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Speed" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    await user.click(screen.getByRole("menuitemradio", { name: "1.25×" }));
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("speed", 1.25);
  });

  it("updates subtitle and audio delay settings from slider controls", async () => {
    renderPlayerMock.setProperty.mockClear();
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onClose={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    const subtitleDelay = screen.getByRole("slider", { name: /Subtitle delay/ });
    const audioDelay = screen.getByRole("slider", { name: /Audio delay/ });
    fireEvent.change(subtitleDelay, { target: { value: "-3.4" } });
    fireEvent.change(audioDelay, { target: { value: "1.8" } });

    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("sub-delay", -3.4);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("audio-delay", 1.8);
  });
});

describe("window-anchored controls and playback diagnostics", () => {
  it("escapes an inset Detail block and stays window-anchored after dimensions arrive", async () => {
    // This is the shipped sequence: Detail starts 244 CSS px from the left at
    // desktop width and has scrolled to its movie stream picker. Its backdrop
    // filter makes it a containing block for fixed descendants. Source-dimension
    // events must never turn into inline control geometry.
    setViewport(1440, 900, 2);
    const detail = document.createElement("div");
    detail.className = "detail";
    detail.style.cssText =
      "position: fixed; inset: 0 0 0 244px; overflow-y: auto; backdrop-filter: blur(28px);";
    detail.scrollTop = 700;
    document.body.appendChild(detail);

    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Test movie"
        onClose={() => {}}
      />,
      { container: detail },
    );

    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    const player = screen
      .getByRole("button", { name: "Pause" })
      .closest<HTMLElement>(".embed-player");
    const controls = player?.querySelector<HTMLElement>(".embed-controls");

    // The full-window overlay must not inherit Detail's 244 px x-offset or its
    // 700 px scroll displacement.
    expect(player?.parentElement).toBe(document.body);
    expect(detail).not.toContainElement(player);
    expect(controls).not.toHaveAttribute("style");

    emitProperty("dwidth", 3840);
    expect(controls).not.toHaveAttribute("style");

    emitProperty("dheight", 2160);
    expect(controls).not.toHaveAttribute("style");

    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    expect(css).toMatch(/\.embed-controls\s*\{[^}]*inset:\s*0;/s);
  });

  it("keeps the full-window contract before the first frame and for audio-only media", async () => {
    render(
      <EmbeddedPlayer
        url="https://example.test/audio.mka"
        title="Audio"
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    const controls = document.querySelector<HTMLElement>(".embed-controls");
    expect(controls).not.toHaveAttribute("style");

    emitProperty("dwidth", null);
    emitProperty("dheight", null);
    expect(controls).not.toHaveAttribute("style");
  });

  it("shows the native engine plus source and backing-display dimensions", async () => {
    setViewport(1000, 700, 2);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Test movie"
        sourceFileName="Test.Movie.2160p.WEB-DL.H265.mkv"
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());
    emitProperty("video-params/w", 3840);
    emitProperty("video-params/h", 2160);

    fireEvent.click(screen.getByRole("button", { name: "Player details and shortcuts" }));
    const dialog = screen.getByRole("dialog", { name: "Player details and shortcuts" });
    expect(dialog).toHaveTextContent("Native mpv");
    expect(dialog).toHaveTextContent("3840 × 2160 px");
    expect(dialog).toHaveTextContent("2000 × 1400 px");
    expect(dialog).toHaveTextContent("Test.Movie.2160p.WEB-DL.H265.mkv");
  });
});

describe("EmbeddedPlayer decode-failure fallback", () => {
  // The window mpv's watchdog uses (mirrors FIRST_FRAME_WATCHDOG_MS).
  const WATCHDOG_MS = 25_000;

  it("puts resume options after the mpv 0.38 playlist-index slot", async () => {
    render(
      <EmbeddedPlayer
        url="https://example.test/resumed.mkv"
        title="Resumed"
        startPositionSeconds={125.9}
        onClose={() => {}}
      />,
    );

    await waitFor(() =>
      expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", [
        "https://example.test/resumed.mkv",
        "replace",
        "-1",
        "start=+125",
      ]),
    );
  });

  it.each([3, 3595])("forces exact native recovery resume at %s seconds", async (start) => {
    render(
      <EmbeddedPlayer
        url="https://example.test/recovered.mkv"
        title="Recovered"
        startPositionSeconds={start}
        sourceSwitchState={{ paused: false, volume: 1, muted: false, playbackRate: 1 }}
        onClose={() => {}}
      />,
    );

    await waitFor(() =>
      expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", [
        "https://example.test/recovered.mkv",
        "replace",
        "-1",
        `start=+${start}`,
      ]),
    );
  });

  it("[native-start89] floors fractional handoff only at the bridge and preserves logical state", async () => {
    const switchOptimized = vi.fn(async () => {});
    render(<EmbeddedPlayer url="https://example.test/fraction.mkv" title="Fraction"
      startPositionSeconds={13.875}
      sourceSwitchState={{ paused: true, volume: 0.64, muted: true, playbackRate: 1.25 }}
      serverOptimized={{ qualities: ["480p"] }} onSwitchServerOptimized={switchOptimized} onSwitchDeviceOriginal={() => {}}
      onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", true));
    expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", ["https://example.test/fraction.mkv", "replace", "-1", "start=+13"]);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("volume", 64);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("mute", true);
    expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("speed", 1.25);
    emitProperty("aid", "2");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "480p" }));
    expect(switchOptimized).toHaveBeenCalledExactlyOnceWith("480p", 13.875, {
      paused: true, volume: 0.64, muted: true, playbackRate: 1.25,
      audioPreference: { id: "2", language: null },
    });
  });

  it("[native-start89] serializes subsecond playing handoff as integer zero without discarding its clock", async () => {
    const switchOptimized = vi.fn(async () => {});
    render(<EmbeddedPlayer url="https://example.test/subsecond.mkv" title="Subsecond"
      startPositionSeconds={0.5} sourceSwitchState={{ paused: false, volume: 1, muted: false, playbackRate: 1 }}
      serverOptimized={{ qualities: ["480p"] }} onSwitchServerOptimized={switchOptimized} onSwitchDeviceOriginal={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", false));
    expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", ["https://example.test/subsecond.mkv", "replace", "-1", "start=+0"]);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "480p" }));
    expect(switchOptimized).toHaveBeenCalledWith("480p", 0.5, expect.objectContaining({ paused: false }));
  });

  it("[native-start89] keeps ordinary fractional bookmark serialization integer-compatible", async () => {
    render(<EmbeddedPlayer url="https://example.test/bookmark.mkv" title="Bookmark" startPositionSeconds={125.9} onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", ["https://example.test/bookmark.mkv", "replace", "-1", "start=+125"]));
  });

  it("[native-start89] omits invalid or unsafe resume options instead of sending an unrepresentable start", async () => {
    for (const start of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1, 1e21]) {
      renderPlayerMock.command.mockClear();
      const view = render(<EmbeddedPlayer url="https://example.test/invalid.mkv" title="Invalid"
        startPositionSeconds={start} sourceSwitchState={{ paused: true, volume: 1, muted: false, playbackRate: 1 }} onClose={() => {}} />);
      await waitFor(() => expect(renderPlayerMock.command).toHaveBeenCalled());
      expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", ["https://example.test/invalid.mkv"]);
      view.unmount();
      await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    }
  });

  it("[native-start89] accepts the largest safe integer as decimal bridge-compatible seconds", async () => {
    render(<EmbeddedPlayer url="https://example.test/safe.mkv" title="Safe"
      startPositionSeconds={Number.MAX_SAFE_INTEGER} sourceSwitchState={{ paused: true, volume: 1, muted: false, playbackRate: 1 }} onClose={() => {}} />);
    await waitFor(() => expect(renderPlayerMock.command).toHaveBeenCalledWith("loadfile", ["https://example.test/safe.mkv", "replace", "-1", "start=+9007199254740991"]));
  });

  it("passes the stream-scoped bearer separately from the playback URL", async () => {
    const authorization = `Bearer ${"A".repeat(43)}`;
    render(
      <EmbeddedPlayer
        url="https://stream.example/api/stream/stream_123"
        title="Server stream"
        playbackAuthorization={authorization}
        onClose={() => {}}
      />,
    );

    await waitFor(() =>
      expect(renderPlayerMock.command).toHaveBeenCalledWith(
        "loadfile",
        ["https://stream.example/api/stream/stream_123"],
        authorization,
      ),
    );
    expect("https://stream.example/api/stream/stream_123").not.toContain(authorization);
  });

  it("opens the player chosen in Settings from the error card, with the stream authorization and place", async () => {
    renderPlayerMock.command.mockRejectedValue(new Error("load failed"));
    const authorization = `Bearer ${"A".repeat(43)}`;
    render(
      <EmbeddedPlayer
        url="https://stream.example/api/stream/stream_0123456789abcdef0123456789abcdef"
        title="Server stream"
        playbackAuthorization={authorization}
        preferredPlayer="VLC"
        startPositionSeconds={84}
        onClose={() => {}}
      />,
    );

    const button = await screen.findByRole(
      "button",
      { name: "Open in external player" },
      { timeout: 4000 },
    );
    fireEvent.click(button);
    await waitFor(() =>
      expect(openInExternalPlayerMock).toHaveBeenCalledWith(
        "https://stream.example/api/stream/stream_0123456789abcdef0123456789abcdef",
        "VLC",
        authorization,
        84,
      ),
    );
  });

  it("routes a persistent loadfile rejection through native fallback", async () => {
    // Both the first attempt AND the one silent retry fail.
    renderPlayerMock.command.mockRejectedValue(
      new Error("mpv command failed: Raw(-4)"),
    );
    const onPlaybackError = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/rejected.mkv"
        title="Rejected"
        startPositionSeconds={125}
        onPlaybackError={onPlaybackError}
        onClose={() => {}}
      />,
    );

    await waitFor(
      () =>
        expect(onPlaybackError).toHaveBeenCalledWith(
          expect.objectContaining({ message: "mpv command failed: Raw(-4)" }),
        ),
      { timeout: 4000 },
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("recovers from a transient loadfile rejection with one silent retry", async () => {
    renderPlayerMock.command.mockRejectedValueOnce(
      new Error("mpv command failed: Raw(-1)"),
    );
    const onPlaybackError = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/hiccup.mkv"
        title="Hiccup"
        onPlaybackError={onPlaybackError}
        onClose={() => {}}
      />,
    );

    // The retry (after an ~800ms wait) issues loadfile a second time and
    // playback proceeds without ever surfacing an error.
    await waitFor(
      () => {
        const loadfileCalls = renderPlayerMock.command.mock.calls.filter(
          (c) => c[0] === "loadfile",
        );
        expect(loadfileCalls.length).toBe(2);
      },
      { timeout: 4000 },
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(onPlaybackError).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hands off to the webview when mpv reports an end-file decode error", async () => {
    // The gap this closes: loadfile SUCCEEDS (so the init try/catch sees nothing)
    // but the file then fails to decode, surfacing asynchronously as an end-file
    // ERROR event. The Rust core forwards only reason=ERROR, so any end-file with
    // error:true must trigger the parent's webview fallback.
    const onPlaybackError = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/corrupt.mkv"
        title="Corrupt"
        onPlaybackError={onPlaybackError}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());

    emitProperty("end-file", { error: true, code: -12 });
    expect(onPlaybackError).toHaveBeenCalledTimes(1);
  });

  it("ignores an end-file that is not a genuine error (normal EOF)", async () => {
    const onPlaybackError = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onPlaybackError={onPlaybackError}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());

    emitProperty("end-file", { error: false });
    expect(onPlaybackError).not.toHaveBeenCalled();
  });

  it("requests the webview fallback only once when errors repeat", async () => {
    const onPlaybackError = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/corrupt.mkv"
        title="Corrupt"
        onPlaybackError={onPlaybackError}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(renderPlayerMock.callback).not.toBeNull());

    emitProperty("end-file", { error: true, code: -12 });
    emitProperty("end-file", { error: true, code: -12 });
    expect(onPlaybackError).toHaveBeenCalledTimes(1);
  });

  it("hands off to the webview when no first frame arrives within the watchdog window", async () => {
    vi.useFakeTimers();
    try {
      const onPlaybackError = vi.fn(async () => true);
      render(
        <EmbeddedPlayer
          url="https://example.test/stalled.mkv"
          title="Stalled"
          onPlaybackError={onPlaybackError}
          onClose={() => {}}
        />,
      );
      // The mocked init chain is microtask-only, so a single async tick arms the
      // watchdog. No time-pos is ever emitted (mpv accepted the file but never
      // decodes a frame).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        await vi.advanceTimersByTimeAsync(1);
      });
      // The init chain is fully done once the unpause lands (the watchdog arms
      // right after it); asserting on the callback alone raced the 25s window.
      expect(renderPlayerMock.setProperty).toHaveBeenCalledWith("pause", false);
      expect(onPlaybackError).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(WATCHDOG_MS);
      });
      expect(onPlaybackError).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stands the watchdog down once the first frame is shown", async () => {
    vi.useFakeTimers();
    try {
      const onPlaybackError = vi.fn(async () => true);
      render(
        <EmbeddedPlayer
          url="https://example.test/movie.mkv"
          title="Movie"
          onPlaybackError={onPlaybackError}
          onClose={() => {}}
        />,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // A first time-pos ≈ first frame, well before the window closes.
      emitProperty("time-pos", 0.5);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(WATCHDOG_MS);
      });
      expect(onPlaybackError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("EmbeddedPlayer post-start stall recovery", () => {
  it("requests a fresh resolution when cache playback stops after the first frame", async () => {
    vi.useFakeTimers();
    const onPlaybackStall = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        timelineOffsetSeconds={10}
        onPlaybackStall={onPlaybackStall}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    emitProperty("time-pos", 42);
    emitProperty("paused-for-cache", true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POST_START_STALL_TIMEOUT_MS);
    });
    expect(onPlaybackStall).toHaveBeenCalledWith(
      52,
      expect.objectContaining({ paused: false, playbackRate: 1 }),
    );
  });

  it("resets the post-start window on cache progress", async () => {
    vi.useFakeTimers();
    const onPlaybackStall = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onPlaybackStall={onPlaybackStall}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    emitProperty("time-pos", 5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POST_START_STALL_TIMEOUT_MS - 1_000);
    });
    emitProperty("demuxer-cache-time", 90);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(onPlaybackStall).not.toHaveBeenCalled();
  });

  it("does not let repeated cache-frontier noise mask a stall", async () => {
    vi.useFakeTimers();
    const onPlaybackStall = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onPlaybackStall={onPlaybackStall}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    emitProperty("time-pos", 5);
    emitProperty("demuxer-cache-time", 90);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POST_START_STALL_TIMEOUT_MS - 1_000);
    });
    emitProperty("demuxer-cache-time", 90);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(onPlaybackStall).toHaveBeenCalledTimes(1);
  });

  it("does not recover while the viewer has paused", async () => {
    vi.useFakeTimers();
    const onPlaybackStall = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onPlaybackStall={onPlaybackStall}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    emitProperty("time-pos", 5);
    emitProperty("pause", true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POST_START_STALL_TIMEOUT_MS * 2);
    });
    expect(onPlaybackStall).not.toHaveBeenCalled();
  });

  it("does not recover while mpv is seeking", async () => {
    vi.useFakeTimers();
    const onPlaybackStall = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onPlaybackStall={onPlaybackStall}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    emitProperty("time-pos", 5);
    emitProperty("seeking", true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POST_START_STALL_TIMEOUT_MS * 2);
    });
    expect(onPlaybackStall).not.toHaveBeenCalled();
  });

  it("keeps the watchdog disabled when scrubbing ends before mpv seeking", async () => {
    vi.useFakeTimers();
    const onPlaybackStall = vi.fn(async () => true);
    render(
      <EmbeddedPlayer
        url="https://example.test/movie.mkv"
        title="Movie"
        onPlaybackStall={onPlaybackStall}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    emitProperty("duration", 100);
    emitProperty("time-pos", 5);
    emitProperty("seeking", true);
    const scrubber = screen.getByRole("slider", { name: "Seek" });
    fireEvent.pointerDown(scrubber, { pointerId: 1, clientX: 10 });
    fireEvent.pointerUp(scrubber, { pointerId: 1 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POST_START_STALL_TIMEOUT_MS * 2);
    });
    expect(onPlaybackStall).not.toHaveBeenCalled();
  });
});

describe("EmbeddedPlayer predictive up next", () => {
  async function renderPredictive(props: Partial<React.ComponentProps<typeof EmbeddedPlayer>> = {}) {
    vi.useFakeTimers();
    const onPlayNext = vi.fn();
    renderPlayerMock.getProperty.mockImplementation(async (name: string) =>
      name === "chapter-list" ? [{ title: "End Credits", time: 700 }] : [],
    );
    render(
      <EmbeddedPlayer
        url="https://example.test/episode.mkv"
        title="Episode"
        nextLabel="S1 E2"
        onPlayNext={onPlayNext}
        onClose={() => {}}
        {...props}
      />,
    );
    await act(async () => { await Promise.resolve(); });
    emitProperty("duration", 800);
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    return onPlayNext;
  }

  it("arms only at a trusted late credits marker and does not play immediately", async () => {
    const onPlayNext = await renderPredictive();
    emitProperty("time-pos", 650);
    expect(screen.queryByText("Up next")).toBeNull();
    emitProperty("time-pos", 700);
    expect(screen.getByText("Up next")).toBeTruthy();
    expect(onPlayNext).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
    expect(onPlayNext).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(onPlayNext).toHaveBeenCalledTimes(1);
  });

  it("keeps generic prediction manual until EOF and honors disabled and dismissed auto advance", async () => {
    const onPlayNext = await renderPredictive({ autoCountdown: false });
    renderPlayerMock.getProperty.mockImplementation(async () => []);
    emitProperty("time-pos", 795);
    expect(screen.getByText("Up next")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(onPlayNext).not.toHaveBeenCalled();
    emitProperty("eof-reached", true);
    expect(screen.getByText("Up next")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Up next")).toBeNull();
  });

  it("pauses countdown and resets a dismissed prompt after a backward seek", async () => {
    const onPlayNext = await renderPredictive();
    emitProperty("time-pos", 700);
    emitProperty("pause", true);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(onPlayNext).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    emitProperty("time-pos", 600);
    expect(screen.queryByText("Up next")).toBeNull();
    emitProperty("pause", false);
    emitProperty("time-pos", 700);
    expect(screen.getByText("Up next")).toBeTruthy();
  });
});


describe("native terminal transport88", () => {
  async function startNative(extra: Partial<React.ComponentProps<typeof EmbeddedPlayer>> = {}) {
    const props = { url: "https://example.test/transport.mkv", title: "Transport", onClose: () => {}, ...extra };
    const view = render(<EmbeddedPlayer {...props} />);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    return { ...view, props };
  }
  function progressNative() {
    emitProperty("duration", 3600);
    emitProperty("time-pos", 89.25); emitProperty("time-pos", 90.25);
  }
  it("[native-reset88] retains confirmed clock and intent through terminal decoder reset", async () => {
    const fresh = vi.fn(async () => true), fallback = vi.fn(async () => true), ended = vi.fn(), next = vi.fn(), progress = vi.fn();
    await startNative({ timelineOffsetSeconds: 100, onPlaybackStall: fresh, onPlaybackError: fallback, onEnded: ended, onPlayNext: next, onProgress: progress });
    progressNative(); progress.mockClear();
    emitProperty("time-pos", 0); emitProperty("pause", true);
    emitProperty("end-file", { error: true, code: -13 });
    expect(fresh).toHaveBeenCalledExactlyOnceWith(190.25, expect.objectContaining({ paused: false }));
    expect(fallback).not.toHaveBeenCalled(); expect(progress).not.toHaveBeenCalled(); expect(ended).not.toHaveBeenCalled(); expect(next).not.toHaveBeenCalled();
  });
  it("[native-order88] fences early EOF then ERROR and duplicate EOF while fresh resolution is pending", async () => {
    const pending = deferred<boolean>(), fresh = vi.fn(() => pending.promise), ended = vi.fn(), next = vi.fn();
    await startNative({ onPlaybackStall: fresh, onEnded: ended, onPlayNext: next }); progressNative();
    emitProperty("eof-reached", true); emitProperty("end-file", { error: true, code: -13 }); emitProperty("eof-reached", true);
    expect(fresh).toHaveBeenCalledExactlyOnceWith(90.25, expect.objectContaining({ paused: false }));
    expect(ended).not.toHaveBeenCalled(); expect(next).not.toHaveBeenCalled(); pending.resolve(true);
  });
  it("does not take the film for finished when the connection breaks during a jump", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn(), next = vi.fn(), progress = vi.fn();
    await startNative({ onPlaybackStall: fresh, onEnded: ended, onPlayNext: next, onProgress: progress });
    emitProperty("duration", 300); emitProperty("time-pos", 17); emitProperty("time-pos", 18);
    fireEvent.keyDown(window, { key: "9" });
    progress.mockClear();
    // What mpv reports for a film converted by a server that is gone.
    emitProperty("time-pos", 270); emitProperty("seeking", true);
    emitProperty("time-pos", 300); emitProperty("seeking", false);
    emitProperty("eof-reached", true); emitProperty("pause", true);
    expect(ended).not.toHaveBeenCalled(); expect(next).not.toHaveBeenCalled(); expect(progress).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Replay" })).toBeNull();
    expect(fresh).toHaveBeenCalledExactlyOnceWith(270, expect.objectContaining({ paused: false }));
  });
  it("still finishes after a jump whose exact place was never reported", async () => {
    vi.useFakeTimers();
    try {
      const fresh = vi.fn(async () => true), ended = vi.fn();
      await startNative({ onPlaybackStall: fresh, onEnded: ended });
      emitProperty("duration", 300); emitProperty("time-pos", 17); emitProperty("time-pos", 18);
      fireEvent.keyDown(window, { key: "5" });
      expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [150, "absolute"]);
      emitProperty("seeking", true); emitProperty("seeking", false);
      // At 3x the first report after the jump is already past it.
      for (let at = 150.6; at < 300; at += 3) {
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        emitProperty("time-pos", at);
      }
      emitProperty("time-pos", 300); emitProperty("eof-reached", true);
      expect(ended).toHaveBeenCalledTimes(1); expect(fresh).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("still finishes when the viewer jumps to the end", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ onPlaybackStall: fresh, onEnded: ended });
    emitProperty("duration", 300); emitProperty("time-pos", 17); emitProperty("time-pos", 18);
    const seek = screen.getByRole("slider", { name: "Seek" });
    vi.spyOn(seek, "getBoundingClientRect").mockReturnValue({ left: 0, width: 100 } as DOMRect);
    fireEvent(seek, new MouseEvent("pointerdown", { bubbles: true, clientX: 100 }));
    expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [300, "absolute"]);
    emitProperty("time-pos", 300); emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledTimes(1); expect(fresh).not.toHaveBeenCalled();
  });
  it("says that it is loading when a jump takes a while, also while paused", async () => {
    vi.useFakeTimers();
    try {
      await startNative(); progressNative();
      expect(screen.queryByLabelText("Buffering")).toBeNull();
      emitProperty("seeking", true);
      act(() => { vi.advanceTimersByTime(400); });
      expect(screen.queryByLabelText("Buffering")).toBeNull();
      act(() => { vi.advanceTimersByTime(200); });
      expect(screen.getByLabelText("Buffering")).toBeTruthy();
      emitProperty("pause", true);
      expect(screen.getByLabelText("Buffering")).toBeTruthy();
      emitProperty("seeking", false);
      expect(screen.queryByLabelText("Buffering")).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("[native-sync88] snapshots native state and logical audio before React commits", async () => {
    renderPlayerMock.getProperty.mockImplementation(async (name: string) => name === "track-list" ? [{ id: 2, type: "audio", lang: "jpn" }] : []);
    const fresh = vi.fn(async () => true);
    await startNative({ onPlaybackStall: fresh }); progressNative();
    emitProperty("track-list/count", 1);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    act(() => {
      const emit = renderPlayerMock.callback!;
      for (const [name, data] of [["pause", true], ["volume", 35], ["mute", true], ["speed", 1.25], ["aid", "2"]] as const) emit({ name, data });
      emit({ name: "end-file", data: { error: true, code: -13 } });
    });
    expect(fresh).toHaveBeenCalledExactlyOnceWith(90.25, { paused: true, volume: 0.35, muted: true, playbackRate: 1.25, audioPreference: { id: "2", language: "jpn" } });
  });
  it("[native-fallback88] passes current owned snapshot to compatibility fallback without a fresh resolver", async () => {
    const fallback = vi.fn(async () => true);
    await startNative({ timelineOffsetSeconds: 100, onPlaybackError: fallback }); progressNative();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    emitProperty("end-file", { error: true, code: -13 });
    expect(fallback).toHaveBeenCalledExactlyOnceWith(expect.any(Error), { position: 190.25, state: expect.objectContaining({ paused: true }) });
  });
  it("[native-seek88] accepts an explicitly requested seek to zero rather than resurrecting the old clock", async () => {
    const fresh = vi.fn(async () => true);
    await startNative({ onPlaybackStall: fresh }); progressNative();
    fireEvent.keyDown(screen.getByRole("slider", { name: "Seek" }), { key: "Home" });
    emitProperty("seeking", true); emitProperty("time-pos", 0); emitProperty("seeking", false);
    emitProperty("end-file", { error: true, code: -13 });
    expect(fresh).toHaveBeenCalledExactlyOnceWith(0, expect.objectContaining({ paused: false }));
  });
  it.each(["startup", "unknown", "complete"] as const)("[native-controls88] preserves %s terminal semantics", async (kind) => {
    const fresh = vi.fn(async () => true), fallback = vi.fn(async () => true), ended = vi.fn();
    await startNative({ onPlaybackStall: fresh, onPlaybackError: fallback, onEnded: ended });
    if (kind === "startup") {
      emitProperty("time-pos", 0); emitProperty("end-file", { error: true, code: -12 });
      expect(fallback).toHaveBeenCalledTimes(1); expect(ended).not.toHaveBeenCalled();
    } else {
      if (kind === "complete") emitProperty("duration", 91);
      emitProperty("time-pos", 89); emitProperty("time-pos", 90); emitProperty("eof-reached", true);
      expect(ended).toHaveBeenCalledTimes(1); expect(fallback).not.toHaveBeenCalled();
    }
    expect(fresh).not.toHaveBeenCalled();
  });
  it("[native-stale88] rejects old reader callbacks after replacement", async () => {
    const fresh = vi.fn(async () => true);
    const view = await startNative({ onPlaybackStall: fresh }); progressNative(); const old = renderPlayerMock.callback!;
    view.rerender(<EmbeddedPlayer {...view.props} url="https://example.test/new.mkv" />);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    act(() => { old({ name: "time-pos", data: 300 }); old({ name: "end-file", data: { error: true } }); });
    expect(fresh).not.toHaveBeenCalled();
  });
  it("[native-earned88] reports recovery health only after60s of actual eligible progress", async () => {
    vi.useFakeTimers();
    const healthy = vi.fn(() => true);
    await startNative({ onRecoveryPlaybackHealthy: healthy }); progressNative();
    for (let i = 1; i <= 59; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); emitProperty("time-pos", 90.25 + i);
    }
    expect(healthy).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); emitProperty("time-pos", 150.25);
    expect(healthy).toHaveBeenCalledTimes(1);
  });
  it.each(["paused", "seeking", "buffering", "jump"] as const)("[native-health-controls88] does not earn recovery from %s clocks", async (kind) => {
    vi.useFakeTimers(); const healthy = vi.fn(() => true);
    await startNative({ onRecoveryPlaybackHealthy: healthy }); progressNative();
    if (kind === "paused") emitProperty("pause", true);
    if (kind === "seeking") emitProperty("seeking", true);
    if (kind === "buffering") emitProperty("paused-for-cache", true);
    for (let i = 1; i <= 61; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); emitProperty("time-pos", 90.25 + i * (kind === "jump" ? 10 : 1));
    }
    expect(healthy).not.toHaveBeenCalled();
  });

  it("[native-replay-controls88] keeps observing clocks after genuine EOF and Replay", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn(), progress = vi.fn();
    await startNative({ onPlaybackStall: fresh, onEnded: ended, onProgress: progress });
    emitProperty("duration", 91); emitProperty("time-pos", 89); emitProperty("time-pos", 90);
    emitProperty("eof-reached", true); emitProperty("eof-reached", true); expect(ended).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    emitProperty("seeking", true); emitProperty("time-pos", 0); emitProperty("seeking", false);
    emitProperty("time-pos", 1); emitProperty("time-pos", 2);
    emitProperty("volume", 45); emitProperty("end-file", { error: true, code: -13 });
    expect(fresh).toHaveBeenCalledExactlyOnceWith(2, expect.objectContaining({ paused: false, volume: 0.45 }));
    expect(renderPlayerMock.command).toHaveBeenCalledWith("seek", [0, "absolute"]);
  });
  it.each([false, true])("[native-replay-pause] plays again although mpv paused before the jump (paused since: %s)", async (pausedSince) => {
    await startNative({});
    emitProperty("duration", 91); emitProperty("time-pos", 89); emitProperty("time-pos", 90);
    emitProperty("pause", true); emitProperty("eof-reached", true);
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    if (pausedSince) { emitProperty("pause", false); fireEvent.click(screen.getByRole("button", { name: "Pause" })); }
    renderPlayerMock.setProperty.mockClear();
    emitProperty("time-pos", 0); emitProperty("time-pos", 0.04);
    expect(renderPlayerMock.setProperty.mock.calls.filter(([name]) => name === "pause")).toEqual(pausedSince ? [] : [["pause", false]]);
  });
  it("[native-duration-controls88] accepts a corrected positive duration and ignores a terminal zero", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ onPlaybackStall: fresh, onEnded: ended }); progressNative();
    emitProperty("duration", 91); emitProperty("duration", 0); emitProperty("eof-reached", true);
    expect(fresh).not.toHaveBeenCalled(); expect(ended).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("[native-eof-intent88] preserves command-owned paused=%s across mpv keep-open auto-pause", async (paused) => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ onPlaybackStall: fresh, onEnded: ended }); progressNative();
    if (paused) fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    emitProperty("pause", true); emitProperty("eof-reached", true);
    expect(fresh).toHaveBeenCalledExactlyOnceWith(90.25, expect.objectContaining({ paused }));
    expect(ended).not.toHaveBeenCalled();
  });
  it("[native-select-audio88] claims a user audio selection before native echo or React commit", async () => {
    renderPlayerMock.getProperty.mockImplementation(async (name: string) => name === "track-list" ? [
      { id: 1, type: "audio", lang: "eng", title: "English" }, { id: 2, type: "audio", lang: "jpn", title: "Japanese" },
    ] : []);
    const fresh = vi.fn(async () => true);
    await startNative({ onPlaybackStall: fresh }); progressNative(); emitProperty("aid", "1");
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    await act(async () => { await Promise.resolve(); });
    renderPlayerMock.setProperty.mockImplementation(async (name: string, value: unknown) => {
      if (name === "aid" && value === "2") renderPlayerMock.callback!({ name: "end-file", data: { error: true, code: -13 } });
    });
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Japanese/ }));
    expect(fresh).toHaveBeenCalledExactlyOnceWith(90.25, expect.objectContaining({ audioPreference: { id: "2", language: "jpn" } }));
  });

  it("[native-unknown-error88] retains unknown EOF behavior but does not swallow a later authoritative ERROR", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ onPlaybackStall: fresh, onEnded: ended });
    emitProperty("time-pos", 89); emitProperty("time-pos", 90); emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledTimes(1); expect(fresh).not.toHaveBeenCalled();
    emitProperty("end-file", { error: true, code: -13 }); emitProperty("end-file", { error: true, code: -13 }); emitProperty("eof-reached", true);
    expect(fresh).toHaveBeenCalledExactlyOnceWith(90, expect.objectContaining({ paused: false }));
    // Existing unknown-duration completion cannot be retracted without an
    // authoritative normal end-file reason from the native event contract.
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it.each([0, 90])("[native-startup-eof-controls88] still falls back after unverified finite EOF at%s then ERROR", async (position) => {
    const fresh = vi.fn(async () => true), fallback = vi.fn(async () => true);
    await startNative({ onPlaybackStall: fresh, onPlaybackError: fallback });
    emitProperty("duration", 3600); emitProperty("time-pos", position); emitProperty("eof-reached", true);
    emitProperty("end-file", { error: true, code: -12 }); emitProperty("end-file", { error: true, code: -12 });
    expect(fallback).toHaveBeenCalledExactlyOnceWith(expect.any(Error)); expect(fresh).not.toHaveBeenCalled();
  });

  it.each([[0, false], [0, true], [100, false], [100, true]] as const)("[known-native89] recovers no-mpv-duration EOF with offset=%s paused=%s", async (offset, paused) => {
    const fresh = vi.fn(async () => true), ended = vi.fn(), next = vi.fn();
    await startNative({ knownAbsoluteDurationSeconds: 24 + offset, timelineOffsetSeconds: offset, onPlaybackStall: fresh, onEnded: ended, onPlayNext: next });
    emitProperty("time-pos", 12); emitProperty("time-pos", 13);
    if (paused) fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    emitProperty("eof-reached", true); emitProperty("pause", true); emitProperty("time-pos", 13.1); emitProperty("eof-reached", true);
    expect(fresh).toHaveBeenCalledExactlyOnceWith(13 + offset, expect.objectContaining({ paused }));
    expect(ended).not.toHaveBeenCalled(); expect(next).not.toHaveBeenCalled();
  });
  it.each([0, 100])("[known-native-end89] completes exactly once at the absolute true end, offset=%s", async (offset) => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ knownAbsoluteDurationSeconds: 24 + offset, timelineOffsetSeconds: offset, onPlaybackStall: fresh, onEnded: ended });
    emitProperty("time-pos", 23); emitProperty("time-pos", 24); emitProperty("eof-reached", true); emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledExactlyOnceWith(24 + offset, 24 + offset, expect.any(Object)); expect(fresh).not.toHaveBeenCalled();
  });
  it.each([undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])("[known-native-invalid89] preserves true-unknown behavior for metadata=%s", async (duration) => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ knownAbsoluteDurationSeconds: duration, onPlaybackStall: fresh, onEnded: ended });
    emitProperty("time-pos", 12); emitProperty("time-pos", 13); emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledExactlyOnceWith(13, 0, expect.any(Object)); expect(fresh).not.toHaveBeenCalled();
  });
  it("[known-native-fallback89] retains the positive mpv-duration fallback with an offset", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ knownAbsoluteDurationSeconds: null, timelineOffsetSeconds: 100, onPlaybackStall: fresh, onEnded: ended });
    emitProperty("duration", 24); emitProperty("time-pos", 12); emitProperty("time-pos", 13); emitProperty("eof-reached", true);
    expect(fresh).toHaveBeenCalledExactlyOnceWith(113, expect.objectContaining({ paused: false })); expect(ended).not.toHaveBeenCalled();
  });
  it.each([[13, 13, true], [1000, 24, false]] as const)("[known-native-priority89] prefers authoritative duration over mpv=%s at clock=%s early=%s", async (mpvDuration, position, early) => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startNative({ knownAbsoluteDurationSeconds: 24, onPlaybackStall: fresh, onEnded: ended });
    emitProperty("duration", mpvDuration); emitProperty("time-pos", position - 1); emitProperty("time-pos", position); emitProperty("eof-reached", true);
    if (early) { expect(fresh).toHaveBeenCalledTimes(1); expect(ended).not.toHaveBeenCalled(); }
    else { expect(ended).toHaveBeenCalledExactlyOnceWith(24, 24, expect.any(Object)); expect(fresh).not.toHaveBeenCalled(); }
  });
  it("[known-native-update89] accepts later committed metadata without reloading the decoder", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    const view = await startNative({ knownAbsoluteDurationSeconds: null, onPlaybackStall: fresh, onEnded: ended });
    emitProperty("time-pos", 12); emitProperty("time-pos", 13);
    const loads = renderPlayerMock.command.mock.calls.filter(([name]) => name === "loadfile").length;
    view.rerender(<EmbeddedPlayer {...view.props} knownAbsoluteDurationSeconds={24} />);
    emitProperty("eof-reached", true);
    expect(renderPlayerMock.command.mock.calls.filter(([name]) => name === "loadfile")).toHaveLength(loads);
    expect(fresh).toHaveBeenCalledExactlyOnceWith(13, expect.objectContaining({ paused: false })); expect(ended).not.toHaveBeenCalled();
  });
  it("[known-native-owner89] does not inherit metadata or old EOF callbacks after reader replacement", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    const view = await startNative({ knownAbsoluteDurationSeconds: 24, onPlaybackStall: fresh, onEnded: ended });
    emitProperty("time-pos", 12); emitProperty("time-pos", 13); const old = renderPlayerMock.callback!;
    view.rerender(<EmbeddedPlayer {...view.props} url="https://example.test/other.mkv" knownAbsoluteDurationSeconds={null} />);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    act(() => { old({ name: "eof-reached", data: true }); });
    expect(ended).not.toHaveBeenCalled(); expect(fresh).not.toHaveBeenCalled();
    emitProperty("time-pos", 12); emitProperty("time-pos", 13); emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledExactlyOnceWith(13, 0, expect.any(Object)); expect(fresh).not.toHaveBeenCalled();
  });

  it("[known-native-clear89] clears invalid replacement metadata on the same reader", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    const view = await startNative({ knownAbsoluteDurationSeconds: 24, onPlaybackStall: fresh, onEnded: ended });
    emitProperty("time-pos", 12); emitProperty("time-pos", 13);
    view.rerender(<EmbeddedPlayer {...view.props} knownAbsoluteDurationSeconds={Number.NaN} />);
    emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledExactlyOnceWith(13, 0, expect.any(Object)); expect(fresh).not.toHaveBeenCalled();
  });
  it("[known-native-commit89] keeps committed metadata when an attempted replacement render suspends", async () => {
    const pending = new Promise<void>(() => {});
    function Suspend({ active }: { active: boolean }) { if (active) throw pending; return null; }
    const fresh = vi.fn(async () => true), ended = vi.fn();
    const props = { url: "https://example.test/committed.mkv", title: "Committed native", onClose: () => {}, onPlaybackStall: fresh, onEnded: ended };
    const view = render(<Suspense fallback={<span>Preparing replacement</span>}><EmbeddedPlayer {...props} knownAbsoluteDurationSeconds={24} /><Suspend active={false} /></Suspense>);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    emitProperty("time-pos", 23); emitProperty("time-pos", 24);
    view.rerender(<Suspense fallback={<span>Preparing replacement</span>}><EmbeddedPlayer {...props} knownAbsoluteDurationSeconds={1000} /><Suspend active /></Suspense>);
    expect(screen.getByText("Preparing replacement")).toBeInTheDocument();
    emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledExactlyOnceWith(24, 24, expect.any(Object)); expect(fresh).not.toHaveBeenCalled();
  });

});


describe("native effective duration UI89", () => {
  async function startUI(extra: Partial<React.ComponentProps<typeof EmbeddedPlayer>> = {}) {
    const props = { url: "https://example.test/native-ui.mkv", title: "Native duration UI", onClose: () => {}, ...extra };
    const view = render(<EmbeddedPlayer {...props} />);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    return { ...view, props };
  }
  function midpoint() {
    const slider = screen.getByRole("slider", { name: "Seek" });
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 200, height: 10, right: 200, bottom: 10, x: 0, y: 0, toJSON: () => ({}) });
    const event = new MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 5 });
    Object.defineProperty(event, "pointerId", { value: 1 }); fireEvent(slider, event); fireEvent.pointerUp(slider);
  }
  it("[duration-ui-extent89] renders absolute124 and seeks local12 from midpoint and digit5 without mpv duration", async () => {
    await startUI({ knownAbsoluteDurationSeconds: 124, timelineOffsetSeconds: 100 });
    const slider = screen.getByRole("slider", { name: "Seek" }); expect(slider).toHaveAttribute("aria-valuemin", "100"); expect(slider).toHaveAttribute("aria-valuemax", "124");
    fireEvent.click(screen.getByRole("button", { name: "Show total duration" })); expect(screen.getByRole("button", { name: "Show remaining time" })).toHaveTextContent("2:04");
    renderPlayerMock.command.mockClear(); midpoint(); fireEvent.keyDown(window, { key: "5" });
    expect(renderPlayerMock.command.mock.calls).toEqual([["seek", [12, "absolute"]], ["seek", [12, "absolute"]]]);
  });
  it("[duration-ui-clamp89] clamps relative seeks to authoritative local24 rather than truncated native13", async () => {
    await startUI({ knownAbsoluteDurationSeconds: 124, timelineOffsetSeconds: 100 }); emitProperty("duration", 13); emitProperty("time-pos", 12);
    renderPlayerMock.command.mockClear(); fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(renderPlayerMock.command).toHaveBeenCalledExactlyOnceWith("seek", [24, "absolute"]);
  });
  it("[duration-ui-paused89] updates paused controls on metadata arrival without a new clock, reload or subscription", async () => {
    const view = await startUI({ timelineOffsetSeconds: 100, sourceSwitchState: { paused: true, volume: 1, muted: false, playbackRate: 1 } });
    const calls = renderPlayerMock.command.mock.calls.length, observes = renderPlayerMock.observeProperties.mock.calls.length, properties = renderPlayerMock.setProperty.mock.calls.length, initializations = renderPlayerMock.init.mock.calls.length;
    view.rerender(<EmbeddedPlayer {...view.props} knownAbsoluteDurationSeconds={124} />);
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute("aria-valuemax", "124");
    fireEvent.click(screen.getByRole("button", { name: "Show total duration" })); expect(screen.getByRole("button", { name: "Show remaining time" })).toHaveTextContent("2:04");
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    expect(renderPlayerMock.init.mock.calls).toHaveLength(initializations);
    expect(renderPlayerMock.command.mock.calls).toHaveLength(calls); expect(renderPlayerMock.observeProperties.mock.calls).toHaveLength(observes); expect(renderPlayerMock.setProperty.mock.calls).toHaveLength(properties);
  });
  it("[duration-ui-owner89] does not reuse old metadata or raw duration after a URL change", async () => {
    const view = await startUI({ knownAbsoluteDurationSeconds: 124, timelineOffsetSeconds: 100 }); emitProperty("duration", 24);
    view.rerender(<EmbeddedPlayer {...view.props} url="https://example.test/fresh-ui.mkv" knownAbsoluteDurationSeconds={null} timelineOffsetSeconds={0} />);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute("aria-valuemax", "0");
    renderPlayerMock.command.mockClear(); fireEvent.keyDown(window, { key: "5" }); expect(renderPlayerMock.command).not.toHaveBeenCalled();
    emitProperty("duration", 40); expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute("aria-valuemax", "40");
  });
  it("[duration-ui-commit89] does not leak future metadata or offset from a suspended render into an actual seek", async () => {
    const pending = new Promise<void>(() => {}); function Suspend({ active }: { active: boolean }) { if (active) throw pending; return null; }
    const props = { url: "https://example.test/committed-ui.mkv", title: "Committed UI", onClose: () => {} };
    const view = render(<Suspense fallback={<span>Uncommitted UI</span>}><EmbeddedPlayer {...props} knownAbsoluteDurationSeconds={124} timelineOffsetSeconds={100} /><Suspend active={false} /></Suspense>);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    view.rerender(<Suspense fallback={<span>Uncommitted UI</span>}><EmbeddedPlayer {...props} knownAbsoluteDurationSeconds={1020} timelineOffsetSeconds={1000} /><Suspend active /></Suspense>);
    expect(screen.getByText("Uncommitted UI")).toBeInTheDocument();
    renderPlayerMock.command.mockClear(); fireEvent.keyDown(window, { key: "5" });
    expect(renderPlayerMock.command).toHaveBeenCalledExactlyOnceWith("seek", [12, "absolute"]);
  });
  it("[duration-ui-invalid89] falls back to raw24 when absolute90 cannot describe an offset100 source", async () => {
    const fresh = vi.fn(async () => true), ended = vi.fn();
    await startUI({ knownAbsoluteDurationSeconds: 90, timelineOffsetSeconds: 100, onPlaybackStall: fresh, onEnded: ended }); emitProperty("duration", 24);
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute("aria-valuemax", "124");
    emitProperty("time-pos", 12); emitProperty("time-pos", 13); emitProperty("eof-reached", true);
    expect(fresh).toHaveBeenCalledExactlyOnceWith(113, expect.objectContaining({ paused: false })); expect(ended).not.toHaveBeenCalled();
  });
  it("[duration-ui-unknown89] keeps a true unknown extent without inventing digit seeks or finite completion data", async () => {
    const ended = vi.fn(), fresh = vi.fn(async () => true); await startUI({ onEnded: ended, onPlaybackStall: fresh });
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute("aria-valuemax", "0");
    renderPlayerMock.command.mockClear(); fireEvent.keyDown(window, { key: "5" }); expect(renderPlayerMock.command).not.toHaveBeenCalled();
    emitProperty("time-pos", 12); emitProperty("time-pos", 13); emitProperty("eof-reached", true);
    expect(ended).toHaveBeenCalledExactlyOnceWith(13, 0, expect.any(Object)); expect(fresh).not.toHaveBeenCalled();
  });
  it("[duration-ui-predict89] does not predict true end from truncated native13 when authoritative24 exists", async () => {
    const next = vi.fn(), fresh = vi.fn(async () => true), ended = vi.fn();
    await startUI({ knownAbsoluteDurationSeconds: 24, onPlayNext: next, nextLabel: "Next", onPlaybackStall: fresh, onEnded: ended });
    emitProperty("duration", 13); emitProperty("time-pos", 12); emitProperty("time-pos", 13);
    expect(screen.queryByRole("dialog", { name: "Next episode: Next" })).toBeNull(); expect(next).not.toHaveBeenCalled();
    emitProperty("eof-reached", true); expect(fresh).toHaveBeenCalledTimes(1); expect(ended).not.toHaveBeenCalled(); expect(next).not.toHaveBeenCalled();
  });
  it("[duration-ui-progress89] reports real progress and final close progress with known extent but no mpv duration", async () => {
    vi.useFakeTimers(); const progress = vi.fn(), close = vi.fn(); await startUI({ knownAbsoluteDurationSeconds: 124, timelineOffsetSeconds: 100, onProgress: progress, onClose: close });
    vi.setSystemTime(10000); emitProperty("time-pos", 12);
    expect(progress).toHaveBeenCalledExactlyOnceWith(112, 124, expect.any(Object));
    fireEvent.click(screen.getByRole("button", { name: "Close player" }));
    expect(progress).toHaveBeenCalledTimes(2); expect(progress).toHaveBeenLastCalledWith(112, 124, expect.any(Object)); expect(close).toHaveBeenCalledTimes(1);
  });
  it("[duration-ui-hide89] lets ordinary playing chrome hide with known extent and keeps paused chrome visible", async () => {
    vi.useFakeTimers(); await startUI({ knownAbsoluteDurationSeconds: 124, timelineOffsetSeconds: 100 }); emitProperty("time-pos", 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(3201); }); expect(document.querySelector(".embed-player")).not.toHaveClass("show-controls");
    emitProperty("pause", true); expect(document.querySelector(".embed-player")).toHaveClass("show-controls");
  });
});

describe("EmbeddedPlayer cumulative native clock proof", () => {
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  afterEach(() => { if (visibility) Object.defineProperty(document, "visibilityState", visibility); else delete (document as unknown as { visibilityState?: string }).visibilityState; });
  async function start(props: Partial<React.ComponentProps<typeof EmbeddedPlayer>> = {}) {
    vi.useFakeTimers();
    const fresh = vi.fn(async () => true), fallback = vi.fn(async () => true), ended = vi.fn(), next = vi.fn(), healthy = vi.fn(() => true);
    const all = { url: "https://example.test/clock.mkv", title: "Clock", onClose: () => {}, onPlaybackStall: fresh, onPlaybackError: fallback, onEnded: ended, onPlayNext: next, onRecoveryPlaybackHealthy: healthy, ...props };
    const view = render(<EmbeddedPlayer {...all} />);
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    return { ...view, props: all, fresh, fallback, ended, next, healthy };
  }
  function frames(fps: number, seconds: number) {
    act(() => { for (let i = 0; i <= fps * seconds; i += 1) renderPlayerMock.callback!({ name: "time-pos", data: i / fps }); });
  }
  it("[native-clock89] proves24fps cumulative progress and recovers known partial EOF once", async () => {
    const v = await start({ knownAbsoluteDurationSeconds: 24 }); emitProperty("duration", 13); frames(24, 13);
    emitProperty("pause", true); emitProperty("eof-reached", true); emitProperty("end-file", { error: true });
    expect(v.fresh).toHaveBeenCalledExactlyOnceWith(13, expect.objectContaining({ paused: false }));
    expect(v.ended).not.toHaveBeenCalled(); expect(v.next).not.toHaveBeenCalled(); expect(v.fallback).not.toHaveBeenCalled();
  });
  it("[native-clock89] proves30fps cumulative progress before a post-start ERROR", async () => {
    const v = await start({ knownAbsoluteDurationSeconds: 24 }); frames(30, 13); emitProperty("end-file", { error: true });
    expect(v.fresh).toHaveBeenCalledExactlyOnceWith(13, expect.objectContaining({ paused: false })); expect(v.fallback).not.toHaveBeenCalled();
  });
  it("[native-clock89] keeps the watchdog alive with subthreshold forward samples then detects a real stop", async () => {
    const v = await start(); emitProperty("time-pos", 0);
    for (let i = 1; i <= 35; i += 1) { await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); emitProperty("time-pos", i / 30); }
    expect(v.fresh).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(POST_START_STALL_TIMEOUT_MS); });
    expect(v.fresh).toHaveBeenCalledTimes(1);
  });
  it("[native-clock89] never completes a known partial EOF without decoder proof", async () => {
    const v = await start({ knownAbsoluteDurationSeconds: 24 }); emitProperty("time-pos", 13); emitProperty("eof-reached", true);
    expect(v.fresh).not.toHaveBeenCalled(); expect(v.fallback).toHaveBeenCalledTimes(1); expect(v.ended).not.toHaveBeenCalled(); expect(v.next).not.toHaveBeenCalled();
  });
  it("[native-clock89] excludes pause cache seeking and cast jumps and seeds on reentry", async () => {
    for (const kind of ["pause", "paused-for-cache", "seeking", "cast"]) {
      const castState: castModule.CastState = { phase: "idle", devices: [], device: null, status: null, volume: 50, error: null, media: null, handback: null };
      const castSpy = kind === "cast" ? vi.spyOn(castModule, "useCastState").mockReturnValue(castState) : null;
      try {
        const v = await start({ knownAbsoluteDurationSeconds: 60 }); emitProperty("time-pos", 0);
        if (kind === "cast") { castState.phase = "casting"; v.rerender(<EmbeddedPlayer {...v.props} />); } else emitProperty(kind, true);
        emitProperty("time-pos", 6);
        if (kind === "cast") { castState.phase = "idle"; v.rerender(<EmbeddedPlayer {...v.props} />); } else emitProperty(kind, false);
        emitProperty("time-pos", 13); emitProperty("eof-reached", true);
        expect(v.fresh, kind).not.toHaveBeenCalled(); expect(v.fallback, kind).toHaveBeenCalledTimes(1); expect(v.ended, kind).not.toHaveBeenCalled(); v.unmount();
        await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
      } finally { castSpy?.mockRestore(); }
    }
  });
  it("[native-clock89] does not let the first eligible post-pause jump renew the watchdog", async () => {
    const v = await start(); emitProperty("time-pos", 0); emitProperty("pause", true); emitProperty("time-pos", 5); emitProperty("pause", false);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); }); emitProperty("time-pos", 10);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(v.fresh).toHaveBeenCalledTimes(1);
  });
  it("[native-clock89] proves hidden decoder progress but never earns a foreground recovery rearm", async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    const v = await start({ knownAbsoluteDurationSeconds: 100 });
    for (let second = 0; second <= 61; second += 1) {
      if (second > 0) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      act(() => { for (let frame = 0; frame < 30; frame += 1) renderPlayerMock.callback!({ name: "time-pos", data: second + frame / 30 }); });
    }
    expect(v.fresh).not.toHaveBeenCalled(); expect(v.healthy).not.toHaveBeenCalled(); emitProperty("eof-reached", true);
    expect(v.fresh).toHaveBeenCalledTimes(1); expect(v.ended).not.toHaveBeenCalled(); expect(v.healthy).not.toHaveBeenCalled();
  });
  it("[native-clock89] preserves genuine finite and true unknown completion", async () => {
    for (const known of [24, null]) {
      const v = await start({ knownAbsoluteDurationSeconds: known }); emitProperty("time-pos", known == null ? 12 : 23); emitProperty("time-pos", known == null ? 13 : 24); emitProperty("eof-reached", true); emitProperty("eof-reached", true);
      expect(v.ended).toHaveBeenCalledTimes(1); expect(v.fresh).not.toHaveBeenCalled(); expect(v.fallback).not.toHaveBeenCalled(); v.unmount();
      await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    }
  });
});
