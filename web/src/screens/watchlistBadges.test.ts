import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const libraryCss = readFileSync("src/screens/LibraryScreens.css", "utf8");
const tvCss = readFileSync("src/components/TVMode.css", "utf8");
const cardCss = readFileSync("src/components/MediaCard.css", "utf8");

function rule(css: string, selector: string, from = 0): string {
  const start = css.indexOf(`${selector} {`, from);
  expect(start, `missing ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

function px(block: string, property: string): number {
  const match = new RegExp(`\\n\\s*${property}: (\\d+)px;`).exec(block);
  expect(match, `missing ${property}`).not.toBeNull();
  return Number(match?.[1]);
}

// The check is placed from the poster's edge. The remove button is placed from
// the card around it, which adds one step of padding.
function removeRight(): number {
  const match = /\n\s*right: calc\(var\(--sp-sm\) \+ (\d+)px\);/.exec(rule(libraryCss, ".lib-remove"));
  expect(match).not.toBeNull();
  expect(rule(cardCss, ".media-card")).toMatch(/\n\s*padding: var\(--sp-sm\)/);
  return Number(match?.[1]);
}

// A watched title in Watchlist shows a check in the card's top-right corner,
// where the remove button also sits. On phones, tablets and the TV the remove
// button is always shown and is larger, so it covered the check entirely.
describe("Watchlist card corner", () => {
  it("keeps the watched check beside the remove button on desktop", () => {
    const remove = rule(libraryCss, ".lib-remove");
    const badge = rule(libraryCss, ".lib-removable .media-card-watched");
    expect(px(badge, "right")).toBeGreaterThan(removeRight() + px(remove, "width"));
    // Other grids keep the usual corner.
    expect(px(rule(cardCss, ".media-card-watched"), "right")).toBe(7);
  });

  it("keeps the remove button above the card that lifts under the mouse", () => {
    const layer = (block: string) => Number(/z-index: (\d+);/.exec(block)?.[1]);
    expect(layer(rule(libraryCss, ".lib-remove"))).toBeGreaterThan(layer(rule(cardCss, "  .media-card:hover")));
  });

  it("keeps it beside the larger always-shown button on touch screens", () => {
    const media = libraryCss.indexOf("@media (hover: none), (any-pointer: coarse) {");
    expect(media).toBeGreaterThanOrEqual(0);
    const remove = rule(libraryCss, "  .lib-remove", media);
    const badge = rule(libraryCss, "  .lib-removable .media-card-watched", media);
    expect(px(badge, "right")).toBeGreaterThan(removeRight() + px(remove, "width"));
  });

  it("keeps it beside the TV's remove button", () => {
    expect(rule(tvCss, 'html[data-tv-mode="true"] :is(.wli-close, .detail-back, .lib-remove)')).toContain(
      "width: 3.25rem;",
    );
    expect(rule(tvCss, 'html[data-tv-mode="true"] .lib-removable .media-card-watched')).toContain(
      "right: calc(6px + 3.25rem + 6px);",
    );
    expect(removeRight()).toBeLessThanOrEqual(6);
  });
});
