import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HlsConfig, LoaderCallbacks, LoaderConfiguration, PlaylistLoaderContext } from "hls.js";
import { growingPlaylistLoader } from "./growingPlaylist";

const list = (pieces: number, end = false) => [
  "#EXTM3U", "#EXT-X-TARGETDURATION:6", "#EXT-X-PLAYLIST-TYPE:EVENT",
  ...Array.from({ length: pieces }, (_, index) => `#EXTINF:6.000000,\nseg_${index}.ts`),
  ...(end ? ["#EXT-X-ENDLIST"] : []),
].join("\n");

let answers: string[] = [];
let requests = 0;

class PlainLoader {
  stats = { loading: { start: 10_000, first: 10_010, end: 10_020 } };
  context = null;
  abort = vi.fn();
  destroy = vi.fn();
  load(context: PlaylistLoaderContext, _config: LoaderConfiguration, callbacks: LoaderCallbacks<PlaylistLoaderContext>) {
    requests += 1;
    callbacks.onSuccess({ url: context.url, data: answers.shift() ?? "" }, this.stats as never, context, null);
  }
}

function setUp(playhead = () => 0) {
  const PacedLoader = growingPlaylistLoader(PlainLoader, playhead);
  const onSuccess = vi.fn();
  const load = (type = "level") => {
    const loader = new PacedLoader({} as HlsConfig);
    loader.load({ url: "/480p.m3u8", type } as PlaylistLoaderContext, {} as LoaderConfiguration, { onSuccess } as never);
    return loader;
  };
  return { load, onSuccess, startOf: (call: number) => onSuccess.mock.calls[call][1].loading.start };
}

describe("the list of prepared pieces", () => {
  beforeEach(() => { vi.useFakeTimers(); answers = []; requests = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it("is asked for again after one second when the film starts on a single piece", () => {
    const { load, startOf } = setUp();
    answers = [list(1)];
    load();
    // hls.js waits six seconds from this moment, so the next request leaves after one.
    expect(startOf(0)).toBe(5_000);
  });

  it("holds an answer without news until the next piece exists", () => {
    const { load, onSuccess } = setUp(() => 1);
    answers = [list(1), list(1), list(1), list(2)];
    load();
    load();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(onSuccess.mock.calls[1][0].data).toBe(list(2));
  });

  it("gives up holding after eight more tries, so an error can still surface", () => {
    const { load, onSuccess } = setUp();
    answers = Array.from({ length: 20 }, () => list(1));
    load();
    load();
    vi.advanceTimersByTime(60_000);
    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(requests).toBe(1 + 9);
  });

  it("keeps the normal timing with enough film ahead, at the end, and for other lists", () => {
    const ahead = setUp(() => 5);
    answers = [list(4), list(4)];
    ahead.load();
    ahead.load();
    expect(ahead.startOf(0)).toBe(10_000);
    expect(ahead.onSuccess).toHaveBeenCalledTimes(2);

    const complete = setUp(() => 5);
    answers = [list(1, true)];
    complete.load();
    expect(complete.startOf(0)).toBe(10_000);

    const subtitles = setUp();
    answers = [list(1)];
    subtitles.load("subtitleTrack");
    expect(subtitles.startOf(0)).toBe(10_000);
  });

  it("stops asking when the player closes", () => {
    const { load, onSuccess } = setUp();
    answers = [list(1), list(1), list(2)];
    load();
    load().destroy();
    vi.advanceTimersByTime(10_000);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(requests).toBe(2);
  });
});
