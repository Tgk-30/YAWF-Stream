import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/screens/Settings.css", "utf8");

it("keeps the Experience tier options on one row on phones", () => {
  // The phone rule switches segmented controls to auto-fit rows. Inside the
  // fit-content Experience wrapper that leaves one column, so this more
  // specific rule must restore a single row of columns.
  const rule = css.match(/\.settings-experience \.settings-segmented\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(rule).toMatch(/grid-auto-flow:\s*column;/);
  expect(rule).toMatch(/grid-template-columns:\s*none;/);
});
