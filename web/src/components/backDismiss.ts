import { useEffect, useRef } from "react";

// Dialogs, sheets and menus that are not pages of their own. Back should close
// the one on top; the page history does not know them, so on its own it would
// move the page, or close the player, behind an open sheet.

type Close = () => void;

const openDialogs: Close[] = [];
let onOpened: (() => void) | null = null;

/** Closes the top dialog, or null when none is open. */
export function topBackDismiss(): Close | null {
  return openDialogs[openDialogs.length - 1] ?? null;
}

/** For the owner of the page history: hear about each dialog as it opens. */
export function onBackDismissOpened(listener: () => void): () => void {
  onOpened = listener;
  return () => {
    if (onOpened === listener) onOpened = null;
  };
}

/** Let the browser's or phone's Back button close this while it is open. */
export function useBackDismiss(onClose: Close, active = true): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return;
    const close = () => closeRef.current();
    openDialogs.push(close);
    onOpened?.();
    return () => {
      openDialogs.splice(openDialogs.indexOf(close), 1);
    };
  }, [active]);
}
