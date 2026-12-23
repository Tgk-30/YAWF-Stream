/** Longer than the two frames an encoder may hold back at 24 frames a second. */
export const FIRST_FRAME_ROOM_SECONDS = 0.1;

/**
 * WebKit on Linux throws away a frame that has to be decoded before time zero.
 * The first full frame of a converted stream is one of those, and without it the
 * picture stays grey and broken until the next full frame, seconds later.
 * Placing everything a tenth of a second later keeps it. The caller still sees
 * the offset it asked for.
 */
export function keepFirstFrame(buffer: SourceBuffer | undefined): void {
  if (buffer == null) return;
  let asked = buffer.timestampOffset;
  let native: PropertyDescriptor | undefined;
  // A managed buffer inherits the offset from the ordinary kind.
  for (let owner = Object.getPrototypeOf(buffer); owner != null && native == null; owner = Object.getPrototypeOf(owner)) {
    native = Object.getOwnPropertyDescriptor(owner, "timestampOffset");
  }
  if (native?.set == null) return;
  const move = (offset: number) => native.set!.call(buffer, offset + FIRST_FRAME_ROOM_SECONDS);
  move(asked);
  Object.defineProperty(buffer, "timestampOffset", {
    configurable: true,
    get: () => asked,
    set: (offset: number) => {
      move(offset);
      asked = offset;
    },
  });
}
