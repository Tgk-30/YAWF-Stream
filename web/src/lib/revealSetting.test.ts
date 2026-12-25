// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { revealSetting } from "./revealSetting";

describe("revealSetting", () => {
  const scrolled: Element[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this);
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  function page(html: string): HTMLElement {
    document.body.innerHTML = `<main><div class="settings-search"><button>Data Saver</button></div>${html}</main>`;
    return document.querySelector("main")!;
  }

  it("opens the folded group, scrolls to the setting and marks it for a moment", () => {
    const root = page(
      `<details><summary>Extras</summary><label class="settings-field"><strong>Data
        Saver</strong><input type="checkbox"></label></details>`,
    );
    revealSetting(root, ["Data saver"]);
    vi.advanceTimersByTime(500);
    const field = root.querySelector(".settings-field")!;
    expect(root.querySelector("details")!.open).toBe(true);
    expect(scrolled.at(-1)).toBe(field);
    expect(field).toHaveClass("settings-found");
    expect(document.activeElement).toBe(field);
    vi.advanceTimersByTime(3000);
    expect(field).not.toHaveClass("settings-found");
  });

  it("waits for a page that is still loading", () => {
    const root = page("");
    revealSetting(root, ["Invite link"]);
    vi.advanceTimersByTime(1000);
    root.insertAdjacentHTML("beforeend", "<section><h2>Invite link</h2></section>");
    vi.advanceTimersByTime(1000);
    expect(root.querySelector("section")).toHaveClass("settings-found");
  });

  it("uses the first name the page has, and gives up quietly without one", () => {
    const root = page("<section><h2>Refresh browser app</h2></section>");
    revealSetting(root, ["Android APK updates", "Refresh browser app"]);
    vi.advanceTimersByTime(500);
    expect(root.querySelector("section")).toHaveClass("settings-found");

    revealSetting(root, ["Not here"]);
    vi.advanceTimersByTime(20_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
