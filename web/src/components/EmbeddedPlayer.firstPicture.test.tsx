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
const picture = async () => {
  await waitFor(() => expect(mpv.report).not.toBeNull());
  await act(async () => { mpv.report!({ name: "time-pos", data: 0.1 }); });
};

it("covers the desktop until each file has a picture", async () => {
  const view = render(<EmbeddedPlayer url="https://example.test/1.mkv" title="One" onClose={() => {}} />);
  expect(waiting()).toBe(true);
  await picture();
  expect(waiting()).toBe(false);

  mpv.report = null;
  view.rerender(<EmbeddedPlayer url="https://example.test/2.mkv" title="Two" onClose={() => {}} />);
  expect(waiting()).toBe(true);
  await picture();
  expect(waiting()).toBe(false);
});
