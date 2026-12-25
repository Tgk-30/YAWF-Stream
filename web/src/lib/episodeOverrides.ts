// The episode a viewer last picked for each series, kept in localStorage so a
// title reopens on that episode. Detail reads and writes it; the release
// calendar writes it so choosing an episode opens that episode's season.

export type EpisodeSelection = { season: number; episode: number };

export const EPISODE_OVERRIDES_KEY = "ds_episode_overrides";

/** Most recent picks kept; older series fall back to their default episode. */
const MAX_OVERRIDES = 80;

export function loadEpisodeOverrides(): Record<string, EpisodeSelection> {
  try {
    const raw = globalThis.localStorage?.getItem(EPISODE_OVERRIDES_KEY);
    if (raw == null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== "object") return {};
    // Keep only well-formed entries so poisoned storage can't crash Detail.
    const out: Record<string, EpisodeSelection> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const sel = v as { season?: unknown; episode?: unknown };
      if (
        typeof sel?.season === "number" &&
        Number.isInteger(sel.season) &&
        sel.season >= 1 &&
        typeof sel?.episode === "number" &&
        Number.isInteger(sel.episode) &&
        sel.episode >= 1
      ) {
        out[k] = { season: sel.season, episode: sel.episode };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Add `next` for `id`, keep the newest entries, persist, and return the map. */
export function withEpisodeOverride(
  current: Record<string, EpisodeSelection>,
  id: string,
  next: EpisodeSelection,
): Record<string, EpisodeSelection> {
  const merged = { ...current, [id]: next };
  // String-key insertion order is spec-guaranteed (media ids are "tmdb-…" or
  // "tt…", never integer-like, so no numeric reordering), so slicing keeps
  // the most recent picks.
  const keys = Object.keys(merged);
  const bounded =
    keys.length > MAX_OVERRIDES
      ? Object.fromEntries(keys.slice(-MAX_OVERRIDES).map((k) => [k, merged[k]!]))
      : merged;
  try {
    globalThis.localStorage?.setItem(EPISODE_OVERRIDES_KEY, JSON.stringify(bounded));
  } catch {
    // private mode - session-only is fine
  }
  return bounded;
}

/** Remember `next` as the episode `id` opens on next time. */
export function rememberEpisodeSelection(id: string, next: EpisodeSelection): void {
  withEpisodeOverride(loadEpisodeOverrides(), id, next);
}
