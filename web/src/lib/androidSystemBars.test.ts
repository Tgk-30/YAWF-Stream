// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DARK_COVERS, installAndroidSystemBars } from "./androidSystemBars";

const root = document.documentElement;
const host = globalThis as Record<string, unknown>;
let postMessage: ReturnType<typeof vi.fn>;
let cleanup = () => {};

async function settle(): Promise<void> {
  // Mutation records arrive as microtasks, then the short check delay runs.
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(100);
}

function cover(className: string): HTMLElement {
  const element = document.createElement("div");
  element.className = className;
  document.body.append(element);
  return element;
}

const sent = () => postMessage.mock.calls.map(([message]) => message as string);

describe("Android system bar icons", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    postMessage = vi.fn();
    host.__YAWF_SYSTEM_BARS__ = { postMessage };
  });

  afterEach(() => {
    cleanup();
    cleanup = () => {};
    delete host.__YAWF_SYSTEM_BARS__;
    delete root.dataset.theme;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("does nothing where the app offers no bridge", () => {
    delete host.__YAWF_SYSTEM_BARS__;
    root.dataset.theme = "light";
    expect(() => installAndroidSystemBars()()).not.toThrow();
  });

  it("follows the theme as it changes", async () => {
    cleanup = installAndroidSystemBars();
    expect(sent()).toEqual(["dark"]);

    root.dataset.theme = "light";
    await settle();
    root.dataset.theme = "sunset";
    await settle();
    root.dataset.theme = "aurora";
    await settle();
    expect(sent()).toEqual(["dark", "light", "dark"]);
  });

  it("keeps white icons over a dark cover, however it appears", async () => {
    root.dataset.theme = "light";
    cleanup = installAndroidSystemBars();
    expect(sent()).toEqual(["light"]);

    const player = cover("player-backdrop");
    await settle();
    player.remove();
    await settle();
    // The filter panel stays mounted and only gains a class.
    const filters = cover("fs-scrim");
    await settle();
    expect(sent()).toEqual(["light", "dark", "light"]);
    filters.classList.add("is-open");
    await settle();
    expect(sent()).toEqual(["light", "dark", "light", "dark"]);
  });

  it("restores white icons before another page takes over", async () => {
    root.dataset.theme = "light";
    cleanup = installAndroidSystemBars();
    window.dispatchEvent(new Event("pagehide"));
    // Back from the page cache.
    window.dispatchEvent(new Event("pageshow"));
    cleanup();
    cleanup = () => {};
    expect(sent()).toEqual(["light", "dark", "light", "dark"]);

    root.dataset.theme = "sunset";
    root.dataset.theme = "light";
    await settle();
    expect(sent()).toHaveLength(4);
  });

  it("classifies every full-screen cover in the stylesheets", () => {
    const styles = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".css"))
      .map((path) => readFileSync(join("src", path), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))
      .join("\n");
    const covers = new Set<string>();
    for (const [, selectors, body] of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/position:\s*fixed/.test(body) || !/inset:\s*0\s*;/.test(body)) continue;
      for (const selector of selectors.split(",")) covers.add(selector.trim());
    }
    const dark = DARK_COVERS.map((selector) => selector.replace(".is-open", ""));
    const notDark = [
      // These use the theme's own background, so they are light with it.
      ".aurora-glow", ".episode-streams",
      // Only catches taps outside the menu.
      ".profile-menu-scrim",
      // Not part of the Android phone app: the TV app and the desktop player.
      ".tv-pairing-scrim", ".embed-player", ".embed-menu-scrim",
      // Dims the page from inside `.tour`.
      ".tour-scrim",
    ];

    // A variant of a dark cover, such as `.player-backdrop.playback-cover`, is found with it.
    const isDark = (cover: string) => dark.some((known) => cover === known || cover.startsWith(`${known}.`));
    expect([...covers].filter((cover) => !isDark(cover)).sort()).toEqual(notDark.sort());
    for (const selector of dark) expect(styles).toContain(`${selector} {`);
  });
});
