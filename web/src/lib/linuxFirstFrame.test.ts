import { expect, it } from "vitest";
import { FIRST_FRAME_ROOM_SECONDS, keepFirstFrame } from "./linuxFirstFrame";

class FakeBuffer {
  placed = 0;
  refuse = false;
  get timestampOffset(): number { return this.placed; }
  set timestampOffset(value: number) {
    if (this.refuse) throw new DOMException("busy", "InvalidStateError");
    this.placed = value;
  }
}

class FakeManagedBuffer extends FakeBuffer {}

it.each([FakeBuffer, FakeManagedBuffer])("places a stream a little later but reports the offset that was asked for: %o", (Kind) => {
  const buffer = new Kind();
  keepFirstFrame(buffer as unknown as SourceBuffer);
  expect(buffer.placed).toBeCloseTo(FIRST_FRAME_ROOM_SECONDS);
  expect(buffer.timestampOffset).toBe(0);
  buffer.timestampOffset = -7.95;
  expect(buffer.placed).toBeCloseTo(-7.95 + FIRST_FRAME_ROOM_SECONDS);
  expect(buffer.timestampOffset).toBe(-7.95);
});

it("keeps the old offset when the browser refuses a new one", () => {
  const buffer = new FakeBuffer();
  keepFirstFrame(buffer as unknown as SourceBuffer);
  buffer.timestampOffset = 4;
  buffer.refuse = true;
  expect(() => { buffer.timestampOffset = 9; }).toThrow("busy");
  expect(buffer.timestampOffset).toBe(4);
});

it("ignores a missing buffer", () => {
  expect(() => keepFirstFrame(undefined)).not.toThrow();
});
