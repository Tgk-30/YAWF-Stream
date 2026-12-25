import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("modal surface legibility", () => {
  it.each([
    ["CommandPalette", "cmdk-panel"],
    ["FirstRunWizard", "first-run-card"],
  ])("backs the %s tint with an opaque theme surface", (component, selector) => {
    const css = readFileSync(new URL(`./${component}.css`, import.meta.url), "utf8");
    const panelRule = css.match(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`, "s"))?.[1] ?? "";
    const backgrounds = [...panelRule.matchAll(/^\s*background:\s*([^;]+);/gm)]
      .map(([, value]) => value.replace(/\s+/g, " ").trim());

    expect(backgrounds).toEqual([
      "linear-gradient(var(--glass-tint-hero), var(--glass-tint-hero)), var(--bg-2, rgb(12, 13, 18))",
    ]);
  });

  it("gives the cards that lie over a film a dark ground of their own", () => {
    const css = readFileSync(new URL("./VideoPlayer.css", import.meta.url), "utf8");
    for (const card of [".player-upnext.glass-raised", ".scrub-tooltip.glass-raised"]) {
      const rule = css.slice(css.indexOf(card)).match(/\{([^}]*)\}/s)?.[1] ?? "";
      expect(css, card).toContain(card);
      expect(rule, card).toMatch(/background:\s*rgba\(10, 12, 20, 0\.9\d\)/);
      expect(rule, card).toMatch(/backdrop-filter:\s*none/);
    }
  });

  it("gives every button of the touch player a dark ground of its own", () => {
    const css = readFileSync(new URL("./VideoPlayer.css", import.meta.url), "utf8");
    const [, selectors = "", body = ""] =
      css.match(/((?:^\.player[^{}\n]*,\n)+^\.player[^{}\n]*) \{\n([^}]*rgba\(18, 21, 33, 0\.88\)[^}]*)\}/m) ?? [];
    expect(body).toMatch(/color:\s*#fff/);
    // Two classes each, or `.player-osd .chip` would win over them.
    for (const button of [
      ".player.is-touch-player .player-close",
      ".player.is-touch-player .player-info-button",
      ".player-touch-osd .player-touch-display",
      ".player-touch-osd .player-touch-more",
      ".player-touch-actions .chip",
    ]) expect(selectors.split(",\n"), button).toContain(button);
  });

  it("keeps that dark ground while a player button is pointed at or switched on", () => {
    const css = readFileSync(new URL("./VideoPlayer.css", import.meta.url), "utf8");
    expect(css).toMatch(/^\.player \{[^}]*--player-ground:\s*rgba\(10, 12, 20, 0\.7\d*\)/ms);
    // The ground lies under the two buttons at the top, and under each group below.
    for (const part of [".player-info-button", ".player-info-button:hover", ".player-osd-group"]) {
      const start = css.indexOf(`\n${part} {`);
      expect(start, part).toBeGreaterThan(-1);
      expect(css.slice(start, css.indexOf("}", start)), part).toMatch(/background:[^;]*var\(--player-ground\);/);
    }
    // So every button of the bottom row has to be in a group.
    const player = readFileSync(new URL("./VideoPlayer.tsx", import.meta.url), "utf8");
    const row = player.slice(player.indexOf('className="player-osd-row"'));
    expect(row).toMatch(/^[^>]*>\s*<div className="player-osd-group /);
    expect(player.match(/className="player-osd-group /g)).toHaveLength(3);
  });

  it("puts a dark ground under every see-through button of the desktop player", () => {
    const css = readFileSync(new URL("./EmbeddedPlayer.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.embed-player \{[^}]*--embed-ground:\s*rgba\(10, 12, 20, 0\.6\d*\)/s);
    // Under the buttons at the top, and under each group below.
    for (const part of [
      ".embed-top .embed-icon-btn",
      ".embed-top .embed-icon-btn:hover",
      ".embed-buttons-center,\n.embed-buttons-right,\n.embed-volume",
    ]) {
      const start = css.indexOf(`\n${part} {`);
      expect(start, part).toBeGreaterThan(-1);
      expect(css.slice(start, css.indexOf("}", start)), part).toMatch(/background:[^;]*var\(--embed-ground\);/);
    }
  });

  it("draws an empty checkbox in Settings with a text color, not the faint panel border", () => {
    const css = readFileSync(new URL("../screens/Settings.css", import.meta.url), "utf8");
    const box = css.match(/\.settings-toggle-row input\[type="checkbox"\],\n[^{]*\{([^}]*)\}/)?.[1] ?? "";
    expect(box).toMatch(/border:\s*1px solid var\(--text-tertiary\)/);
  });
});
