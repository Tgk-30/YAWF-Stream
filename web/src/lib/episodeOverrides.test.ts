// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
  EPISODE_OVERRIDES_KEY,
  loadEpisodeOverrides,
  rememberEpisodeSelection,
  withEpisodeOverride,
} from "./episodeOverrides";

describe("episode overrides", () => {
  beforeEach(() => globalThis.localStorage?.clear());

  it("remembers a pick so the title reopens on it", () => {
    rememberEpisodeSelection("tmdb-1", { season: 2, episode: 3 });
    expect(loadEpisodeOverrides()).toEqual({ "tmdb-1": { season: 2, episode: 3 } });
  });

  it("keeps earlier picks and replaces the same title's pick", () => {
    rememberEpisodeSelection("tmdb-1", { season: 1, episode: 1 });
    rememberEpisodeSelection("tmdb-2", { season: 4, episode: 2 });
    rememberEpisodeSelection("tmdb-1", { season: 3, episode: 5 });
    expect(loadEpisodeOverrides()).toEqual({
      "tmdb-1": { season: 3, episode: 5 },
      "tmdb-2": { season: 4, episode: 2 },
    });
  });

  it("keeps only the newest 80 titles", () => {
    let map = {};
    for (let i = 0; i < 85; i++) map = withEpisodeOverride(map, `tmdb-${i}`, { season: 1, episode: 1 });
    const stored = loadEpisodeOverrides();
    expect(Object.keys(stored)).toHaveLength(80);
    expect(stored["tmdb-4"]).toBeUndefined();
    expect(stored["tmdb-84"]).toEqual({ season: 1, episode: 1 });
  });

  it("drops malformed entries and unreadable storage", () => {
    globalThis.localStorage.setItem(
      EPISODE_OVERRIDES_KEY,
      JSON.stringify({ ok: { season: 1, episode: 2 }, zero: { season: 0, episode: 1 }, text: "x" }),
    );
    expect(loadEpisodeOverrides()).toEqual({ ok: { season: 1, episode: 2 } });
    globalThis.localStorage.setItem(EPISODE_OVERRIDES_KEY, "{not json");
    expect(loadEpisodeOverrides()).toEqual({});
  });
});
