// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchEmptyStart } from "./emptyStart";

function film(ranges: [number, number][], at: number, source = "blob:film") {
  const video = document.createElement("video");
  const state = { ranges, at, seeking: true, writes: [] as number[] };
  Object.defineProperties(video, {
    currentSrc: { value: source },
    seeking: { get: () => state.seeking },
    currentTime: { get: () => state.at, set: (to: number) => { state.writes.push(to); state.at = to; } },
    buffered: { get: () => ({
      length: state.ranges.length,
      start: (index: number) => state.ranges[index]![0],
      end: (index: number) => state.ranges[index]![1],
    }) },
  });
  return { video, state };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("goes on to the first picture when a jump waits just before it", () => {
  const { video, state } = film([[0.133, 36]], 0);
  const stop = watchEmptyStart(video);
  video.dispatchEvent(new Event("seeking"));
  expect(state.writes).toEqual([]);
  vi.advanceTimersByTime(300);
  expect(state.writes).toEqual([0.134]);
  stop();
});

it("keeps looking until the film's first piece has arrived", () => {
  const { video, state } = film([], 0.015);
  const stop = watchEmptyStart(video);
  video.dispatchEvent(new Event("seeking"));
  vi.advanceTimersByTime(2_000);
  expect(state.writes).toEqual([]);
  state.ranges = [[0.1, 6]];
  vi.advanceTimersByTime(300);
  expect(state.writes).toEqual([0.101]);
  // The engine reports the new jump; one that then stands on film stays alone.
  video.dispatchEvent(new Event("seeking"));
  vi.advanceTimersByTime(2_000);
  expect(state.writes).toHaveLength(1);
  stop();
});

it.each([
  ["film that is there but slow to show", [[0, 5.9], [6, 12]], 5.8, "blob:film"],
  ["a real gap", [[6, 12]], 5, "blob:film"],
  ["a film the browser loads by itself", [[0.1, 6]], 0, "https://films.example/film.mp4"],
] as const)("leaves %s alone", (_name, ranges, at, source) => {
  const { video, state } = film(ranges.map(([from, to]) => [from, to]), at, source);
  const stop = watchEmptyStart(video);
  video.dispatchEvent(new Event("seeking"));
  vi.advanceTimersByTime(3_000);
  expect(state.writes).toEqual([]);
  stop();
});

it("does nothing once the jump is done, the film was changed or the player closed", () => {
  for (const end of ["seeked", "emptied", "stop"] as const) {
    const { video, state } = film([[0.1, 6]], 0);
    const stop = watchEmptyStart(video);
    video.dispatchEvent(new Event("seeking"));
    if (end === "stop") stop(); else video.dispatchEvent(new Event(end));
    vi.advanceTimersByTime(3_000);
    expect(state.writes).toEqual([]);
    stop();
  }
});
