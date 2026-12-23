// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StickyNotice } from "./StickyNotice";

describe("StickyNotice", () => {
  afterEach(() => vi.useRealTimers());

  it("clears a success message by itself, and restarts for a newer one", () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    const { rerender } = render(
      <StickyNotice message="Invite link copied." error={null} onClear={onClear} />,
    );
    act(() => vi.advanceTimersByTime(7000));
    rerender(<StickyNotice message="Invite revoked." error={null} onClear={onClear} />);
    act(() => vi.advanceTimersByTime(7000));
    expect(onClear).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1000));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("keeps an error until it is closed", () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    render(
      <StickyNotice message={null} error="New passwords do not match." onClear={onClear} />,
    );
    act(() => vi.advanceTimersByTime(60_000));
    expect(onClear).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("New passwords do not match.");
    fireEvent.click(screen.getByRole("button", { name: "Close message" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
