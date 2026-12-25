import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The skip link only appears when it has keyboard (or TV remote) focus, so a
// colour pair that blends together hides it from the people who need it.
const app = readFileSync("src/App.css", "utf8");
const theme = readFileSync("src/theme/theme.css", "utf8");

function block(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf("}", start));
}

function tokens(declaration: RegExp, body: string): string[] {
  const value = declaration.exec(body)?.[1] ?? "";
  return [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]);
}

describe("skip to content link", () => {
  const rule = block(app, ".skip-to-content");
  const colours = [
    ...tokens(/\n\s*color:\s*([^;]+);/, rule),
    ...tokens(/\n\s*background:\s*([^;]+);/, rule),
  ];

  it("takes its text and background from theme tokens", () => {
    expect(colours).toHaveLength(2);
  });

  it.each([":root", ':root[data-theme="aurora"]', ':root[data-theme="light"]', ':root[data-theme="sunset"]'])(
    "defines both colours in %s rather than falling back to a fixed one",
    (selector) => {
      const themeBlock = block(theme, selector);
      for (const name of colours) expect(themeBlock, `${selector} ${name}`).toContain(`${name}:`);
    },
  );
});
