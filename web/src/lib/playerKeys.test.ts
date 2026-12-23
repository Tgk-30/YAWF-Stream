// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { controlKeepsKey } from "./playerKeys";

const control = (html: string) => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return box.firstElementChild;
};

describe("controlKeepsKey", () => {
  it.each([
    ["a text field", '<input type="search">', " ", true, true],
    ["a slider's own arrows", '<input type="range">', "ArrowRight", true, true],
    ["Space on a slider", '<input type="range">', " ", false, false],
    ["f on a slider", '<input type="range">', "f", false, false],
    ["Space on a button", "<button></button>", " ", true, false],
    ["Enter on a link", '<a href="#"></a>', "Enter", true, false],
    ["f on a button", "<button></button>", "f", false, false],
    ["a list", "<select></select>", "1", true, false],
    ["plain content", "<p></p>", " ", false, false],
  ])("%s", (_name, html, key, afterTab, afterMouse) => {
    expect([controlKeepsKey(control(html), key, false), controlKeepsKey(control(html), key, true)]).toEqual([afterTab, afterMouse]);
  });
});
