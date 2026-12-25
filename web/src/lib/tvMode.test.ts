import { describe, expect, it } from "vitest";
import { isPhoneRemoteRoute, isTVMode } from "./tvMode";
import { nextSpatialCandidate } from "./tvSpatialNavigation";

function candidate(left: number, top: number, width = 40, height = 40) {
  return {
    getBoundingClientRect: () =>
      ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect,
  };
}

describe("TV mode", () => {
  it("recognizes the dedicated routes without matching unrelated paths", () => {
    expect(
      isTVMode({ pathname: "/tv", search: "" } as Location),
    ).toBe(true);
    expect(
      isTVMode({ pathname: "/", search: "?tv=1" } as Location),
    ).toBe(true);
    expect(
      isTVMode({ pathname: "/television", search: "" } as Location),
    ).toBe(false);
    expect(
      isPhoneRemoteRoute({ pathname: "/remote/" } as Location),
    ).toBe(true);
    expect(
      isPhoneRemoteRoute({ pathname: "/remote-access" } as Location),
    ).toBe(false);
  });

  it("prefers the closest aligned control for D-pad movement", () => {
    const current = candidate(0, 0);
    const right = candidate(100, 0);
    const diagonal = candidate(60, 120);
    const left = candidate(-100, 0);
    expect(
      nextSpatialCandidate(current, [current, diagonal, right, left], "right"),
    ).toBe(right);
    expect(
      nextSpatialCandidate(current, [current, diagonal, right, left], "left"),
    ).toBe(left);
  });

  it("goes from a button on a card back to the card, not past it", () => {
    // Watchlist on TV: Remove sits in the poster's top right corner.
    const menu = candidate(20, 120, 130, 60);
    const search = candidate(230, 20, 390, 60);
    const card = candidate(230, 130, 210, 380);
    const remove = candidate(360, 140, 66, 66);
    const nextCard = candidate(480, 130, 210, 380);
    const all = [menu, search, card, remove, nextCard];

    expect(nextSpatialCandidate(remove, all, "left")).toBe(card);
    expect(nextSpatialCandidate(remove, all, "down")).toBe(card);
    expect(nextSpatialCandidate(remove, all, "right")).toBe(nextCard);
    expect(nextSpatialCandidate(remove, all, "up")).toBe(search);
    expect(nextSpatialCandidate(card, all, "left")).toBe(menu);
  });

  it("moves down from a small chip to the full-width row right below it", () => {
    // Detail on TV: quality chips sit at the left; the stream rows below span
    // the width, and a poster further down lines up with the chips.
    const chip = candidate(20, 100, 45, 40);
    const streamRow = candidate(0, 200, 900, 60);
    const posterBelow = candidate(20, 400, 170, 250);
    expect(nextSpatialCandidate(chip, [chip, posterBelow, streamRow], "down")).toBe(streamRow);
    expect(nextSpatialCandidate(streamRow, [chip, posterBelow, streamRow], "down")).toBe(posterBelow);
    expect(nextSpatialCandidate(streamRow, [chip, posterBelow, streamRow], "up")).toBe(chip);
  });

  it("does not skip a nearer row for an aligned control far below or above it", () => {
    // Settings > Playback on a TV, measured: the section's info button lines
    // up with the next section's info button 460px down, while the checkbox
    // rows between them sit further left. Aligned controls win sideways, but
    // up and down a whole row that is closer comes first (as on Android).
    const sectionInfo = candidate(449, 0, 24, 67);
    const dataSaver = candidate(236, 119, 22, 22);
    const dataSaverInfo = candidate(266, 111, 24, 67);
    const autoplay = candidate(236, 454, 22, 22);
    const autoplayInfo = candidate(266, 446, 24, 67);
    const nextSectionInfo = candidate(452, 529, 24, 67);
    const all = [sectionInfo, dataSaver, dataSaverInfo, autoplay, autoplayInfo, nextSectionInfo];
    expect(nextSpatialCandidate(sectionInfo, all, "down")).toBe(dataSaverInfo);
    expect(nextSpatialCandidate(nextSectionInfo, all, "up")).toBe(autoplayInfo);
    expect(nextSpatialCandidate(dataSaverInfo, all, "left")).toBe(dataSaver);
    // An aligned control still wins when the other one is not a whole row
    // closer: here the offset control reaches further down than the aligned one starts.
    const aligned = candidate(452, 120, 24, 67);
    const offsetTall = candidate(600, 100, 40, 100);
    expect(nextSpatialCandidate(sectionInfo, [sectionInfo, offsetTall, aligned], "down")).toBe(aligned);
  });

  it("moves down a two-column grid one row at a time", () => {
    // The same Settings page further down, measured: after the last checkbox
    // row come two columns of fields, each with an info button above it.
    const autoplayInfo = candidate(266, -156, 24, 67);
    const audioInfo = candidate(452, -73, 24, 67);
    const audio = candidate(236, 0, 326, 44);
    const speedInfo = candidate(789, -73, 24, 67);
    const speed = candidate(575, 0, 326, 44);
    const volumeInfo = candidate(378, 56, 24, 67);
    const volume = candidate(238, 131, 322, 44);
    const all = [autoplayInfo, audioInfo, audio, speedInfo, speed, volumeInfo, volume];
    expect(nextSpatialCandidate(autoplayInfo, all, "down")).toBe(audioInfo);
    expect(nextSpatialCandidate(audioInfo, all, "down")).toBe(audio);
    expect(nextSpatialCandidate(audio, all, "down")).toBe(volumeInfo);
    expect(nextSpatialCandidate(volumeInfo, all, "up")).toBe(audio);
    expect(nextSpatialCandidate(audio, all, "up")).toBe(audioInfo);
  });

  it("moves down to the next rail, not to the neighbour of a lifted focused card", () => {
    // A focused rail card lifts and scales up, so it sits higher than the
    // card beside it; Down must still leave the row.
    const focused = candidate(432, 128, 227, 414);
    const neighbour = candidate(685, 153, 175, 390);
    const nextRail = candidate(450, 620, 175, 390);
    expect(nextSpatialCandidate(focused, [focused, neighbour, nextRail], "down")).toBe(nextRail);
    expect(nextSpatialCandidate(focused, [focused, neighbour, nextRail], "right")).toBe(neighbour);
  });
});
