// Shared modal/popover accessibility hook.
//
// Attach the returned ref to a dialog's root element (give the root
// `tabIndex={-1}` so it can receive focus). On open it moves focus into the
// dialog so screen readers announce it and keyboard Tab stays within the new
// context; while open, Escape closes it; on close it restores focus to whatever
// was focused before the dialog opened. Keeps every dialog's keyboard behavior
// consistent without each one re-implementing the boilerplate.

import { useEffect, useRef } from "react";
import { useBackDismiss } from "./backDismiss";

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'object',
  'embed',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function focusableChildren(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.getAttribute("aria-hidden") !== "true" &&
      !element.closest("[inert]"),
  );
}

/** Open dialogs, bottom to top. One on top of another gets the keys alone. */
const stack: { current: boolean }[] = [];

export function useModalA11y<T extends HTMLElement>(
  onClose: () => void,
  // `active` lets a persistently-mounted dialog (visibility toggled by a prop,
  // e.g. FilterSlideover's `open`) drive focus/Escape on each open/close.
  // Mount-based dialogs leave it at the default (active the whole time mounted).
  // "paused" is for a dialog that stays open under another layer: it keeps the
  // place focus returns to, while a closed one takes a new one when it reopens.
  active: boolean | "paused" = true,
  // Nested portals can temporarily own the modal interaction without closing
  // the parent. Suspension keeps the parent's original focus-restore target
  // alive while disabling its Escape and Tab handlers.
  suspended = false,
  // Pages, the player and other layers that open as their own history entry
  // already close on Back.
  inPageHistory = false,
) {
  useBackDismiss(onClose, active === true && !inPageHistory);
  const ref = useRef<T | null>(null);
  // Keep the latest onClose without re-running the effect (and thus re-stealing
  // focus) every render when the caller passes an inline handler.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  // A dialog that pauses while a layer opens over it (a title page under the
  // player) resumes on the control that launched that layer, not its
  // container, so the remote or keyboard picks up where it left off.
  const resumeRef = useRef<HTMLElement | null>(null);
  // Where focus goes when the dialog closes. A pause keeps the original: when
  // it resumes, focus may be nowhere (or behind it), not on its trigger.
  const pausedRef = useRef(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (active !== true) {
      if (!active) {
        pausedRef.current = false;
        resumeRef.current = null;
      }
      return;
    }
    if (!pausedRef.current) {
      triggerRef.current = document.activeElement as HTMLElement | null;
    }
    pausedRef.current = false;
    const previouslyFocused = triggerRef.current;

    // Focus the dialog container itself (rather than auto-focusing the first
    // control, which could be a destructive button): the dialog is announced,
    // and the next Tab enters its controls.
    const dialog = ref.current;
    const resume = resumeRef.current;
    // Track the last control focused inside, since the covering layer may
    // take focus away first (the Android TV app blurs the page while its
    // native player is up).
    let lastInside: HTMLElement | null = null;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (target != null && target !== dialog && dialog?.contains(target)) lastInside = target;
    };
    dialog?.addEventListener("focusin", onFocusIn);
    (dialog?.contains(resume) ? resume : dialog)?.focus({ preventScroll: true });

    stack.push(suspendedRef);
    const onKey = (e: KeyboardEvent) => {
      if (stack.filter((s) => !s.current).pop() !== suspendedRef) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;

      const dialog = ref.current;
      if (dialog == null) return;
      const focusable = focusableChildren(dialog);
      if (focusable.length === 0) {
        e.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const current = document.activeElement as HTMLElement | null;
      const currentIsFocusable = current != null && focusable.includes(current);

      if (e.shiftKey) {
        if (currentIsFocusable && current !== first) return;
        e.preventDefault();
        last.focus();
        return;
      }

      if (currentIsFocusable && current !== last) return;
      e.preventDefault();
      first.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      stack.splice(stack.indexOf(suspendedRef), 1);
      window.removeEventListener("keydown", onKey);
      dialog?.removeEventListener("focusin", onFocusIn);
      pausedRef.current = true;
      const inside = document.activeElement as HTMLElement | null;
      resumeRef.current = inside !== dialog && dialog?.contains(inside) ? inside : lastInside;
      // Restore focus to the trigger so keyboard users aren't dumped at the top.
      previouslyFocused?.focus({ preventScroll: true });
    };
  }, [active]);

  return ref;
}
