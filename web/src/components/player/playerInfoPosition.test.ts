import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const popover = readFileSync("src/components/player/PlayerInfoPopover.css", "utf8");
const player = readFileSync("src/components/VideoPlayer.css", "utf8");

/** Works out a CSS length made of px, max() and calc() for one top inset. */
const px = (value: string, inset: number) =>
  Function(
    `"use strict"; return ${value
      .replace(/var\(--safe-area-top\)/g, String(inset))
      .replace(/var\(--density-scale\)/g, "1")
      .replace(/var\([^,()]+,\s*0px\)/g, "0")
      .replace(/px/g, "")
      .replace(/calc/g, "")
      .replace(/max/g, "Math.max")}`,
  )() as number;

const infoTops = [...popover.matchAll(/--player-info-top:\s*([^;]+);/g)].map((match) => match[1]);
const barTop = player.match(
  /\.player\.is-touch-player \.player-bar \{\s*padding:\s*(max\(calc\([^;]+?\), var\(--safe-area-top\)\))/,
)![1];
const buttonHeight = Number(
  player.match(/\.player\.is-touch-player \.player-info-button \{[^}]*\bheight: (\d+)px;/)![1],
);

describe("player details position", () => {
  // 24 is an Android status bar, 47 to 62 are iPhones with a notch or island.
  it.each([0, 20, 24, 32, 47, 59, 62])(
    "leaves Details and Close in sight below a %ipx status bar",
    (inset) => {
      expect(infoTops).toHaveLength(2);
      for (const top of infoTops) {
        expect(px(top, inset)).toBeGreaterThanOrEqual(px(barTop, inset) + buttonHeight);
      }
    },
  );
});
