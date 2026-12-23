import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/components/VideoPlayer.css", "utf8");

it("wraps long subtitle lines that the player positions itself", () => {
  // captionLayout turns snapToLines off; Chromium then does not wrap a cue
  // unless ::cue sets white-space. Checked in Chromium 145 and WebView 91.
  const rule = css.match(/\.player-video::cue\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(rule).toMatch(/(?:^|;)\s*(?:\/\*[\s\S]*?\*\/\s*)*white-space:\s*pre-line;/);
});
