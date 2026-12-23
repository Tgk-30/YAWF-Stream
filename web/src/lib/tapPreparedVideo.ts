// Safari on iPhone and iPad lets a video start by itself only if that very
// element was loaded or played during a tap. The player's own element appears
// when the source has answered, which can be long after the tap, and for the
// next episode there is no tap at all. So a few empty elements are unlocked
// during ordinary taps and the player takes one of them when it opens.
const READY_ELEMENTS = 6;

const ready: HTMLVideoElement[] = [];

function prepareDuringTap(event: MouseEvent): void {
  if (!event.isTrusted) return;
  while (ready.length < READY_ELEMENTS) {
    const video = document.createElement("video");
    video.playsInline = true;
    // Loading nothing is enough to unlock it, and it costs no decoder.
    video.load();
    ready.push(video);
  }
}

/** Refill the unlocked elements on every tap in the app. */
export function prepareVideosOnTap(): void {
  document.addEventListener("click", prepareDuringTap, true);
}

/** Hand out one unlocked element. Each is used once, so events that still
 * arrive from an earlier film never reach the next one. */
export function takePreparedVideo(): HTMLVideoElement | null {
  return ready.shift() ?? null;
}
