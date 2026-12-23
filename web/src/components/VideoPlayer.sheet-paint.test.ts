import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/components/VideoPlayer.css", "utf8");

it("drops the lit-glass highlight from the player's scrolling sheets", () => {
  // Android 11's WebView left the sticky Playback settings title and Close
  // button unpainted while this masked layer covered the sheet.
  const rule = css.match(
    /\.player-options-menu\.glass-lit::after,\s*\.captions-menu\.glass-lit::after\s*\{([^}]*)\}/,
  )?.[1] ?? "";
  expect(rule).toMatch(/display:\s*none;/);
});
