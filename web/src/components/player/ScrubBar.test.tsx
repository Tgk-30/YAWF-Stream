// @vitest-environment jsdom
//
// A11y regression: the role="slider" scrub bar must support keyboard seeking.

import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { ScrubBar, formatTime } from "./ScrubBar";

function setup(currentTime = 100, duration = 600) {
  const onSeek = vi.fn();
  render(
    <ScrubBar
      currentTime={currentTime}
      duration={duration}
      preview={null}
      onHover={() => {}}
      onLeave={() => {}}
      onSeek={onSeek}
    />,
  );
  return { slider: screen.getByRole("slider", { name: "Seek" }), onSeek };
}

function key(el: Element, k: string) {
  el.dispatchEvent(
    new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
  );
}

function manualFrames() {
  let frame = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
    pending.set(++frame, callback);
    return frame;
  });
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { pending.delete(id); });
  return {
    flush: () => act(() => {
      const active = [...pending.values()];
      pending.clear();
      for (const callback of active) callback(16.7);
    }),
    restore: () => { request.mockRestore(); cancel.mockRestore(); },
  };
}

describe("ScrubBar keyboard seeking", () => {
  it("nudges ±5s with arrow keys", () => {
    const { slider, onSeek } = setup(100, 600);
    key(slider, "ArrowRight");
    expect(onSeek).toHaveBeenLastCalledWith(105);
    key(slider, "ArrowLeft");
    expect(onSeek).toHaveBeenLastCalledWith(95);
  });

  it("jumps ±60s with PageUp/PageDown", () => {
    const { slider, onSeek } = setup(100, 600);
    key(slider, "PageUp");
    expect(onSeek).toHaveBeenLastCalledWith(160);
    key(slider, "PageDown");
    expect(onSeek).toHaveBeenLastCalledWith(40);
  });

  it("Home/End jump to the bounds and clamp", () => {
    const { slider, onSeek } = setup(100, 600);
    key(slider, "Home");
    expect(onSeek).toHaveBeenLastCalledWith(0);
    key(slider, "End");
    expect(onSeek).toHaveBeenLastCalledWith(600);
  });

  it("clamps at the ends (never seeks below 0 or past duration)", () => {
    const { slider, onSeek } = setup(2, 600);
    key(slider, "ArrowLeft"); // 2 - 5 = -3 → 0
    expect(onSeek).toHaveBeenLastCalledWith(0);
  });

  it("exposes the elapsed and total time via aria-valuetext when duration is known", () => {
    const { slider } = setup(125, 600);
    expect(slider).toHaveAttribute("aria-valuetext", "2:05 of 10:00");
  });

  it.each([0, Number.NaN, Number.POSITIVE_INFINITY])(
    "keeps the current-only aria value for an unknown or live duration (%s)",
    (duration) => {
      const { slider } = setup(125, duration);
      expect(slider).toHaveAttribute("aria-valuetext", "2:05");
    },
  );

  it("keeps the compact time readout visible across tablet widths", () => {
    const css = readFileSync("src/components/VideoPlayer.css", "utf8");
    const tabletRule = css.match(
      /@media \(min-width: 561px\) and \(max-width: 900px\) \{([\s\S]*?)\n\}/,
    );
    expect(tabletRule).not.toBeNull();
    expect(tabletRule?.[1]).toContain(".player-volume-control");
    expect(tabletRule?.[1]).not.toContain(".player-time");

    const narrowTabletQuery =
      "@media (min-width: 561px) and (max-width: 767px) and (min-height: 501px)";
    const coarseTabletQuery =
      "@media (pointer: coarse) and (min-width: 561px) and (min-height: 501px)";
    const narrowTabletRule = css.match(
      /@media \(min-width: 561px\) and \(max-width: 767px\) and \(min-height: 501px\) \{([\s\S]*?)\n\}/,
    );
    expect(narrowTabletRule).not.toBeNull();
    expect(narrowTabletRule?.[1]).toContain('"transport transport"');
    expect(narrowTabletRule?.[1]).toContain('"audio actions"');
    expect(narrowTabletRule?.[1]).toMatch(/\+\s*92px/);
    expect(css.indexOf(narrowTabletQuery)).toBeGreaterThan(
      css.indexOf(coarseTabletQuery),
    );
  });

  it("uses a compositor-friendly scale transform for progress", () => {
    const { slider } = setup(150, 600);
    const fill = slider.querySelector(".scrubbar-fill") as HTMLElement;
    expect(fill.style.transform).toBe("scaleX(0.25)");
    expect(fill.style.width).toBe("");
  });

  it("ignores keys with no live duration", () => {
    const { slider, onSeek } = setup(0, 0);
    key(slider, "ArrowRight");
    expect(onSeek).not.toHaveBeenCalled();
  });
});

describe("ScrubBar pointer flow", () => {
  it("shows numeric drag feedback, time labels, and a persistent thumb without thumbnails", () => {
    render(
      <ScrubBar
        currentTime={30}
        duration={120}
        preview={null}
        onHover={() => {}}
        onLeave={() => {}}
        onSeek={() => {}}
        onSeekPreview={() => {}}
        touchPresentation
      />,
    );
    const slider = screen.getByRole("slider", { name: "Seek" });
    slider.getBoundingClientRect = vi.fn(() => ({ left: 0, width: 100 } as DOMRect));

    expect(document.querySelector(".scrubbar-progress-thumb")).toHaveStyle({ left: "25%" });
    expect(document.querySelector(".scrubbar-time-row")).toHaveTextContent("0:30");
    expect(document.querySelector(".scrubbar-time-row")).toHaveTextContent("2:00");

    fireEvent.pointerDown(slider, { clientX: 75, pointerId: 7 });
    expect(document.querySelector(".scrub-tooltip.is-numeric-only")).toHaveTextContent("1:30");
    expect(slider).toHaveAttribute("aria-valuetext", "1:30 of 2:00");
  });

  it("tracks hover state and calls onHover with clamped timeline", () => {
    const onHover = vi.fn();
    const onLeave = vi.fn();
    const onSeek = vi.fn();

    const { container } = render(
      <ScrubBar
        currentTime={100}
        duration={600}
        preview={{ time: 250, image: null }}
        onHover={onHover}
        onLeave={onLeave}
        onSeek={onSeek}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Seek" });
    slider.getBoundingClientRect = vi.fn(() => ({
      left: 10,
      width: 200,
    } as DOMRect));

    fireEvent.pointerMove(slider, { clientX: 110 });
    expect(onHover).toHaveBeenCalledWith(300);
    expect(container.querySelector(".scrub-tooltip")).toBeTruthy();

    fireEvent.pointerLeave(slider);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("tells the time under the mouse before a thumbnail exists", () => {
    const { container } = render(
      <ScrubBar currentTime={8} duration={300} preview={null} onHover={() => {}} onLeave={() => {}} onSeek={() => {}} />,
    );
    const slider = screen.getByRole("slider", { name: "Seek" });
    slider.getBoundingClientRect = vi.fn(() => ({ left: 0, width: 200 } as DOMRect));
    fireEvent.pointerMove(slider, { clientX: 120 });
    expect(container.querySelector(".scrub-tooltip.is-numeric-only")).toHaveTextContent("3:00");
  });

  it("seeks on click and clamps pointer positions outside the bar", () => {
    const onHover = vi.fn();
    const onLeave = vi.fn();
    const onSeek = vi.fn();

    render(
      <ScrubBar
        currentTime={50}
        duration={600}
        preview={null}
        onHover={onHover}
        onLeave={onLeave}
        onSeek={onSeek}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Seek" });
    slider.getBoundingClientRect = vi.fn(() => ({
      left: 0,
      width: 100,
    } as DOMRect));

    fireEvent.pointerDown(slider, { clientX: 120 });
    expect(onSeek).toHaveBeenCalledWith(600);
    expect(onHover).not.toHaveBeenCalled();

    onSeek.mockClear();
    fireEvent.pointerDown(slider, { clientX: -40 });
    expect(onSeek).toHaveBeenCalledWith(0);
  });

  it("captures the pointer and seeks continuously while dragging outside the rail", () => {
    const onSeek = vi.fn();
    const onScrubbingChange = vi.fn();

    render(
      <ScrubBar
        currentTime={50}
        duration={600}
        preview={null}
        onHover={() => {}}
        onLeave={() => {}}
        onSeek={onSeek}
        onScrubbingChange={onScrubbingChange}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Seek" }) as HTMLElement;
    slider.getBoundingClientRect = vi.fn(() => ({
      left: 0,
      width: 100,
    } as DOMRect));
    slider.setPointerCapture = vi.fn();
    slider.hasPointerCapture = vi.fn(() => true);
    slider.releasePointerCapture = vi.fn();

    fireEvent.pointerDown(slider, { clientX: 20, pointerId: 7 });
    fireEvent.pointerMove(slider, { clientX: 75, pointerId: 7 });
    fireEvent.pointerLeave(slider, { pointerId: 7 });
    fireEvent.pointerMove(slider, { clientX: 120, pointerId: 7 });
    fireEvent.pointerUp(slider, { clientX: 120, pointerId: 7 });

    expect(slider.setPointerCapture).toHaveBeenCalledWith(7);
    expect(onSeek.mock.calls.map(([time]) => time)).toEqual([120, 450, 600, 600]);
    expect(onScrubbingChange.mock.calls).toEqual([[true], [false]]);
    expect(slider.releasePointerCapture).toHaveBeenCalledWith(7);
  });

  it.each(["pointerCancel", "lostPointerCapture"] as const)(
    "ends an active drag on %s",
    (eventName) => {
      const onSeek = vi.fn();
      const onScrubbingChange = vi.fn();
      render(
        <ScrubBar
          currentTime={50}
          duration={600}
          preview={null}
          onHover={() => {}}
          onLeave={() => {}}
          onSeek={onSeek}
          onScrubbingChange={onScrubbingChange}
        />,
      );
      const slider = screen.getByRole("slider", { name: "Seek" }) as HTMLElement;
      slider.getBoundingClientRect = vi.fn(() => ({ left: 0, width: 100 } as DOMRect));
      slider.setPointerCapture = vi.fn();
      slider.hasPointerCapture = vi.fn(() => true);
      slider.releasePointerCapture = vi.fn();

      fireEvent.pointerDown(slider, { clientX: 20, pointerId: 7 });
      fireEvent[eventName](slider, { pointerId: 7 });
      fireEvent.pointerMove(slider, { clientX: 80, pointerId: 7 });

      expect(onSeek.mock.calls.map(([time]) => time)).toEqual([120]);
      expect(onScrubbingChange.mock.calls).toEqual([[true], [false]]);
    },
  );

  it("previews a deferred pointer gesture without preparing until its own release", () => {
    const onSeek = vi.fn();
    const onSeekPreview = vi.fn();
    const props = { currentTime: 50, duration: 600, preview: null, onHover: vi.fn(), onLeave: vi.fn(), onSeek, onSeekPreview };
    const { rerender } = render(<ScrubBar {...props} />);
    const slider = screen.getByRole("slider", { name: "Seek" });
    slider.getBoundingClientRect = vi.fn(() => ({ left: 0, width: 100 } as DOMRect));
    const frames = manualFrames();
    try {
      fireEvent.pointerDown(slider, { clientX: 20, pointerId: 7 });
      fireEvent.pointerMove(slider, { clientX: 75, pointerId: 7 });
      frames.flush();
    } finally { frames.restore(); }
    expect(onSeekPreview.mock.calls.map(([time]) => time)).toEqual([120, 450]);
    expect(onSeek).not.toHaveBeenCalled();
    rerender(<ScrubBar {...props} currentTime={60} />);
    expect(slider).toHaveAttribute("aria-valuenow", "450");
    expect(slider.querySelector(".scrubbar-fill")).toHaveStyle({ transform: "scaleX(0.75)" });
    fireEvent.pointerDown(slider, { clientX: 90, pointerId: 8 });
    expect(onSeekPreview).toHaveBeenCalledTimes(2);
    fireEvent.pointerUp(slider, { clientX: 90, pointerId: 8 });
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider, { clientX: 80, pointerId: 7 });
    expect(onSeek.mock.calls).toEqual([[480]]);
    expect(slider).toHaveAttribute("aria-valuenow", "60");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onSeek).toHaveBeenLastCalledWith(65);
    expect(onSeekPreview).toHaveBeenCalledTimes(2);
  });

  it("coalesces touch previews to one layout read, skips thumbnail fetching, and commits the exact release", () => {
    const onHover = vi.fn();
    const onSeek = vi.fn();
    const onSeekPreview = vi.fn();
    const frames = manualFrames();
    try {
      render(<ScrubBar currentTime={20} duration={100} preview={null} onHover={onHover} onLeave={() => {}}
        onSeek={onSeek} onSeekPreview={onSeekPreview} touchPresentation />);
      const slider = screen.getByRole("slider", { name: "Seek" });
      const measure = vi.fn(() => ({ left: 0, width: 100 } as DOMRect));
      slider.getBoundingClientRect = measure;
      const touch = { pointerType: "touch", pointerId: 5, isPrimary: true };
      fireEvent.pointerDown(slider, { ...touch, clientX: 25 });
      expect(measure).toHaveBeenCalledOnce();
      measure.mockClear();
      for (const clientX of [30, 35, 50, 70]) fireEvent.pointerMove(slider, { ...touch, clientX });
      fireEvent.pointerMove(slider, { ...touch, pointerId: 6, clientX: 95 });
      expect(measure).not.toHaveBeenCalled();
      expect(slider).toHaveAttribute("aria-valuenow", "25");
      frames.flush();
      expect(measure).toHaveBeenCalledOnce();
      expect(slider).toHaveAttribute("aria-valuenow", "70");
      expect(onSeekPreview.mock.calls).toEqual([[25], [70]]);
      expect(onHover).not.toHaveBeenCalled();
      expect(onSeek).not.toHaveBeenCalled();

      fireEvent.pointerMove(slider, { ...touch, clientX: 75 });
      fireEvent.pointerUp(slider, { ...touch, clientX: 84 });
      frames.flush();
      expect(onSeek.mock.calls).toEqual([[84]]);
      expect(onSeekPreview.mock.calls).toEqual([[25], [70]]);
      expect(measure).toHaveBeenCalledTimes(2);
      expect(document.querySelector(".scrub-tooltip")).toBeNull();
    } finally { frames.restore(); }
  });

  it("does not render a queued preview or seek after touch cancellation", () => {
    const onSeekPreview = vi.fn();
    const onSeek = vi.fn();
    const frames = manualFrames();
    try {
      render(<ScrubBar currentTime={20} duration={100} preview={null} onHover={() => {}} onLeave={() => {}}
        onSeek={onSeek} onSeekPreview={onSeekPreview} touchPresentation />);
      const slider = screen.getByRole("slider", { name: "Seek" });
      slider.getBoundingClientRect = vi.fn(() => ({ left: 0, width: 100 } as DOMRect));
      const touch = { pointerType: "touch", pointerId: 5, isPrimary: true };
      fireEvent.pointerDown(slider, { ...touch, clientX: 25 });
      fireEvent.pointerMove(slider, { ...touch, clientX: 80 });
      fireEvent.pointerCancel(slider, touch);
      frames.flush();
      expect(onSeekPreview.mock.calls).toEqual([[25]]);
      expect(onSeek).not.toHaveBeenCalled();
      expect(slider).toHaveAttribute("aria-valuenow", "20");
      expect(document.querySelector(".scrub-tooltip")).toBeNull();
    } finally { frames.restore(); }
  });

  it("cancels a disabled deferred gesture even when reenabled before pointer release", () => {
    const onSeek = vi.fn();
    const onScrubbingChange = vi.fn();
    const props = { currentTime: 50, duration: 600, preview: null, onHover: vi.fn(), onLeave: vi.fn(), onSeek, onSeekPreview: vi.fn(), onScrubbingChange };
    const { rerender } = render(<ScrubBar {...props} />);
    const slider = screen.getByRole("slider", { name: "Seek" });
    slider.getBoundingClientRect = vi.fn(() => ({ left: 0, width: 100 } as DOMRect));
    fireEvent.pointerDown(slider, { clientX: 20, pointerId: 7 });
    rerender(<ScrubBar {...props} disabled />);
    expect(onScrubbingChange.mock.calls).toEqual([[true], [false]]);
    rerender(<ScrubBar {...props} />);
    fireEvent.pointerUp(slider, { clientX: 80, pointerId: 7 });
    expect(onSeek).not.toHaveBeenCalled();
    expect(slider).toHaveAttribute("aria-valuenow", "50");
  });

  it("does not seek from a zero-width layout box", () => {
    const { slider, onSeek } = setup(50, 600);
    slider.getBoundingClientRect = vi.fn(() => ({
      left: 0,
      width: 0,
    } as DOMRect));

    fireEvent.pointerDown(slider, { clientX: 0, pointerId: 1 });
    expect(onSeek).not.toHaveBeenCalled();
  });
});

describe("formatTime", () => {
  it("formats M:SS and H:MM:SS, guards invalid", () => {
    expect(formatTime(65)).toBe("1:05");
    expect(formatTime(3661)).toBe("1:01:01");
    expect(formatTime(-1)).toBe("0:00");
    expect(formatTime(NaN)).toBe("0:00");
  });
});
