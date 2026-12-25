import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const block = (css: string, from: string) => {
  const start = css.indexOf(from);
  expect(start, from).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}" && (depth -= 1) === 0) return css.slice(start, i + 1);
  }
  throw new Error(`Unclosed block: ${from}`);
};

// Seen on iOS 27 in Safari and in a Home Screen app. None of this shows up in
// a desktop browser that only pretends to be a phone.
describe("iPhone and iPad Safari styles", () => {
  const theme = read("src/theme/theme.css");
  const app = read("src/App.css");

  it("gives form controls a size of their own, or Safari draws them at 11px", () => {
    expect(block(theme, ":where(button, input, select, textarea)")).toMatch(/font-size:\s*var\(--fs-meta\)/);
  });

  it("keeps text boxes at 16px or more, or Safari zooms the page into them", () => {
    const rule = block(theme, "@supports (-webkit-touch-callout: none)");
    expect(rule).toMatch(
      /input,\s*select,\s*textarea\s*\{\s*--safari-field-size:\s*max\(16px,\s*1rem\);\s*font-size:\s*var\(--safari-field-size\)\s*!important/,
    );
  });

  it("keeps text the same size sideways and clear of the camera cut-out", () => {
    expect(theme).toMatch(/-webkit-text-size-adjust:\s*100%/);
    for (const [file, screen] of [["LibraryScreens", "lib"], ["Search", "search"], ["Assistant", "assistant"]]) {
      expect(block(read(`src/screens/${file}.css`), `.${screen}-screen {`)).toMatch(
        /max\(var\(--sp-xl\), var\(--safe-area-right\)\)[^;]*max\(var\(--sp-xl\), var\(--safe-area-left\)\)/,
      );
    }
  });

  it("lets a Home Screen app use the whole screen", () => {
    const rule = block(app, "@supports (-webkit-touch-callout: none)");
    expect(rule).toMatch(/@media \(display-mode: standalone\)\s*\{\s*html\s*\{\s*min-height:\s*100lvh/);
  });

  it("keeps the iPad Home Screen app's sidebar and search row below the clock", () => {
    const rule = block(app, "@media (display-mode: standalone) {\n    @media (min-width: 951px)");
    expect(rule).toMatch(/\.nav-rail\s*\{\s*margin-top:\s*var\(--safe-area-top\)/);
    expect(rule).toMatch(/data-nav-position="bottom"\] \.nav-rail\s*\{\s*margin-top:\s*0/);
    expect(rule).toMatch(/\.global-search,\s*\.profile-menu,[^}]*margin-top:\s*var\(--sp-md\)/);
  });

  it("gives Safari a plain colour for the strips behind the clock and its toolbar", () => {
    const rule = block(app, "@media (display-mode: browser)");
    expect(rule).toMatch(/\.safari-edge\s*\{[^}]*position:\s*fixed;[^}]*height:\s*12px;[^}]*background:\s*var\(--bg-1\);[^}]*opacity:\s*0\.11/);
    expect(rule).toMatch(/:has\(> body > \.player-backdrop\) \.safari-edge\s*\{\s*background:\s*#000/);
    // A gradient would make Safari photograph the page and freeze it.
    expect(rule).not.toContain("gradient");
  });
});
