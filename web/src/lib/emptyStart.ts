/** How long a jump may take before we look whether it waits for nothing. */
const CHECK_MS = 300;
/** Every other place in the player accepts a jump that lands this close. */
const NEAR_SECONDS = 0.25;

/**
 * The first picture of a converted film lies a few frames after its start. A
 * jump to the start itself then aims at a place without any film: WebKit on
 * Linux waits there for good. Go on to the first picture instead.
 *
 * Returns the function that stops watching.
 */
export function watchEmptyStart(video: HTMLVideoElement): () => void {
  let timer: number | undefined;
  const stop = () => {
    window.clearTimeout(timer);
    timer = undefined;
  };
  const check = () => {
    timer = undefined;
    // Only films fed in pieces by the page (blob:) can have such a gap.
    if (!video.seeking || !video.currentSrc.startsWith("blob:")) return;
    const { buffered, currentTime } = video;
    for (let index = 0; index < buffered.length; index += 1) {
      if (currentTime > buffered.end(index)) continue;
      const start = buffered.start(index);
      if (start > currentTime && start - currentTime < NEAR_SECONDS) {
        // A hair later, so that rounding cannot put it before the picture again.
        video.currentTime = start + 0.001;
        return;
      }
      break;
    }
    timer = window.setTimeout(check, CHECK_MS);
  };
  const onSeeking = () => {
    stop();
    timer = window.setTimeout(check, CHECK_MS);
  };
  video.addEventListener("seeking", onSeeking);
  video.addEventListener("seeked", stop);
  video.addEventListener("emptied", stop);
  return () => {
    stop();
    video.removeEventListener("seeking", onSeeking);
    video.removeEventListener("seeked", stop);
    video.removeEventListener("emptied", stop);
  };
}
