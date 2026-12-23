import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/screens/Detail.css", "utf8");

it("pins a strip under the Android status bar that takes no layout space", () => {
  const rule = css.match(/\.detail::before\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(rule).toMatch(/position:\s*sticky;/);
  expect(rule).toMatch(/top:\s*0;/);
  // Only the Android app reports this inset; it is 0px in browsers and PWAs.
  expect(rule).toMatch(/height:\s*var\(--native-safe-area-top\);/);
  expect(rule).toMatch(/margin-bottom:\s*calc\(-1 \* var\(--native-safe-area-top\)\);/);
  expect(rule).toMatch(/background:\s*var\(--bg-1\);/);
  expect(rule).toMatch(/pointer-events:\s*none;/);
});
