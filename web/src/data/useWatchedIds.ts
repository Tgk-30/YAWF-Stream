// useWatchedIds - one batched read of the set of fully-watched media ids from
// watch history, for the poster check badge on library surfaces. A single query
// per screen (never per card); re-runs when `refreshKey` changes so a fresh
// completion shows up without a reload. Degrades to an empty set on any failure.

import { useEffect, useState } from "react";
import { getStore } from "../storage";
import { useQuietRetry } from "../lib/useRetryWhenServerReturns";
import type { WatchHistoryRecord } from "../storage/models";
import {
  watchedEpisodeIdsForMedia,
  watchedMediaIds,
  watchedStateForRecord,
} from "./watchedState";

const EMPTY: ReadonlySet<string> = new Set<string>();

export function useWatchedIds(refreshKey: unknown = 0): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(EMPTY);
  const [round, missed] = useQuietRetry();
  useEffect(() => {
    let cancelled = false;
    void getStore()
      .listHistory()
      .then((records) => {
        if (!cancelled) setIds(watchedMediaIds(records));
      })
      .catch(() => {
        if (cancelled) return;
        setIds(EMPTY);
        missed();
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey, round, missed]);
  return ids;
}

interface DetailWatchedState {
  /** Fully completed episode rows for this exact series. */
  episodeIds: ReadonlySet<string>;
  /** The completed movie row for this exact title. */
  movieWatched: boolean;
  /** The title's own history rows, finished ones included. Continue Watching
   * drops a title once it is finished, so this is where its remembered audio
   * and subtitle choices are still found when it is watched again. */
  records: readonly WatchHistoryRecord[];
}

const NO_RECORDS: readonly WatchHistoryRecord[] = [];

const EMPTY_DETAIL: DetailWatchedState = {
  episodeIds: EMPTY,
  movieWatched: false,
  records: NO_RECORDS,
};

/** Detail-local watched state. Movies use an exact keyed lookup. Series use a
 * complete per-media history query so global history caps cannot hide older
 * completed episodes. */
export function useDetailWatchedState(
  mediaId: string | null | undefined,
  mediaType: "movie" | "series" | null | undefined,
  refreshKey: unknown = 0,
): DetailWatchedState {
  const [state, setState] = useState<DetailWatchedState>(EMPTY_DETAIL);
  const [round, missed] = useQuietRetry();

  useEffect(() => {
    if (mediaId == null || mediaType == null) {
      setState(EMPTY_DETAIL);
      return;
    }
    let cancelled = false;
    setState(EMPTY_DETAIL);
    const store = getStore();
    const load =
      mediaType === "movie"
        ? store.getResume(mediaId, null).then((movieRecord) => ({
            episodeIds: EMPTY,
            movieWatched: watchedStateForRecord(movieRecord) === "watched",
            records: movieRecord != null ? [movieRecord] : NO_RECORDS,
          }))
        : store.listHistoryForMedia(mediaId).then((records) => ({
            episodeIds: watchedEpisodeIdsForMedia(records, mediaId),
            movieWatched: false,
            records: records.filter((record) => record.mediaId === mediaId),
          }));
    void load
      .then((next) => {
        if (cancelled) return;
        setState(next);
      })
      .catch(() => {
        if (cancelled) return;
        setState(EMPTY_DETAIL);
        missed();
      });
    return () => {
      cancelled = true;
    };
  }, [mediaId, mediaType, refreshKey, round, missed]);

  return state;
}
