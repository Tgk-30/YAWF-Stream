// Marks `<html data-soft-keyboard="open">` while an on-screen keyboard is up,
// so the phone navigation bar can step aside instead of riding above the
// keyboard and covering most of the space left for the field being typed in.
//
// The Android app resizes its WebView for the keyboard, which shrinks the
// layout viewport (`innerHeight`). iOS Safari and Chrome on Android shrink only
// the visual viewport and keep fixed bars behind the keyboard, so they never
// match here and keep their current behavior.

/** Shrinking by less than this is a browser bar or rotation jitter, not a keyboard. */
export const SOFT_KEYBOARD_MIN_SHRINK = 120;

const TEXT_INPUT_TYPES = new Set([
  "", "text", "search", "email", "url", "tel", "password", "number",
]);

/** True for elements that bring up a text keyboard when focused. */
export function isTextEntry(element: Element | null): boolean {
  if (element == null) return false;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled;
  if (element instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(element.type.toLowerCase()) && !element.readOnly && !element.disabled;
  }
  return element instanceof HTMLElement && element.isContentEditable === true;
}

/** Whether a keyboard is covering the page, given the tallest height seen at this width. */
export function softKeyboardOpen(options: {
  typing: boolean;
  height: number;
  tallestHeight: number;
}): boolean {
  return options.typing && options.tallestHeight - options.height >= SOFT_KEYBOARD_MIN_SHRINK;
}

export function installSoftKeyboardWatch(): () => void {
  if (typeof window === "undefined") return () => {};
  const root = document.documentElement;
  // The tallest layout viewport seen per width; a rotation gets its own entry.
  const tallest = new Map<number, number>();
  let frame = 0;

  const update = () => {
    frame = 0;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const typing = isTextEntry(document.activeElement);
    // Do not learn a keyboard-shrunk height as this width's full height.
    const known = tallest.get(width) ?? 0;
    if (!typing || height > known) tallest.set(width, Math.max(known, height));
    const open = softKeyboardOpen({ typing, height, tallestHeight: tallest.get(width) ?? height });
    if (open) root.dataset.softKeyboard = "open";
    else delete root.dataset.softKeyboard;
  };
  const schedule = () => {
    if (frame === 0) frame = window.requestAnimationFrame(update);
  };

  update();
  window.addEventListener("resize", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  return () => {
    if (frame !== 0) window.cancelAnimationFrame(frame);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("focusin", schedule);
    document.removeEventListener("focusout", schedule);
    delete root.dataset.softKeyboard;
  };
}
