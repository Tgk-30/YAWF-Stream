/** Copy text, or throw when it can't be done.
 *
 * The modern call is refused inside the Android app, and doesn't exist on a
 * server opened over plain HTTP. Copying a selection still works in both. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Copy a selection instead.
  }
  const focused = document.activeElement as HTMLElement | null;
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.style.cssText = "position:fixed;top:0;opacity:0";
  document.body.append(box);
  try {
    box.focus({ preventScroll: true });
    box.select();
    if (!document.execCommand("copy")) throw new Error("Copying was refused.");
  } finally {
    box.remove();
    focused?.focus({ preventScroll: true });
  }
}
