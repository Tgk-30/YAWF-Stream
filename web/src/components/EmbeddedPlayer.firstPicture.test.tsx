// @vitest-environment jsdom
import { act, render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const mpv = vi.hoisted(() => ({
  report: null as ((event: { name: string; data: unknown }) => void) | null,
}));

vi.mock("../lib/renderPlayer", () => ({
  init: async () => {}, destroy: async () => {}, command: async () => {}, setProperty: async () => {},
  getProperty: async () => [], addSubtitleTrack: async () => 1, setVideoMarginRatio: async () => {},
  observeProperties: async (_names: unknown, report: typeof mpv.report) => { mpv.report = report; return () => {}; },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isFullscreen: async () => false, setFullscreen: async () => {}, onResized: async () => () => {} }),
}));
vi.mock("../store/AppStore", () => ({
  useAppData: () => ({ settings: {}, updateSettings: async () => {} }),
  useAppStore: () => ({ settings: {}, updateSettings: async () => {} }),
}));

import { EmbeddedPlayer } from "./EmbeddedPlayer";

const waiting = () => document.querySelector(".embed-player")!.classList.contains("is-waiting");
const send = async (name: string, data: unknown) => {
  if (!mpv.report) await waitFor(() => expect(mpv.report).not.toBeNull());
  await act(async () => { mpv.report!({ name, data }); });
};

it("covers the desktop until each file is really playing", async () => {
  const view = render(<EmbeddedPlayer url="https://example.test/1.mkv" title="One" onClose={() => {}} />);
  expect(waiting()).toBe(true);
  // On Windows both come up to a second before the video window.
  await send("time-pos", 40);
  await send("dwidth", 854);
  await send("time-pos", 40);
  expect(waiting()).toBe(true);
  await send("time-pos", 40.2);
  expect(waiting()).toBe(false);

  mpv.report = null;
  view.rerender(<EmbeddedPlayer url="https://example.test/2.mkv" title="Two" onClose={() => {}} />);
  expect(waiting()).toBe(true);
  await send("time-pos", 0);
  // The jump to the saved place is not playback.
  await send("time-pos", 60);
  expect(waiting()).toBe(true);
  await send("time-pos", 60.2);
  expect(waiting()).toBe(false);
});

it("shows a film that opens paused", async () => {
  mpv.report = null;
  render(<EmbeddedPlayer url="https://example.test/3.mkv" title="Three" onClose={() => {}} />);
  await waitFor(() => expect(mpv.report).not.toBeNull());
  vi.useFakeTimers();
  await send("time-pos", 40);
  await send("dwidth", 854);
  expect(waiting()).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(waiting()).toBe(false);
  vi.useRealTimers();
});
