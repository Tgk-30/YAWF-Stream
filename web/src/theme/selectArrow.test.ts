import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const cssFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });

// "html select:not(.episode-season-select-input)": one class, two elements.
const SHARED = [1, 2];

function outranksShared(selector: string): boolean {
  const classes = selector.match(/\.[\w-]+|\[[^\]]+\]|(?<!:):(?!:|not|is|where)[\w-]+/g)?.length ?? 0;
  const elements = selector.match(/(?:^|[\s>+~(])[a-z][\w-]*/g)?.length ?? 0;
  return classes > SHARED[0] || (classes === SHARED[0] && elements >= SHARED[1]);
}

describe("drop-down arrow", () => {
  it("is not erased by a stronger rule's short background", () => {
    const erased: string[] = [];
    for (const file of cssFiles("src")) {
      const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/(?:^|;)\s*background\s*:/.test(body)) continue;
        for (const selector of selectors.split(",").map((part) => part.trim())) {
          if (/(?:^|[\s>+~])select(?![\w-])[^\s>+~]*$/.test(selector) && outranksShared(selector)) {
            erased.push(`${file}: ${selector}`);
          }
        }
      }
    }
    expect(erased).toEqual([]);
  });
});
