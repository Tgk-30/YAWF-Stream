// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mpv = vi.hoisted(() => ({
  init: vi.fn(), destroy: vi.fn(), command: vi.fn(), setProperty: vi.fn(), getProperty: vi.fn(),
  observeProperties: vi.fn(), addSubtitleTrack: vi.fn(), setVideoMarginRatio: async () => {},
}));
const search = vi.hoisted(() => ({
  value: { tracks: [] as unknown[], activeTrackId: null as string | null, setActiveTrack: (_id: string | null) => {} },
}));

vi.mock("../lib/renderPlayer", () => mpv);
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isFullscreen: async () => false, setFullscreen: async () => {}, onResized: async () => () => {} }),
}));
vi.mock("../store/AppStore", () => ({
  useAppData: () => ({ settings: {}, updateSettings: async () => {} }),
  useAppStore: () => ({ settings: {}, updateSettings: async () => {} }),
}));
vi.mock("./player/useSubtitleTracks", async (original) => {
  const { useState } = await import("react");
  return {
    ...(await original<object>()),
    useSubtitleTracks: () => {
      const [activeTrackId, setActiveTrack] = useState<string | null>("os-1");
      search.value = { ...search.value, activeTrackId, setActiveTrack };
      return {
        ...search.value, results: [], searching: false, searchError: null, canSearch: false, loadingFileId: null,
        canTranslate: false, translatingTrackId: null, translateProgress: null, translateError: null,
        search: async () => {}, loadResult: async () => {}, setDelay: () => {}, translateTrack: async () => {},
      };
    },
  };
});

import { EmbeddedPlayer } from "./EmbeddedPlayer";

beforeEach(() => {
  mpv.init.mockResolvedValue(undefined);
  mpv.destroy.mockResolvedValue(undefined);
  mpv.command.mockResolvedValue(undefined);
  mpv.setProperty.mockResolvedValue(undefined);
  mpv.observeProperties.mockResolvedValue(() => {});
  mpv.getProperty.mockResolvedValue([]);
  search.value.tracks = [{ id: "os-1", label: "English", language: "en", cues: [], delayMs: 0, vttUrl: "blob:1", translated: false }];
});

it("stays off when a downloaded subtitle arrives after Off was chosen", async () => {
  let added!: (id: number) => void;
  mpv.addSubtitleTrack.mockReturnValue(new Promise<number>((resolve) => { added = resolve; }));
  render(<EmbeddedPlayer url="https://example.test/movie.mkv" title="Movie" onClose={() => {}} />);
  await waitFor(() => expect(mpv.addSubtitleTrack).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Off" }));
  mpv.setProperty.mockClear();
  // mpv shows a subtitle by itself the moment it is added.
  await act(async () => { added(7); });
  await waitFor(() => expect(mpv.setProperty).toHaveBeenCalledWith("sid", "no"));
  expect(mpv.setProperty).not.toHaveBeenCalledWith("sid", "7");
});
