// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect } from "react";

const prepared: HTMLVideoElement[] = [];
vi.mock("../../lib/tapPreparedVideo", () => ({
  takePreparedVideo: () => prepared.shift() ?? null,
}));

import { PlayerStage } from "./PlayerStage";

afterEach(() => {
  cleanup();
  prepared.length = 0;
});

function handlers() {
  return {
    onPointerDown: vi.fn(),
    onPointerCancel: vi.fn(),
    onTouchStart: vi.fn(),
    onTouchCancel: vi.fn(),
    onClick: vi.fn(),
    onDoubleClick: vi.fn(),
    onError: vi.fn(),
  };
}

describe.each(["its own", "a prepared"])("the player's picture with %s element", (kind) => {
  function stage() {
    const element = document.createElement("video");
    if (kind === "a prepared") prepared.push(element);
    return element;
  }

  it("has the same markup, and is there before the player's own effects", () => {
    const element = stage();
    const seen: Array<HTMLVideoElement | null> = [];
    let current: HTMLVideoElement | null = null;
    const videoRef = (video: HTMLVideoElement | null) => { current = video; };
    function Player() {
      useLayoutEffect(() => { seen.push(current); }, []);
      return (
        <PlayerStage videoRef={videoRef} autoPlay crossOrigin="use-credentials">
          <track kind="subtitles" src="/one.vtt" />
        </PlayerStage>
      );
    }
    const view = render(<Player />);
    const video = view.container.querySelector<HTMLVideoElement>(".player-stage > video.player-video")!;
    expect(seen).toEqual([video]);
    expect(current).toBe(video);
    expect(video === element).toBe(kind === "a prepared");
    expect(video.autoplay).toBe(true);
    expect(video.crossOrigin).toBe("use-credentials");
    expect(video.getAttribute("x-webkit-airplay")).toBe("allow");
    expect(video.querySelectorAll("track")).toHaveLength(1);
    view.unmount();
    expect(current).toBeNull();
    expect(video.isConnected).toBe(false);
  });

  it("follows later changes without replacing the element", () => {
    stage();
    const videoRef = vi.fn();
    const view = render(<PlayerStage videoRef={videoRef} autoPlay crossOrigin="use-credentials" />);
    const video = view.container.querySelector("video")!;
    view.rerender(
      <PlayerStage videoRef={videoRef} autoPlay={false}>
        <track kind="subtitles" src="/late.vtt" />
      </PlayerStage>,
    );
    expect(view.container.querySelector("video")).toBe(video);
    expect(videoRef).toHaveBeenCalledTimes(1);
    expect(video.autoplay).toBe(false);
    expect(video.crossOrigin).toBeNull();
    expect(video.querySelector("track")?.getAttribute("src")).toBe("/late.vtt");
  });

  it("reports taps and errors to the newest handler once, with the video as target", () => {
    stage();
    const videoRef = () => {};
    const first = handlers();
    const latest = handlers();
    const view = render(<PlayerStage videoRef={videoRef} {...first} />);
    view.rerender(<PlayerStage videoRef={videoRef} {...latest} />);
    const video = view.container.querySelector("video")!;
    const targets: EventTarget[] = [];
    latest.onClick.mockImplementation((event: { currentTarget: EventTarget }) => targets.push(event.currentTarget));
    act(() => {
      fireEvent.pointerDown(video);
      fireEvent.pointerCancel(video);
      fireEvent.touchStart(video);
      fireEvent.touchCancel(video);
      fireEvent.click(video);
      fireEvent.doubleClick(video);
      fireEvent.error(video);
    });
    for (const handler of Object.values(latest)) expect(handler).toHaveBeenCalledTimes(1);
    for (const handler of Object.values(first)) expect(handler).not.toHaveBeenCalled();
    expect(targets).toEqual([video]);
  });
});
