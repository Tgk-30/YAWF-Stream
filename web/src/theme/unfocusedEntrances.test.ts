import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const cssFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });

/** Parts of a surface that theme.css or the hero already settles as a whole. */
const INSIDE = new Map([
  ["cmdk-panel", "cmdk-scrim"],
  ["detail-analysis-in", "detail"],
  ["detail-analysis-fade-in", "detail"],
  ["detail-hero-content", "detail"],
  ["welcome-card", "welcome-scrim"],
  ["welcome-step-forward", "welcome-scrim"],
  ["welcome-step-backward", "welcome-scrim"],
  ["player-pause-screen", "player-backdrop"],
  ["player-pause-content", "player-backdrop"],
]);

describe("animations in a window that is not in front", () => {
  it("leave nothing invisible: every entrance that starts hidden is settled", () => {
    // theme.css pauses all animations there. A paused entrance stays on its
    // first frame, so the profile menu opened without anything to see.
    const css = cssFiles("src")
      .map((file) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))
      .join("\n");
    const hidden = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)]
      .filter(([, , frames]) => /(?:from|(?<!\d)0%)[^{]*\{[^{}]*opacity:\s*0(?![.\d])/.test(frames))
      .map(([, name]) => name);
    expect(hidden.length).toBeGreaterThan(10);

    const settled = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector, body]) => selector.includes("[data-unfocused]") && /animation:\s*none/.test(body))
      .map(([, selector]) => selector)
      .join("\n");
    const missing: string[] = [];
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const animation = /(?:^|;)\s*animation\s*:([^;]+)/.exec(body)?.[1] ?? "";
      if (animation.includes("infinite") || !hidden.some((name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(animation))) continue;
      for (const selector of selectors.split(",")) {
        const name = selector.trim().match(/\.([\w-]+)$/)?.[1] ?? selector.trim();
        const surface = INSIDE.get(name) ?? name;
        if (!new RegExp(`\\.${surface}(?![\\w-])`).test(settled)) missing.push(selector.trim());
      }
    }
    expect(missing).toEqual([]);
  });
});
