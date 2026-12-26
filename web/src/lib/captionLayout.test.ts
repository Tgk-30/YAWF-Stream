import { describe, expect, it } from "vitest";
import { captionLayout, type CaptionLayoutInput } from "./captionLayout";

const input = (overrides: Partial<CaptionLayoutInput> = {}): CaptionLayoutInput => ({
  video: { left: 0, top: 0, width: 400, height: 800 },
  viewport: { left: 0, top: 0, width: 400, height: 800 },
  mediaWidth: 1920, mediaHeight: 1080, fit: "contain",
  controls: { left: 0, top: 650, width: 400, height: 150 },
  position: 90, fontScale: 1, zoom: 1, text: "Hello", ...overrides,
});

describe("captionLayout", () => {
  it("maps contain preference into the letterboxed picture", () => {
    const result = captionLayout(input())!;
    expect(result.line).toBeCloseTo(61.25);
    expect(result).toMatchObject({ lineAlign: "end", position: 50, size: 96, fontSize: 16 });
  });
  it.each(["cover", "fill"] as const)("uses the cropped element for %s and avoids actual controls", fit => {
    expect(captionLayout(input({ fit }))!.line).toBe(80.25);
    expect(captionLayout(input({ fit, controls: null }))!.line).toBe(90);
  });
  it("uses the horizontal visible intersection after zoom and pan", () => {
    const result = captionLayout(input({
      video: { left: 0, top: -400, width: 800, height: 1600 }, zoom: 2,
    }))!;
    expect(result.position).toBe(25);
    expect(result.size).toBe(48);
    expect(result.fontSize).toBeCloseTo(12.375);
    expect(result.line).toBeCloseTo(61.25);
  });
  it("uses the visual viewport and top-anchor preference", () => {
    const result = captionLayout(input({
      viewport: { left: 20, top: 300, width: 360, height: 150 }, position: 10,
    }))!;
    expect(result.lineAlign).toBe("start");
    expect(result.line).toBe(39.375);
    expect(result.size).toBe(86);
  });
  it("reserves explicit multiline height and wrapping at large appearance scale", () => {
    const result = captionLayout(input({ fontScale: 1.8, text: "One\nTwo\nThree\nFour\nFive\nSix" }))!;
    expect(result.line).toBeCloseTo(63.0625);
    expect(captionLayout(input({ fontScale: 1.8, text: "Long ".repeat(100) }))!.line).toBe(result.line);
  });
  it("ignores nonoverlapping control panels rather than reserving a fixed screen percentage", () => {
    const result = captionLayout(input({ controls: { left: 450, top: 300, width: 100, height: 300 } }));
    expect(result).not.toBeNull();
    expect(result!.line).toBeCloseTo(61.25);
  });
  it.each([
    ["one line above the center buttons", "Line for 1:30", 26.4],
    ["two lines above the center buttons", "Line for 1:30\nand another", 54],
  ])("keeps %s in an engine that hangs the cue by its line", (_name, text, boxHeight) => {
    // Measured on a sideways Android phone, where Pause covered part of the line.
    const viewport = { left: 0, top: 0, width: 830, height: 393 };
    const transport = { left: 244, top: 146, width: 341, height: 60 };
    const phone = input({
      video: viewport, viewport, mediaWidth: 854, mediaHeight: 480, fit: "cover", text, transport,
      controls: { left: 0, top: 247, width: 830, height: 146 }, ignoresLineAlign: true,
    });
    const drawnTop = (line: number) => line / 100 * (viewport.height - boxHeight);
    const top = drawnTop(captionLayout(phone)!.line);
    expect(top + boxHeight).toBeLessThanOrEqual(transport.top - 8);
    expect(top + boxHeight).toBeGreaterThan(transport.top - 14);

    const upper = drawnTop(captionLayout({ ...phone, transport: null, position: 10 })!.line);
    expect(upper).toBeCloseTo(39.3, 0);
  });
  // Chromium draws the left edge x of a box of width w at x * (1 - w).
  it.each([
    ["a film narrower than a sideways phone", { left: 0, top: 0, width: 844, height: 390 }, { left: 0, top: 0, width: 844, height: 390 }],
    ["a phone held upright", { left: 0, top: 0, width: 390, height: 844 }, { left: 0, top: 0, width: 390, height: 844 }],
    ["a zoomed film", { left: -211, top: -97, width: 1266, height: 585 }, { left: 0, top: 0, width: 844, height: 390 }],
    ["a zoomed film moved to the right", { left: -100, top: -97, width: 1266, height: 585 }, { left: 0, top: 0, width: 844, height: 390 }],
    ["a zoomed film moved to the left", { left: -330, top: -97, width: 1266, height: 585 }, { left: 0, top: 0, width: 844, height: 390 }],
  ])("keeps the cue in the middle in Chromium with %s", (_name, video, viewport) => {
    const shared = { video, viewport, mediaWidth: 854, mediaHeight: 480, controls: null, text: "Hello" };
    const plain = captionLayout(input(shared))!;
    const chromium = captionLayout(input({ ...shared, ignoresLineAlign: true }))!;
    // The size limit of a centred cue: twice the distance to the nearer edge.
    expect(chromium.size).toBeLessThanOrEqual(2 * Math.min(chromium.position, 100 - chromium.position) + 0.001);
    const x = chromium.position - chromium.size / 2;
    const drawn = x * (1 - chromium.size / 100) + chromium.size / 2;
    expect(Math.abs(drawn - plain.position) / 100 * video.width).toBeLessThan(1);
    // And it stays inside the part of the film that can be seen.
    const left = video.left + (drawn - chromium.size / 2) / 100 * video.width;
    expect(left).toBeGreaterThanOrEqual(viewport.left - 0.5);
    expect(left + chromium.size / 100 * video.width).toBeLessThanOrEqual(viewport.left + viewport.width + 0.5);
  });

  it("keeps a compact cue above the center transport when its lower gap is too short", () => {
    const viewport = { left: 0, top: 0, width: 320, height: 568 };
    const controls = { left: 0, top: 337, width: 320, height: 231 };
    const transport = { left: 42, top: 250, width: 236, height: 68 };
    const result = captionLayout(input({
      video: viewport, viewport, mediaWidth: 640, mediaHeight: 480, controls, transport,
      text: "CALIBRATED CAPTION 7135",
    }))!;
    expect(result.lineAlign).toBe("end");
    expect(result.line / 100 * viewport.height).toBeCloseTo(transport.top - 8);
  });

  it("uses the nearest available lower band when an end-aligned cue overlaps the transport", () => {
    const result = captionLayout(input({
      fit: "cover", position: 68, transport: { left: 40, top: 430, width: 320, height: 100 },
    }))!;
    expect(result.line / 100 * 800).toBeCloseTo(538 + 32 * 1.3);
  });

  it("keeps the requested placement for a disjoint transport or a caption in a clear lower band", () => {
    const wide = input({ fit: "cover" });
    expect(captionLayout({ ...wide, transport: { left: 60, top: 240, width: 280, height: 72 } }))
      .toEqual(captionLayout(wide));
    expect(captionLayout({ ...wide, transport: { left: 450, top: 600, width: 90, height: 72 } }))
      .toEqual(captionLayout(wide));
  });

  it("declines unknown, empty, offscreen or fully obscured geometry", () => {
    for (const overrides of [
      { mediaWidth: 0 }, { mediaHeight: NaN },
      { video: { left: 0, top: 0, width: 0, height: 800 } },
      { viewport: { left: 600, top: 0, width: 400, height: 800 } },
      { controls: { left: 0, top: 200, width: 400, height: 600 } },
      { video: { left: Infinity, top: 0, width: 400, height: 800 } },
    ]) expect(captionLayout(input(overrides))).toBeNull();
  });
  it("normalizes invalid appearance, preference and zoom without nonfinite cue values", () => {
    expect(captionLayout(input({ fontScale: NaN, zoom: 0, position: Infinity }))).toEqual(captionLayout(input()));
    expect(captionLayout(input({ position: -20 }))!.lineAlign).toBe("start");
    expect(captionLayout(input({ position: 200 }))!.line).toBeLessThan(64);
  });
});
