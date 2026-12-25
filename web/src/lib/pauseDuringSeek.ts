/** The engine undoes a pause once per jump. More means something else is playing. */
const MAX_REPEATS = 5;

/**
 * WebKit on Linux can undo a pause that comes while a jump is still finishing:
 * it reports the film as playing again although nobody pressed Play. Repeat the
 * pause when that happens, until the jump is over or somebody asks to play.
 * Attach this before other listeners: they never hear about the false start.
 */
export function keepPauseDuringSeek(video: HTMLVideoElement): () => void {
  const proto = HTMLMediaElement.prototype;
  let held = false;
  let repeats = 0;
  video.pause = () => {
    held = video.seeking;
    repeats = 0;
    proto.pause.call(video);
  };
  video.play = () => {
    held = false;
    return proto.play.call(video);
  };
  const repeat = (event: Event) => {
    if (!held) return;
    if (event.type === "seeked") held = false;
    else event.stopImmediatePropagation();
    if (!video.paused && repeats < MAX_REPEATS) {
      repeats += 1;
      proto.pause.call(video);
    }
  };
  const events = ["play", "playing", "seeked"];
  for (const name of events) video.addEventListener(name, repeat);
  return () => {
    for (const name of events) video.removeEventListener(name, repeat);
    Reflect.deleteProperty(video, "pause");
    Reflect.deleteProperty(video, "play");
  };
}
