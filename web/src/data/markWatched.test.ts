import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaPreview } from "../models/media";
import { DexieStore } from "../storage/DexieStore";
import { markWatched } from "./markWatched";

const show = { id: "s1", type: "series", title: "The Series" } as MediaPreview;
const film = { id: "m1", type: "movie", title: "The Film" } as MediaPreview;

describe("markWatched", () => {
  let db: DexieStore;

  beforeEach(() => {
    db = new DexieStore(`mark-watched-${Math.random()}`);
  });
  afterEach(async () => {
    await db.delete();
  });

  it("keeps a started movie resumable, in place, through both marks", async () => {
    await db.recordHistory({
      mediaId: "m1",
      preview: film,
      progressSeconds: 1200,
      durationSeconds: 6000,
      lastWatched: "2026-02-01T00:00:00.000Z",
      preferredAudioLang: "fra",
    });
    await markWatched(db, film, [null], true);
    expect(await db.getResume("m1", null)).toMatchObject({
      completed: true,
      progressSeconds: 1200,
      lastWatched: "2026-02-01T00:00:00.000Z",
      preferredAudioLang: "fra",
    });
    expect((await db.continueWatching()).map((row) => row.mediaId)).toEqual(["m1"]);
    await markWatched(db, film, [null], false);
    expect(await db.getResume("m1", null)).toMatchObject({
      completed: false,
      progressSeconds: 1200,
    });
  });

  it("marks an unstarted title without listing it, and clears it again", async () => {
    await markWatched(db, film, [null], true);
    expect(await db.getResume("m1", null)).toMatchObject({ completed: true });
    expect(await db.continueWatching()).toEqual([]);
    await markWatched(db, film, [null], false);
    expect(await db.getResume("m1", null)).toBeNull();
  });

  it("keeps only the started episode's position when a season is marked", async () => {
    await db.recordHistory({
      mediaId: "s1",
      episodeId: "s1e2",
      preview: show,
      progressSeconds: 300,
      durationSeconds: 1500,
    });
    const season = ["s1e1", "s1e2", "s1e3"];
    await markWatched(db, show, season, true);
    const rows = await db.listHistoryForMedia("s1");
    expect(rows.every((row) => row.completed)).toBe(true);
    expect(rows).toHaveLength(3);
    expect((await db.continueWatching()).map((row) => row.episodeId)).toEqual(["s1e2"]);
    await markWatched(db, show, season, false);
    expect((await db.listHistoryForMedia("s1")).map((row) => [row.episodeId, row.completed]))
      .toEqual([["s1e2", false]]);
  });
});
