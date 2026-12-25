import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/screens/Settings.css", "utf8");

it("lays the style card's Default badge out in the name row", () => {
  // Absolutely placed in the corner, it covered "Midnight Studio" on a
  // 320 px phone. In the wrapping name row it moves under a long name.
  const badge = css.match(/\.appearance-style-default\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(badge).not.toMatch(/position:\s*absolute/);
  const name = css.match(/\.appearance-style-name\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(name).toMatch(/display:\s*flex;/);
  expect(name).toMatch(/flex-wrap:\s*wrap;/);
});
