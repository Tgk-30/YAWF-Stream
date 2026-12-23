// Marks a movie or episodes watched or unwatched by hand.
//
// One history row holds both the resume position and the watched flag. A row
// with a real resume point keeps its position and place in Continue Watching;
// only the flag changes. The player itself only sets the flag at 95% or later,
// so a watched row with a resume point always comes from here.

import type { MediaPreview } from "../models/media";
import { hasResumePoint, type WatchHistoryRecord } from "../storage/models";
import type { Store } from "../storage/types";

type HistoryStore = Pick<
  Store,
  "getResume" | "listHistoryForMedia" | "recordHistory" | "deleteHistory"
>;

/** `episodeIds` is `[null]` for a movie. */
export async function markWatched(
  store: HistoryStore,
  item: MediaPreview,
  episodeIds: readonly (string | null)[],
  watched: boolean,
): Promise<void> {
  if (episodeIds.length === 0) return;
  const rows =
    episodeIds.length === 1
      ? [await store.getResume(item.id, episodeIds[0])]
      : await store.listHistoryForMedia(item.id);
  const resumes = new Map(
    rows
      .filter((row): row is WatchHistoryRecord => row != null && hasResumePoint(row))
      .map((row) => [row.episodeId ?? null, row]),
  );
  await Promise.all(
    episodeIds.map((episodeId): Promise<unknown> => {
      const resume = resumes.get(episodeId);
      if (resume != null) {
        return store.recordHistory({
          mediaId: item.id,
          episodeId,
          progressSeconds: resume.progressSeconds,
          durationSeconds: resume.durationSeconds,
          completed: watched,
          // Marking is not watching: keep the title's place in the row.
          lastWatched: resume.lastWatched,
          streamQuality: resume.streamQuality,
          preview: item,
        });
      }
      return watched
        ? store.recordHistory({
            mediaId: item.id,
            episodeId,
            progressSeconds: 1,
            durationSeconds: 1,
            completed: true,
            preview: item,
          })
        : store.deleteHistory(item.id, episodeId);
    }),
  );
}
