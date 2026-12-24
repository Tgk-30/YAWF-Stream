import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Contract: on TV a focused rail card lifts to the rail's top edge and the
// focus outline (4px + 5px offset) sits outside it. The rail clips vertically,
// so TV mode must add room above it without changing the rows' spacing.
const css = readFileSync("src/components/TVMode.css", "utf8");
const rail = readFileSync("src/components/Rail.css", "utf8");
const px = (rule: string, property: string) =>
  Number(new RegExp(`${property}:\\s*calc\\((-?\\d+)px \\* var\\(--density-scale\\)\\)`).exec(rule)?.[1]);

describe("TV rail focus ring", () => {
  const tv = /html\[data-tv-mode="true"\] \.rail-scroll \{([^}]*)\}/.exec(css)?.[1] ?? "";
  const base = /\n\.rail-scroll \{([^}]*)\}/.exec(rail)?.[1] ?? "";
  const basePadding = Number(/padding: calc\((\d+)px \* var\(--density-scale\)\)/.exec(base)?.[1]);
  const baseMargin = Number(/margin: calc\((-?\d+)px \* var\(--density-scale\)\)/.exec(base)?.[1]);

  it("leaves room above a lifted card for the whole outline", () => {
    expect(tv).not.toBe("");
    expect(px(tv, "padding-top") - basePadding).toBeGreaterThanOrEqual(9);
  });

  it("keeps the rows' vertical spacing", () => {
    expect(px(tv, "padding-top") + px(tv, "margin-top")).toBe(basePadding + baseMargin);
  });
});

// The collapsed side menu holds square buttons as large as the remote needs.
// The menu clips, so it must be at least as wide as a button and its padding.
describe("TV collapsed menu", () => {
  const nav = readFileSync("src/components/NavRail.css", "utf8");
  const tablet = nav.slice(nav.indexOf("@media (min-width: 700px) and (max-width: 1199px)"));
  const padding = Number(/padding: [^;]*calc\((\d+)px \* var\(--density-scale\)\) max/.exec(tablet)?.[1]);
  const button = /:where\(button:not\(\.btn\)\),[^}]*min-width: ([\d.]+)rem/.exec(css)?.[1];
  const width = /html\[data-tv-mode="true"\]\[data-nav-collapsed="true"\] \.app \{\s*--nav-rail-width: calc\(([\d.]+)rem \+ (\d+)px \* var\(--density-scale\) \+ (\d+)px\)/.exec(css);

  it("is as wide as its buttons with their padding and border", () => {
    expect(padding).toBe(10);
    expect(width?.slice(1)).toEqual([button, String(2 * padding), "2"]);
  });

  it("leaves room beside a button for the whole ring", () => {
    expect(padding + 1).toBeGreaterThanOrEqual(9);
  });
});
