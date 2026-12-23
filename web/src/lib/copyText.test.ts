// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copyText";

function clipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
}

afterEach(() => {
  clipboard(undefined);
  Reflect.deleteProperty(document, "execCommand");
  document.body.replaceChildren();
});

describe("copyText", () => {
  it("uses the modern call where it works", async () => {
    const writeText = vi.fn(async () => {});
    clipboard({ writeText });
    document.execCommand = vi.fn(() => true);
    await copyText("hello");
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it.each([
    ["refused, as in the Android app", { writeText: () => Promise.reject(new Error("denied")) }],
    ["missing, as over plain HTTP", undefined],
  ])("copies a selection when that call is %s", async (_name, value) => {
    clipboard(value);
    const button = document.body.appendChild(document.createElement("button"));
    button.focus();
    let selected = "";
    document.execCommand = vi.fn(() => {
      const box = document.activeElement as HTMLTextAreaElement;
      selected = box.value.slice(box.selectionStart, box.selectionEnd);
      return true;
    });
    await copyText("hello");
    expect(selected).toBe("hello");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("throws when nothing works", async () => {
    document.execCommand = vi.fn(() => false);
    await expect(copyText("hello")).rejects.toThrow("refused");
    expect(document.querySelector("textarea")).toBeNull();
  });
});
