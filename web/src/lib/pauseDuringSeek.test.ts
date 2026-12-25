// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepPauseDuringSeek } from "./pauseDuringSeek";

let video: HTMLVideoElement;
let state: { paused: boolean; seeking: boolean };
let pause: ReturnType<typeof vi.spyOn>;
let play: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  state = { paused: false, seeking: false };
  video = document.createElement("video");
  Object.defineProperty(video, "paused", { get: () => state.paused });
  Object.defineProperty(video, "seeking", { get: () => state.seeking });
  pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { state.paused = true; });
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => { state.paused = false; });
});
afterEach(() => vi.restoreAllMocks());

/** What the engine does: the film runs again and only the event says so. */
const engineRestarts = () => { state.paused = false; video.dispatchEvent(new Event("play")); };
const seekEnds = () => { state.seeking = false; video.dispatchEvent(new Event("seeked")); };

it("stays paused when the engine restarts the film during a jump", () => {
  keepPauseDuringSeek(video);
  const heard: string[] = [];
  for (const name of ["play", "playing", "seeked"]) video.addEventListener(name, () => heard.push(name));
  state.seeking = true;
  video.pause();
  engineRestarts();
  video.dispatchEvent(new Event("playing"));
  expect(state.paused).toBe(true);
  seekEnds();
  expect(heard).toEqual(["seeked"]);
  expect(state.paused).toBe(true);
  expect(pause).toHaveBeenCalledTimes(2);
});

it("notices at the end of the jump when no play event came", () => {
  keepPauseDuringSeek(video);
  state.seeking = true;
  video.pause();
  state.paused = false;
  seekEnds();
  expect(state.paused).toBe(true);
});

it("plays when somebody presses Play before the jump is over", async () => {
  keepPauseDuringSeek(video);
  state.seeking = true;
  video.pause();
  await video.play();
  video.dispatchEvent(new Event("play"));
  seekEnds();
  expect(state.paused).toBe(false);
  expect(play).toHaveBeenCalledTimes(1);
});

it("leaves an ordinary pause and a later play alone", () => {
  keepPauseDuringSeek(video);
  video.pause();
  engineRestarts();
  expect(state.paused).toBe(false);

  state.seeking = true;
  video.pause();
  seekEnds();
  engineRestarts();
  expect(state.paused).toBe(false);
});

it("gives up instead of fighting a player that keeps starting", () => {
  keepPauseDuringSeek(video);
  state.seeking = true;
  video.pause();
  for (let time = 0; time < 20; time += 1) engineRestarts();
  expect(pause).toHaveBeenCalledTimes(6);
});

it("lets go of the video", () => {
  const release = keepPauseDuringSeek(video);
  state.seeking = true;
  video.pause();
  release();
  engineRestarts();
  expect(state.paused).toBe(false);
  expect(Object.hasOwn(video, "pause") || Object.hasOwn(video, "play")).toBe(false);
});
