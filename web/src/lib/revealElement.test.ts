// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revealElement } from "./revealElement";

// A target whose position the test controls, standing in for a scroll the
// WebView animates (or abandons) between checks.
function target(tops: number[]) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const calls: ScrollIntoViewOptions[] = [];
  let i = 0;
  el.scrollIntoView = ((opts?: ScrollIntoViewOptions) => {
    calls.push(opts ?? {});
  }) as HTMLElement["scrollIntoView"];
  el.getBoundingClientRect = () => {
    const top = tops[Math.min(i, tops.length - 1)];
    i += 1;
    return { top } as DOMRect;
  };
  return { el, calls };
}

describe("revealElement", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("finishes a smooth scroll the WebView abandoned short of the target", () => {
    // Moved 11 px, then stopped: what Android 11 did on the first tap.
    const { calls } = target([519, 508, 508]);
    revealElement(document.body.lastElementChild as HTMLElement);
    expect(calls).toEqual([{ behavior: "smooth", block: "start" }]);
    vi.advanceTimersByTime(120); // still moving
    vi.advanceTimersByTime(120); // stalled
    expect(calls).toEqual([{ behavior: "smooth", block: "start" }, { block: "start" }]);
    vi.advanceTimersByTime(2000);
    expect(calls).toHaveLength(2);
  });

  it("keeps checking while the smooth scroll is still moving", () => {
    const { calls } = target([519, 400, 250, 100, 0, 0]);
    revealElement(document.body.lastElementChild as HTMLElement);
    vi.advanceTimersByTime(120 * 4);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(120);
    expect(calls).toHaveLength(2);
  });

  it("hands the scroll back to the person as soon as they touch, scroll or type", () => {
    for (const type of ["touchstart", "wheel", "keydown", "pointerdown"]) {
      const { el, calls } = target([519, 508, 508]);
      revealElement(el);
      window.dispatchEvent(new Event(type));
      vi.advanceTimersByTime(2000);
      expect(calls, type).toHaveLength(1);
      el.remove();
    }
  });

  it("gives up quietly if the target leaves the page", () => {
    const { el, calls } = target([519, 508, 508]);
    revealElement(el);
    el.remove();
    vi.advanceTimersByTime(2000);
    expect(calls).toHaveLength(1);
  });

  it("stops after a bounded number of checks", () => {
    const tops = Array.from({ length: 40 }, (_, k) => 1000 - k);
    const { calls } = target(tops);
    revealElement(document.body.lastElementChild as HTMLElement);
    vi.advanceTimersByTime(120 * 30);
    expect(calls).toHaveLength(2);
  });

  it("returns a cancel function", () => {
    const { el, calls } = target([519, 508, 508]);
    const cancel = revealElement(el);
    cancel();
    vi.advanceTimersByTime(2000);
    expect(calls).toHaveLength(1);
  });
});
