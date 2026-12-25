// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installSoftKeyboardWatch,
  isTextEntry,
  softKeyboardOpen,
  SOFT_KEYBOARD_MIN_SHRINK,
} from "./softKeyboard";

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}
const flag = () => document.documentElement.dataset.softKeyboard;
let frames: FrameRequestCallback[] = [];
/** Run the queued animation frames, as the browser would before painting. */
function frame() {
  const queued = frames;
  frames = [];
  for (const callback of queued) callback(0);
}
function resize(width: number, height: number) {
  setViewport(width, height);
  window.dispatchEvent(new Event("resize"));
  frame();
}

describe("isTextEntry", () => {
  it("accepts fields that raise a text keyboard and nothing else", () => {
    const text = Object.assign(document.createElement("input"), { type: "search" });
    const password = Object.assign(document.createElement("input"), { type: "password" });
    const box = Object.assign(document.createElement("input"), { type: "checkbox" });
    const range = Object.assign(document.createElement("input"), { type: "range" });
    const readOnly = Object.assign(document.createElement("input"), { readOnly: true });
    const area = document.createElement("textarea");
    expect([text, password, area].map(isTextEntry)).toEqual([true, true, true]);
    expect([box, range, readOnly, document.createElement("button"), null].map(isTextEntry))
      .toEqual([false, false, false, false, false]);
  });
});

describe("softKeyboardOpen", () => {
  it("needs both a focused field and a real shrink", () => {
    expect(softKeyboardOpen({ typing: true, height: 830 - SOFT_KEYBOARD_MIN_SHRINK, tallestHeight: 830 })).toBe(true);
    expect(softKeyboardOpen({ typing: true, height: 830 - SOFT_KEYBOARD_MIN_SHRINK + 1, tallestHeight: 830 })).toBe(false);
    expect(softKeyboardOpen({ typing: false, height: 400, tallestHeight: 830 })).toBe(false);
  });
});

describe("installSoftKeyboardWatch", () => {
  let uninstall: () => void = () => {};
  beforeEach(() => {
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    setViewport(393, 830);
    document.body.innerHTML = '<input id="field" type="search" /><button id="other">x</button>';
    uninstall = installSoftKeyboardWatch();
  });
  afterEach(() => {
    uninstall();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("flags the page while the app shrinks for the keyboard and clears it after", () => {
    const field = document.getElementById("field") as HTMLInputElement;
    field.focus();
    frame();
    expect(flag()).toBeUndefined();

    resize(393, 470);
    expect(flag()).toBe("open");

    resize(393, 830);
    expect(flag()).toBeUndefined();
  });

  it("clears when focus leaves the field even before the page grows back", () => {
    const field = document.getElementById("field") as HTMLInputElement;
    field.focus();
    frame();
    resize(393, 470);
    expect(flag()).toBe("open");
    (document.getElementById("other") as HTMLButtonElement).focus();
    frame();
    expect(flag()).toBeUndefined();
  });

  it("ignores a shorter page when nobody is typing", () => {
    resize(393, 470);
    expect(flag()).toBeUndefined();
  });

  it("does not take a keyboard-shrunk height as the new full height", () => {
    const field = document.getElementById("field") as HTMLInputElement;
    field.focus();
    frame();
    resize(393, 470);
    field.blur();
    frame();
    field.focus();
    frame();
    expect(flag()).toBe("open");
  });

  it("measures each orientation on its own", () => {
    const field = document.getElementById("field") as HTMLInputElement;
    resize(830, 393);
    field.focus();
    frame();
    expect(flag()).toBeUndefined();
    resize(830, 200);
    expect(flag()).toBe("open");
  });
});

describe("phone navigation while typing", () => {
  it("hides the phone bar only in the phone layout", () => {
    const css = readFileSync("src/components/NavRail.css", "utf8");
    const rule = css.match(
      /@media \(max-width: 699px\), \(max-width: 950px\) and \(max-height: 500px\) \{\s*:root\[data-soft-keyboard="open"\] \.nav-rail \{\s*visibility: hidden;\s*\}\s*\}/,
    );
    expect(rule).not.toBeNull();
  });
});
