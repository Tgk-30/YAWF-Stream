import { useCallback, useEffect, useRef } from "react";

const RANGE_KEYS = /^(?:Arrow(?:Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/;

/** Whether a focused control keeps this key instead of the player shortcut.
 *
 * Text fields keep every key and sliders keep the ones that move them. A button
 * or a list keeps its own keys only for someone who reached it with Tab: after a
 * mouse click it merely still has the focus, and Space should pause the film
 * instead of pressing that button again. */
export function controlKeepsKey(target: EventTarget | null, key: string, byPointer: boolean): boolean {
  const el = target as HTMLElement | null;
  const tag = el?.tagName;
  if (el == null || tag == null) return false;
  if (tag === "INPUT" && (el as HTMLInputElement).type === "range") return RANGE_KEYS.test(key);
  if (tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable) return true;
  if (tag === "SELECT") return !byPointer;
  const role = el.getAttribute?.("role");
  if (tag === "BUTTON" || tag === "A" || role === "button" || role === "link") {
    return !byPointer && (key === " " || key === "Enter");
  }
  return false;
}

/** `controlKeepsKey` with the pointer or keyboard history of this player. */
export function useControlKeys(): (target: EventTarget | null, key: string) => boolean {
  const byPointer = useRef(false);
  useEffect(() => {
    const onPointer = () => { byPointer.current = true; };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Tab") byPointer.current = false; };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);
  return useCallback((target, key) => {
    if (controlKeepsKey(target, key, byPointer.current)) return true;
    // Some browsers still press a focused button when Space is released.
    if (key === " " && /^(?:BUTTON|A|SELECT)$/.test((target as HTMLElement | null)?.tagName ?? "")) {
      (target as HTMLElement).blur();
    }
    return false;
  }, []);
}
