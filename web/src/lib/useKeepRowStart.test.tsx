// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { useKeepRowStart } from "./useKeepRowStart";

function Row() {
  const ref = useRef<HTMLDivElement>(null);
  useKeepRowStart(ref, true);
  return <div ref={ref} data-testid="row" />;
}

/** What an old engine does when a phone is turned: resize, then its own snap. */
function turn(row: HTMLElement, snappedTo: number) {
  window.dispatchEvent(new Event("resize"));
  row.scrollLeft = snappedTo;
  row.dispatchEvent(new Event("scroll"));
}

describe("useKeepRowStart", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows the first card again after the phone was turned", () => {
    const row = render(<Row />).getByTestId("row");
    turn(row, 0);
    turn(row, 335);
    act(() => { vi.advanceTimersByTime(300); });
    expect(row.scrollLeft).toBe(0);
  });

  it("leaves a row where someone swiped to", () => {
    const row = render(<Row />).getByTestId("row");
    row.scrollLeft = 216;
    row.dispatchEvent(new Event("scroll"));
    turn(row, 335);
    act(() => { vi.advanceTimersByTime(300); });
    expect(row.scrollLeft).toBe(335);
  });
});
