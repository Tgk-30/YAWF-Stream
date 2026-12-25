// @vitest-environment jsdom
//
// Tests the shared dialog a11y hook: focus-on-open, Escape-to-close, and
// focus-restore on close.

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { useModalA11y } from "./useModalA11y";

function Dialog({ onClose, empty = false }: { onClose: () => void; empty?: boolean }) {
  const ref = useModalA11y<HTMLDivElement>(onClose);
  return (
    <div ref={ref} role="dialog" aria-label="Test" tabIndex={-1}>
      {!empty && <>
        <button type="button">First</button>
        <button type="button">Last</button>
      </>}
    </div>
  );
}

function ScrollableDialog({ open, empty = false }: { open: boolean; empty?: boolean }) {
  return (
    <main data-testid="scrollport">
      <button type="button">Trigger</button>
      {open && <Dialog onClose={() => {}} empty={empty} />}
    </main>
  );
}

function LongLivedDialog({ open }: { open: boolean | "paused" }) {
  const ref = useModalA11y<HTMLDivElement>(() => {}, open);
  return (
    <>
      <button type="button">Episode 1</button>
      <button type="button">Episode 5</button>
      {open !== false && <div ref={ref} role="dialog" aria-label="Sources" tabIndex={-1} />}
    </>
  );
}

// jsdom keeps real focus state but does not scroll ancestors when focus changes.
// Model that default browser side effect only for the target under test.
function modelAncestorFocusScroll(
  scrollport: HTMLElement,
  matches: (element: HTMLElement) => boolean,
) {
  const originalFocus = HTMLElement.prototype.focus;
  return vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    originalFocus.call(this, options);
    if (matches(this) && options?.preventScroll !== true) scrollport.scrollTop = 0;
  });
}

function InactiveDialog({ onClose }: { onClose: () => void }) {
  const ref = useModalA11y<HTMLDivElement>(onClose, false);
  return (
    <div ref={ref} role="dialog" aria-label="Inactive test" tabIndex={-1}>
      <button type="button">Inside</button>
    </div>
  );
}

function SuspendedDialog({
  onClose,
  suspended,
}: {
  onClose: () => void;
  suspended: boolean;
}) {
  const ref = useModalA11y<HTMLDivElement>(onClose, true, suspended);
  return (
    <div ref={ref} role="dialog" aria-label="Suspended test" tabIndex={-1}>
      <button type="button">Inside</button>
    </div>
  );
}

function key(k: string) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
}

describe("useModalA11y", () => {
  it("focuses the dialog container on open", () => {
    render(<Dialog onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("preserves the ancestor scroll position when focusing the opened dialog", () => {
    const { rerender, unmount } = render(<ScrollableDialog open={false} />);
    const scrollport = screen.getByTestId("scrollport");
    screen.getByRole("button", { name: "Trigger" }).focus();
    scrollport.scrollTop = 40;
    const focus = modelAncestorFocusScroll(scrollport, (element) => element.getAttribute("role") === "dialog");
    try {
      rerender(<ScrollableDialog open />);
      expect(screen.getByRole("dialog")).toHaveFocus();
      expect(scrollport.scrollTop).toBe(40);
    } finally {
      unmount();
      focus.mockRestore();
    }
  });

  it("preserves the ancestor scroll position when restoring focus after close", () => {
    const { rerender, unmount } = render(<ScrollableDialog open={false} />);
    const scrollport = screen.getByTestId("scrollport");
    const trigger = screen.getByRole("button", { name: "Trigger" });
    trigger.focus();
    rerender(<ScrollableDialog open />);
    scrollport.scrollTop = 40;
    const focus = modelAncestorFocusScroll(scrollport, (element) => element === trigger);
    try {
      rerender(<ScrollableDialog open={false} />);
      expect(trigger).toHaveFocus();
      expect(scrollport.scrollTop).toBe(40);
    } finally {
      unmount();
      focus.mockRestore();
    }
  });

  it.each([false, true])("keeps empty-dialog Tab trapping from scrolling ancestors (shift=%s)", (shiftKey) => {
    const { unmount } = render(<ScrollableDialog open empty />);
    const scrollport = screen.getByTestId("scrollport");
    scrollport.scrollTop = 40;
    const focus = modelAncestorFocusScroll(scrollport, (element) => element.getAttribute("role") === "dialog");
    try {
      const event = new KeyboardEvent("keydown", {
        key: "Tab", shiftKey, bubbles: true, cancelable: true,
      });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(screen.getByRole("dialog")).toHaveFocus();
      expect(scrollport.scrollTop).toBe(40);
    } finally {
      unmount();
      focus.mockRestore();
    }
  });

  it("calls onClose when Escape is pressed", () => {
    const onClose = vi.fn();
    render(<Dialog onClose={onClose} />);
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cycles Tab and Shift+Tab within the dialog", () => {
    render(<Dialog onClose={() => {}} />);
    const first = screen.getByRole("button", { name: "First" });
    const last = screen.getByRole("button", { name: "Last" });

    last.focus();
    key("Tab");
    expect(first).toHaveFocus();

    first.focus();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    );
    expect(last).toHaveFocus();
  });

  it("does not call onClose for other keys", () => {
    const onClose = vi.fn();
    render(<Dialog onClose={onClose} />);
    key("Enter");
    key("a");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does nothing while inactive", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const onClose = vi.fn();

    render(<InactiveDialog onClose={onClose} />);
    expect(screen.getByRole("dialog")).not.toHaveFocus();
    key("Escape");
    expect(onClose).not.toHaveBeenCalled();

    document.body.removeChild(trigger);
  });

  it("gives the keys only to the dialog on top", () => {
    const lower = vi.fn();
    const upper = vi.fn();
    const both = (top: boolean) => (
      <>
        <Dialog onClose={lower} />
        {top && <Dialog onClose={upper} />}
      </>
    );
    const { rerender } = render(both(true));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(upper).toHaveBeenCalledTimes(1);
    expect(lower).not.toHaveBeenCalled();
    rerender(both(false));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(lower).toHaveBeenCalledTimes(1);
  });

  it("temporarily yields Escape to a nested modal without resetting focus state", () => {
    const onClose = vi.fn();
    const { rerender } = render(<SuspendedDialog onClose={onClose} suspended />);
    key("Escape");
    expect(onClose).not.toHaveBeenCalled();

    rerender(<SuspendedDialog onClose={onClose} suspended={false} />);
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("resumes on the control that opened a covering layer, not the container", () => {
    function Paused({ active }: { active: boolean }) {
      const ref = useModalA11y<HTMLDivElement>(() => {}, active || "paused");
      return (
        <div ref={ref} role="dialog" aria-label="Title page" tabIndex={-1}>
          <button type="button">Resume</button>
          <button type="button">1080p stream</button>
        </div>
      );
    }
    const { rerender } = render(<Paused active />);
    screen.getByRole("button", { name: "1080p stream" }).focus();

    // The player opens over the title page, then closes again.
    rerender(<Paused active={false} />);
    rerender(<Paused active />);

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "1080p stream" }));
  });

  it("resumes on that control even if the covering layer blurred it first", () => {
    function Paused({ active }: { active: boolean }) {
      const ref = useModalA11y<HTMLDivElement>(() => {}, active || "paused");
      return (
        <div ref={ref} role="dialog" aria-label="Title page" tabIndex={-1}>
          <button type="button">Resume</button>
          <button type="button">1080p stream</button>
        </div>
      );
    }
    const { rerender } = render(<Paused active />);
    const row = screen.getByRole("button", { name: "1080p stream" });
    row.focus();
    // The TV app's native player takes focus away from the page.
    row.blur();

    rerender(<Paused active={false} />);
    rerender(<Paused active />);

    expect(document.activeElement).toBe(row);
  });

  it("returns to the original trigger after a pause, not where focus was on resume", () => {
    function Paused({ active, open }: { active: boolean; open: boolean }) {
      return (
        <>
          <button type="button">Card</button>
          {open && <Inner active={active} />}
        </>
      );
    }
    function Inner({ active }: { active: boolean }) {
      const ref = useModalA11y<HTMLDivElement>(() => {}, active || "paused");
      return (
        <div ref={ref} role="dialog" aria-label="Title page" tabIndex={-1}>
          <button type="button">1080p stream</button>
        </div>
      );
    }
    const { rerender } = render(<Paused active={false} open={false} />);
    const card = screen.getByRole("button", { name: "Card" });
    card.focus();
    rerender(<Paused active open />);
    screen.getByRole("button", { name: "1080p stream" }).blur();
    // The player covers the title page, then closes with focus on nothing.
    rerender(<Paused active={false} open />);
    (document.activeElement as HTMLElement | null)?.blur();
    rerender(<Paused active open />);

    rerender(<Paused active={false} open={false} />);

    expect(document.activeElement).toBe(card);
  });

  it("still focuses the container on the first activation", () => {
    function Late({ active }: { active: boolean }) {
      const ref = useModalA11y<HTMLDivElement>(() => {}, active || "paused");
      return (
        <div ref={ref} role="dialog" aria-label="Late" tabIndex={-1}>
          <button type="button">Inside</button>
        </div>
      );
    }
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    const { rerender } = render(<Late active={false} />);
    rerender(<Late active />);
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Late" }));
    outside.remove();
  });

  it("restores focus to the trigger on unmount", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    expect(trigger).toHaveFocus();

    const { unmount } = render(<Dialog onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveFocus(); // moved into dialog
    unmount();
    expect(trigger).toHaveFocus(); // restored
    trigger.remove();
  });

  it("returns to the control that opened it this time, not the first time", () => {
    const { rerender } = render(<LongLivedDialog open={false} />);
    const first = screen.getByRole("button", { name: "Episode 1" });
    const fifth = screen.getByRole("button", { name: "Episode 5" });
    first.focus();
    rerender(<LongLivedDialog open />);
    rerender(<LongLivedDialog open={false} />);
    expect(first).toHaveFocus();

    fifth.focus();
    rerender(<LongLivedDialog open />);
    // The player opens over it and closes again.
    rerender(<LongLivedDialog open="paused" />);
    first.focus();
    rerender(<LongLivedDialog open />);
    rerender(<LongLivedDialog open={false} />);
    expect(fifth).toHaveFocus();
  });
});
