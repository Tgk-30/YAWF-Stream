import { useCallback, useEffect, useRef, useState } from 'react';

export const COPY_FAILED = "Couldn't copy";

/** Copies the text and says whether that worked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Some browsers inside other apps refuse the call above, but still allow this.
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    const before = document.activeElement;
    document.body.appendChild(field);
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      field.remove();
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    }
  }
}

/** For a copy button: `note` is what to show for a moment after a press. */
export function useCopy(text: string) {
  const [result, setResult] = useState<boolean | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = useCallback(async () => {
    const ok = await copyText(text);
    setResult(ok);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setResult(null), ok ? 1600 : 3000);
  }, [text]);

  return { copy, copied: result === true, note: result === null ? null : result ? 'Copied ✓' : COPY_FAILED };
}
