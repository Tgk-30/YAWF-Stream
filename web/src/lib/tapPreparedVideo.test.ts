// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareVideosOnTap, takePreparedVideo } from "./tapPreparedVideo";

const listen = vi.spyOn(document, "addEventListener");

// Only a real tap makes a trusted event, so the listener gets a modelled one.
function tap(): void {
  const [type, listener, capture] = listen.mock.calls.at(-1)!;
  expect([type, capture]).toEqual(["click", true]);
  (listener as (event: Pick<Event, "isTrusted">) => void)({ isTrusted: true });
}

function takeAll(): HTMLVideoElement[] {
  const videos: HTMLVideoElement[] = [];
  for (let video = takePreparedVideo(); video != null; video = takePreparedVideo()) videos.push(video);
  return videos;
}

describe("videos prepared during a tap", () => {
  const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

  beforeEach(() => {
    prepareVideosOnTap();
    load.mockClear();
  });
  afterEach(() => void takeAll());

  it("loads each element inside the tap and hands it out once", () => {
    expect(takePreparedVideo()).toBeNull();
    tap();
    const videos = takeAll();
    expect(videos).toHaveLength(6);
    expect(new Set(videos).size).toBe(6);
    expect(load.mock.contexts).toEqual(videos);
    expect(videos.every((video) => video.playsInline && !video.hasAttribute("src"))).toBe(true);
  });

  it("only replaces the elements that were used", () => {
    tap();
    takePreparedVideo();
    load.mockClear();
    tap();
    expect(load).toHaveBeenCalledTimes(1);
    expect(takeAll()).toHaveLength(6);
  });

  it("ignores a click that did not come from the viewer", () => {
    document.body.click();
    expect(load).not.toHaveBeenCalled();
    expect(takePreparedVideo()).toBeNull();
  });
});
