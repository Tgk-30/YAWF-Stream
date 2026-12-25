// Scroll an element into view smoothly, and make sure it actually arrives.
//
// Some Android WebViews cancel a smooth scroll that a tap starts, leaving the
// target off screen (found on the stock Android 11 WebView: the first Resume
// tap on a title moved its stream list a few pixels and stopped). If the
// animation stops short, finish the scroll without animation. Any touch,
// wheel or key input from the person hands control back to them at once.

const CHECK_MS = 120;
const MAX_CHECKS = 10;
const USER_INPUT = ["touchstart", "wheel", "keydown", "pointerdown"] as const;

export function revealElement(target: HTMLElement): () => void {
  target.scrollIntoView({ behavior: "smooth", block: "start" });
  let last = target.getBoundingClientRect().top;
  let checks = 0;
  let timer = 0;
  const stop = () => {
    window.clearTimeout(timer);
    for (const type of USER_INPUT) window.removeEventListener(type, stop, true);
  };
  const check = () => {
    if (!target.isConnected) return stop();
    const top = target.getBoundingClientRect().top;
    checks += 1;
    if (top === last || checks >= MAX_CHECKS) {
      stop();
      // A no-op when the smooth scroll already arrived.
      target.scrollIntoView({ block: "start" });
      return;
    }
    last = top;
    timer = window.setTimeout(check, CHECK_MS);
  };
  for (const type of USER_INPUT) window.addEventListener(type, stop, { capture: true, passive: true });
  timer = window.setTimeout(check, CHECK_MS);
  return stop;
}
