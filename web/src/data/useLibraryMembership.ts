// Whether a title is saved to Library (the `favorites` list), and a toggle
// that saves it to Library's top level or removes every saved copy. This is
// the title page's "Add Library" action from the Swift edition; without it
// nothing in the app could put a title into Library.

import { useCallback, useEffect, useRef, useState } from "react";
import { getStore } from "../storage";
import { useQuietRetry } from "../lib/useRetryWhenServerReturns";
import { withoutSearchContinuation, type MediaPreview } from "../models/media";

export interface LibraryMembership {
  /** null until the saved list has loaded for this title. */
  inLibrary: boolean | null;
  /** A save or removal is in flight. */
  pending: boolean;
  toggle: () => void;
}

interface Loaded {
  mediaId: string;
  /** Every saved copy of the title: it can sit in several folders. */
  entryIds: string[];
}

export function useLibraryMembership(
  item: MediaPreview | null | undefined,
): LibraryMembership {
  const mediaId = item?.id ?? null;
  const itemRef = useRef(item);
  itemRef.current = item;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [version, setVersion] = useState(0);
  const [round, missed] = useQuietRetry();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  useEffect(() => {
    if (mediaId == null) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => getStore().listLibrary("favorites"))
      .then(
        (entries) => {
          if (cancelled) return;
          setLoaded({
            mediaId,
            entryIds: entries.filter((entry) => entry.mediaId === mediaId).map((entry) => entry.id),
          });
        },
        () => {
          // Leave it unknown; the action stays unavailable rather than guessing.
          if (!cancelled) missed();
        },
      );
    return () => {
      cancelled = true;
    };
  }, [mediaId, version, round, missed]);

  const current = loaded != null && loaded.mediaId === mediaId ? loaded : null;
  const inLibrary = current == null ? null : current.entryIds.length > 0;

  const toggle = useCallback(() => {
    const target = itemRef.current;
    if (target == null || current == null || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    const store = getStore();
    const write =
      current.entryIds.length > 0
        ? current.entryIds.reduce<Promise<void>>(
            (chain, id) => chain.then(() => store.removeFromLibrary(id)),
            Promise.resolve(),
          )
        : store
            .addToLibrary({
              mediaId: target.id,
              listType: "favorites",
              folderId: null,
              preview: withoutSearchContinuation(target),
            })
            .then(() => undefined);
    void write
      .catch(() => {
        // The reload below shows what was actually saved.
      })
      .finally(() => {
        pendingRef.current = false;
        setPending(false);
        setVersion((value) => value + 1);
      });
  }, [current]);

  return { inLibrary, pending, toggle };
}
