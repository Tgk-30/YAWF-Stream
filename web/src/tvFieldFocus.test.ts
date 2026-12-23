import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tvCss = readFileSync("src/components/TVMode.css", "utf8");

describe("TV text field focus ring", () => {
  // Search boxes are a rounded shell around a bare, transparent input. The TV
  // ring belongs on the shell; on the input it was a square box floating
  // inside the rounded field.
  it("rings the rounded field shell instead of the bare input", () => {
    const supports = tvCss.indexOf("@supports selector(:has(a))");
    expect(supports).toBeGreaterThanOrEqual(0);
    const block = tvCss.slice(supports);
    const shells = ":where(.field, .settings-search, .watchlist-search)";
    expect(block).toContain(`html[data-tv-mode="true"] ${shells}:has(input:focus-visible) {`);
    expect(block).toContain(`html[data-tv-mode="true"] ${shells} input:focus-visible {`);
    const shellRule = block.slice(block.indexOf(`${shells}:has(input:focus-visible) {`));
    expect(shellRule.slice(0, shellRule.indexOf("}"))).toContain("outline: 4px solid var(--accent);");
    const inputRule = block.slice(block.indexOf(`${shells} input:focus-visible {`));
    expect(inputRule.slice(0, inputRule.indexOf("}"))).toContain("outline: none;");
  });

  it("keeps the input's own ring where :has() is unsupported", () => {
    // Older Android TV WebViews drop the whole @supports block and keep the
    // general TV ring, so a focused field never shows no ring at all.
    const general = tvCss.indexOf('html[data-tv-mode="true"] :where(button, a, input, select, summary, [tabindex]):focus-visible {');
    expect(general).toBeGreaterThanOrEqual(0);
    expect(general).toBeLessThan(tvCss.indexOf("@supports selector(:has(a))"));
  });

  it("rings no page, and every slider, in full", () => {
    // Focus rests on the page after a move to another section. A ring around
    // it showed as a stray line down the side of the screen.
    const page = tvCss.indexOf('html[data-tv-mode="true"] :is(.app-content, .route-frame):focus-visible {');
    expect(page).toBeGreaterThanOrEqual(0);
    expect(tvCss.slice(page, tvCss.indexOf("}", page))).toContain("outline: none;");
    // Settings removed the outline from its sliders with a rule as strong as
    // the TV ring, loaded later, so a focused slider looked like any other.
    const settingsCss = readFileSync("src/screens/Settings.css", "utf8");
    expect(settingsCss).not.toMatch(/\.settings-field input\[type="range"\],/);
    expect(settingsCss).toMatch(/\.settings-field :where\(input\[type="range"\]\):focus-visible \{\s*outline: 2px solid/);
  });

  it("lets a title page's close button scroll away with the page", () => {
    // Pinned, it came to rest over the heading of whichever row was focused.
    expect(tvCss).toMatch(
      /html\[data-tv-mode="true"\] \.detail-sticky-chrome \{\s*position: relative;/,
    );
  });

  it("draws one ring on a focused card, not a second inside it on the poster", () => {
    // The TV ring outranks the card's own outline: none, so the card keeps it.
    const rule = 'html[data-tv-mode="true"] .media-card:focus-visible .media-card-poster {';
    const at = tvCss.indexOf(rule);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(tvCss.slice(at, tvCss.indexOf("}", at))).toContain("outline: none;");
  });

  it("leaves room for the ring at the start of a rail, inside every clip", () => {
    const at = tvCss.indexOf('html[data-tv-mode="true"] .rail-scroll,\nhtml[data-tv-mode="true"] .discover-body > .rail {');
    expect(at).toBeGreaterThanOrEqual(0);
    const rule = tvCss.slice(at, tvCss.indexOf("}", at));
    expect(rule).toContain("padding-left: var(--sp-xl);");
    expect(rule).toContain("margin-left: calc(-1 * var(--sp-xl));");
    // Discover's rails use content-visibility, which clips like the scroller.
    const discoverCss = readFileSync("src/screens/Discover.css", "utf8");
    expect(discoverCss).toMatch(/\.discover-body > \.rail \{\s*content-visibility: auto;/);
    expect(tvCss).toContain("scroll-padding-left: calc(var(--sp-xl) + var(--sp-md));");
  });

  it("keeps Continue Watching's first card ring clear of its track's edge", () => {
    const at = tvCss.indexOf('html[data-tv-mode="true"] .cw-track {');
    expect(at).toBeGreaterThanOrEqual(0);
    const rule = tvCss.slice(at, tvCss.indexOf("}", at));
    expect(rule).toContain("padding: calc(var(--sp-sm) + 10px * var(--density-scale));");
    expect(rule).toContain("margin: calc(-1 * (var(--sp-sm) + 10px * var(--density-scale)));");
    // Mandatory snapping would otherwise scroll that room away.
    expect(rule).toContain("scroll-padding-inline: calc(var(--sp-sm) + 10px * var(--density-scale));");
    const cwCss = readFileSync("src/components/ContinueWatchingRail.css", "utf8");
    const track = cwCss.slice(cwCss.indexOf(".cw-track {"), cwCss.indexOf("}", cwCss.indexOf(".cw-track {")));
    expect(track).toContain("scroll-snap-type: x mandatory;");
    expect(track).toContain("scroll-padding-inline: var(--sp-sm);");
  });

  it("spaces poster rows and scrolls a focused control with room for its ring", () => {
    const grid = tvCss.indexOf('html[data-tv-mode="true"] :where(.media-grid, .browse-grid, .search-skel-grid) {');
    expect(grid).toBeGreaterThanOrEqual(0);
    expect(tvCss.slice(grid, tvCss.indexOf("}", grid))).toContain("row-gap: calc(44px * var(--density-scale));");
    expect(tvCss.slice(grid, tvCss.indexOf("}", grid))).toContain("padding-top: calc(32px * var(--density-scale));");
    const margin = tvCss.indexOf('html[data-tv-mode="true"] :where(button, a, input, select, summary, [tabindex]) {\n  scroll-margin-block');
    expect(margin).toBeGreaterThanOrEqual(0);
    // Block only: an inline margin would move every snapped rail.
    expect(tvCss.slice(margin, tvCss.indexOf("}", margin))).not.toContain("scroll-margin:");
  });
});
