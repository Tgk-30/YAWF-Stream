// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fitPhoneMenuToSystemText } from "./systemTextSize";

const zoomFor = (measured: string) => {
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ fontSize: measured } as CSSStyleDeclaration);
  fitPhoneMenuToSystemText();
  return document.documentElement.style.getPropertyValue("--nav-label-zoom");
};

describe("the phone menu with large system text", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("style");
  });

  it("undoes only what does not fit", () => {
    expect(zoomFor("100px")).toBe("");
    expect(zoomFor("115px")).toBe("");
    expect(zoomFor("200px")).toBe("0.625");
    expect(document.documentElement.querySelector(":scope > span")).toBeNull();
    expect(readFileSync("src/components/NavRail.css", "utf8")).toContain("zoom: var(--nav-label-zoom, 1);");
  });
});
