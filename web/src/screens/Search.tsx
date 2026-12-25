// Search screen - fully wired (mirrors the native Search).
//
// A query field + a movie/tv/all type filter. Submitting (or arriving from the
// global search field via the store's pendingSearch) runs TMDBService.search and
// renders the results as a MediaCard grid that opens Detail. The idle state shows
// what is trending now. Bundled samples stand in only when there is no TMDB key and
// no server. TMDBService is read-only.

import { useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../store/AppStore";
import type { MediaPreview, MediaType } from "../models/media";
import { loadDiscoverFixtures } from "../data/fixtures";
import { MediaGrid } from "../components/MediaGrid";
import { GenreCatalogGrid } from "../components/GenreCatalogGrid";
import { EmptyState } from "../components/EmptyState";
import { Icon } from "../components/Icon";
import { MoodStrip } from "../components/MoodStrip";
import { Rail } from "../components/Rail";
import { searchServerMedia, curateServerAI } from "../lib/serverApi";
import { isServerMode } from "../lib/serverMode";
import { useAttentionParked } from "../lib/attention";
import {
  emptyBrowseFilters,
  loadBrowsePage,
  loadServerBrowsePage,
  type BrowseFilters,
} from "../data/browse";
import { resolveAIRecommendation } from "../data/aiRecommendations";
import { SortOption } from "../services/metadata/types";
import type { TMDBService } from "../services/metadata/TMDBService";
import { recordDiagnostic } from "../lib/diagnostics";
import { useRetryWhenServerReturns } from "../lib/useRetryWhenServerReturns";
import "./Search.css";

type TypeFilter = "all" | "movie" | "series";

/** Map a natural-language vibe to TMDB genre/year filters - the fallback when no
 * AI provider is configured (relocated here with "Describe a vibe" from Discover). */
function moodBrowseFilters(vibe: string): BrowseFilters {
  const text = vibe.toLowerCase();
  const filters = emptyBrowseFilters();
  const genres = new Set<number>();

  if (/mystery|mysteries|detective|whodunit|noir/.test(text)) genres.add(9648);
  if (/thriller|tense|slow-burn|psychological|suspense/.test(text)) genres.add(53);
  if (/sci-fi|science fiction|space|future|mind-bending|mind bending/.test(text)) {
    genres.add(878);
  }
  if (/road|trip|adventure|quest/.test(text)) genres.add(12);
  if (/feel-good|feel good|comfort|cozy|funny|comedy/.test(text)) genres.add(35);
  if (/animated|animation/.test(text)) genres.add(16);
  if (/family|kids/.test(text)) genres.add(10751);

  filters.genreIds = [...genres];
  if (/2010s|from the 2010s/.test(text)) {
    filters.yearGTE = 2010;
    filters.yearLTE = 2019;
  }
  if (/classic|older|90s|1990s/.test(text)) {
    filters.yearLTE = /90s|1990s/.test(text) ? 1999 : 1989;
  }
  if (/best|great|top|acclaimed|mind-bending|mind bending/.test(text)) {
    filters.minRating = 7;
    filters.sortBy = SortOption.ratingDesc;
  }

  return filters;
}

const FILTERS: { id: TypeFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "movie", label: "Movies" },
  { id: "series", label: "TV" },
];

type SortKey = "relevance" | "rating" | "year";
const SORTS: { id: SortKey; label: string }[] = [
  { id: "relevance", label: "Relevance" },
  { id: "rating", label: "Top rated" },
  { id: "year", label: "Newest" },
];

interface Starters {
  movie: MediaPreview[];
  series: MediaPreview[];
  /** What did not load, while the other list did. */
  missing?: "movie" | "series";
}

/** Bundled samples, for a device with neither a TMDB key nor a server. */
function sampleStarters(): Starters {
  const f = loadDiscoverFixtures();
  return { movie: f.trendingMovies, series: f.trendingTV };
}

/** The titles under the search field: what is trending now, or the samples.
 * `starters` is null while they load, `failed` says whether the list a filter
 * shows is one that did not load. */
function useStarters(tmdb: TMDBService | null, serverMode: boolean) {
  const live = serverMode || tmdb != null;
  const [starters, setStarters] = useState<Starters | null>(() => (live ? null : sampleStarters()));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setFailed(false);
    if (!live) {
      setStarters(sampleStarters());
      return;
    }
    setStarters(null);
    let current = true;
    const load = (type: MediaType) => {
      const context = { kind: "category", type, category: "trending" } as const;
      return serverMode ? loadServerBrowsePage(context, 1) : loadBrowsePage(tmdb!, context, 1);
    };
    void Promise.allSettled([load("movie"), load("series")]).then(([movie, series]) => {
      if (!current) return;
      if (movie.status === "rejected" && series.status === "rejected") {
        recordDiagnostic("catalog", "search.trending_failed", "warning", String(movie.reason));
        setFailed(true);
        return;
      }
      setStarters({
        movie: movie.status === "fulfilled" ? movie.value.items : [],
        series: series.status === "fulfilled" ? series.value.items : [],
        missing: movie.status === "rejected" ? "movie" : series.status === "rejected" ? "series" : undefined,
      });
    });
    return () => {
      current = false;
    };
  }, [live, serverMode, tmdb, attempt]);

  return {
    starters,
    failed: (filter: MediaType | "all") => failed || (filter !== "all" && starters?.missing === filter),
    incomplete: failed || starters?.missing != null,
    retry: () => setAttempt((n) => n + 1),
  };
}

/**
 * Poster-grid skeleton shown while a search is in flight. Mirrors the
 * `.media-grid` results container (same columns/gap) with 2:3 shimmer tiles so
 * real results swap in with no layout shift. Self-contained - not shared.
 */
function SearchSkeleton({ label = "Searching" }: { label?: string }) {
  return (
    <div
      className="search-skel-grid"
      role="status"
      aria-label={label}
      aria-busy="true"
    >
      {Array.from({ length: 18 }).map((_, i) => (
        <div key={i} className="search-skel" />
      ))}
    </div>
  );
}

export function Search() {
  const {
    services,
    openSettingsSection,
    pendingSearch,
    consumePendingSearch,
    openDetail,
    openBrowse,
    browseContext,
    detailItem,
    settings,
  } = useAppStore();
  const attentionParked = useAttentionParked();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TypeFilter>("all");
  const [sort, setSort] = useState<SortKey>("relevance");
  const [results, setResults] = useState<MediaPreview[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogKeyRequired, setCatalogKeyRequired] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Client-side result ordering. "relevance" preserves the search API's own
  // ranking; the others re-sort the fetched page in place.
  const sortedResults = useMemo(() => {
    if (results == null || sort === "relevance") return results;
    const ranked = [...results];
    if (sort === "rating") {
      ranked.sort((a, b) => (b.imdbRating ?? 0) - (a.imdbRating ?? 0));
    } else {
      ranked.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    }
    return ranked;
  }, [results, sort]);

  // "Describe a vibe" mood discovery (relocated from Discover).
  const [moodLoading, setMoodLoading] = useState(false);
  const [moodError, setMoodError] = useState<string | null>(null);
  const [moodStatus, setMoodStatus] = useState<string | null>(null);
  const [moodResults, setMoodResults] = useState<MediaPreview[]>([]);
  const [moodTitle, setMoodTitle] = useState("Mood picks");
  const [moodQuery, setMoodQuery] = useState("");

  const serverMode = isServerMode();
  const { starters, failed: startersFailed, incomplete, retry: retryStarters } =
    useStarters(services.tmdb, serverMode);
  useRetryWhenServerReturns(incomplete, retryStarters);
  useRetryWhenServerReturns(error != null, () => void runSearch(query, filter));
  const shownStarters =
    starters == null
      ? null
      : filter === "all"
        ? [...starters.movie, ...starters.series]
        : starters[filter];

  async function curateMood(vibe: string) {
    setMoodError(null);
    setMoodStatus(null);
    setMoodResults([]);
    setMoodQuery(vibe);
    setMoodTitle(`Mood picks for “${vibe}”`);

    // Server Mode: the assistant + TMDB keys live on the server.
    if (serverMode) {
      setMoodLoading(true);
      try {
        const { items } = await curateServerAI({ prompt: vibe, count: 8 });
        if (items.length === 0) {
          setMoodError("The assistant returned titles, but none could be matched.");
          return;
        }
        setMoodResults(items);
        setMoodStatus(`${items.length} ${items.length === 1 ? "title" : "titles"} matched.`);
      } catch (err) {
        setMoodError(err instanceof Error ? err.message : String(err));
      } finally {
        setMoodLoading(false);
      }
      return;
    }

    if (services.ai == null) {
      setMoodStatus("No AI provider is configured, so this opened a filter-based browse.");
      openBrowse({ kind: "discover", type: "movie", filters: moodBrowseFilters(vibe) });
      return;
    }

    setMoodLoading(true);
    try {
      const result = await services.ai.recommend(vibe, [], 8);
      const resolved = await Promise.all(
        result.recommendations.map((rec) =>
          resolveAIRecommendation(
            rec,
            services.tmdb == null
              ? null
              : async (title, type) => (await services.tmdb!.search(title, type, 1)).items,
          ).catch(() => null),
        ),
      );
      const seen = new Set<string>();
      const items = resolved.filter((item): item is MediaPreview => {
        if (item == null) return false;
        const key = `${item.type}:${item.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (items.length === 0) {
        setMoodError("The assistant returned titles, but none could be matched.");
        return;
      }
      setMoodResults(items);
      setMoodStatus(`${items.length} ${items.length === 1 ? "title" : "titles"} matched.`);
    } catch (err) {
      setMoodError(err instanceof Error ? err.message : String(err));
    } finally {
      setMoodLoading(false);
    }
  }

  // Pick up a query handed over from the global search field. The debounce
  // effect below then runs it (no immediate call, so there's no double fetch).
  useEffect(() => {
    if (pendingSearch != null) {
      setQuery(pendingSearch);
      consumePendingSearch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSearch]);

  // Monotonic run id so only the most recent search commits state (stale-
  // response guard; mirrors useBrowse).
  const runIdRef = useRef(0);

  // Live search - results update as you type (debounced), and re-run when the
  // type filter changes. Enter fires an immediate search via the input handler
  // AND cancels this pending timer (debounceRef) so it can't double-fetch.
  const debounceRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    debounceRef.current = window.setTimeout(() => void runSearch(query, filter), 300);
    return () => window.clearTimeout(debounceRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, filter]);

  async function runSearch(q: string, type: TypeFilter) {
    const trimmed = q.trim();
    if (trimmed.length === 0) {
      runIdRef.current += 1; // cancel any in-flight result
      // Clear loading too: an in-flight run we just superseded will skip its own
      // setLoading(false) (its run id no longer matches), so without this the
      // searching skeleton would stay up forever over the idle view.
      setLoading(false);
      setResults(null);
      setCatalogKeyRequired(false);
      return;
    }

    const myRun = ++runIdRef.current;
    setLoading(true);
    setError(null);
    setCatalogKeyRequired(false);
    try {
      const tmdbType: MediaType | null = type === "all" ? null : type;
      const result = serverMode
        ? await searchServerMedia({ query: trimmed, type: tmdbType })
        : services.tmdb != null
          ? await services.tmdb.search(trimmed, tmdbType)
          : null;

      if (myRun !== runIdRef.current) return; // superseded by a newer search
      if (result != null) {
        const filtered =
          type === "all"
            ? result.items
            : result.items.filter((i) => i.type === type);
        setResults(filtered);
        return;
      }
    } catch (err) {
      if (myRun !== runIdRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      recordDiagnostic("catalog", "search.failed", "error", message);
      setError(message);
      setResults([]);
      return;
    } finally {
      if (myRun === runIdRef.current) setLoading(false);
    }

    // No key / no server: never pass bundled samples off as search results.
    if (myRun === runIdRef.current && services.tmdb == null && !serverMode) {
      recordDiagnostic("catalog", "search.key_missing", "warning");
      setResults([]);
      setCatalogKeyRequired(true);
      setError(null);
      setLoading(false);
    }
  }

  return (
    <div className="search-screen">
      <h1 className="search-h1">Search</h1>

      <div className="search-controls">
        <div className="search-field glass-raised glass-lit field">
          <Icon name="search" size={16} className="t-secondary" />
          <input
            ref={inputRef}
            type="text"
            enterKeyHint="search"
            placeholder="Search movies & shows"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                // Cancel the pending debounce so Enter doesn't double-fetch.
                window.clearTimeout(debounceRef.current);
                void runSearch(query, filter);
              }
            }}
            aria-label="Search movies and shows"
          />
          {query.length > 0 && (
            <button
              type="button"
              className="search-clear"
              onClick={() => {
                runIdRef.current += 1; // cancel any in-flight result
                setLoading(false); // see runSearch's empty-query branch
                setQuery("");
                setResults(null);
                setCatalogKeyRequired(false);
                inputRef.current?.focus();
              }}
              aria-label="Clear"
            >
              <Icon name="xmark" size={16} />
            </button>
          )}
        </div>

        <div className="search-filters" aria-label="Search result type">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`chip${filter === f.id ? " is-active" : ""}`}
              onClick={() => setFilter(f.id)}
              aria-pressed={filter === f.id}
            >
              {f.label}
            </button>
          ))}
        </div>

        {results == null && !loading && (
          <MoodStrip
            variant="search"
            onCurate={curateMood}
            loading={moodLoading}
            status={moodStatus}
            error={moodError}
            aiAvailable={serverMode || services.ai != null}
          />
        )}
      </div>

      {!serverMode && services.tmdb == null && results == null && !loading && (
        <section className="search-catalog-notice glass-rest" role="status">
          <div>
            <strong>Sample catalog</strong>
            <p>
              The titles below are bundled examples. Add a TMDB key to load live
              categories, trending titles, and search results.
            </p>
          </div>
          <button type="button" className="btn" onClick={() => openSettingsSection("keys")}>
            Open metadata settings
          </button>
        </section>
      )}

      {catalogKeyRequired && (
        <section className="search-catalog-notice glass-rest" role="alert">
          <div>
            <strong>Catalog key needed</strong>
            <p>Search needs a TMDB key. Bundled sample titles are never returned as live results.</p>
          </div>
          <button type="button" className="btn" onClick={() => openSettingsSection("keys")}>
            Add a TMDB key
          </button>
        </section>
      )}

      {error && (
        <section className="search-catalog-notice is-error glass-rest" role="alert">
          <div>
            <strong>Search unavailable</strong>
            <p>{error}</p>
          </div>
          <button type="button" className="btn" onClick={() => void runSearch(query, filter)}>
            Retry
          </button>
        </section>
      )}

      {loading ? (
        <SearchSkeleton />
      ) : results == null ? (
        <section className="search-idle">
          {moodResults.length > 0 && (
            <Rail
              title={moodTitle}
              items={moodResults}
              onSelect={openDetail}
              onSeeAll={() =>
                openBrowse({ kind: "search", type: null, query: moodQuery })
              }
              showPosterRatings={settings?.showPosterRatings ?? false}
            />
          )}
          <h2 className="search-section-title">Browse categories</h2>
          <GenreCatalogGrid
            type={filter === "series" ? "series" : "movie"}
            onOpen={openBrowse}
            tmdb={services.tmdb}
            suspended={browseContext != null || detailItem != null || attentionParked}
          />
          {(shownStarters == null || shownStarters.length > 0 || startersFailed(filter)) && (
            <h2 className="search-section-title search-section-title-spaced">
              {services.tmdb != null || serverMode ? "Trending now" : "Sample titles"}
            </h2>
          )}
          {startersFailed(filter) ? (
            <div className="search-trending-failed" role="alert">
              <span className="t-secondary">The trending titles didn't load.</span>
              <button type="button" className="btn" onClick={retryStarters}>
                Try again
              </button>
            </div>
          ) : shownStarters == null ? (
            <SearchSkeleton label="Loading trending titles" />
          ) : (
            shownStarters.length > 0 && (
              <MediaGrid
                items={shownStarters}
                onSelect={openDetail}
                showPosterRatings={settings?.showPosterRatings ?? false}
              />
            )
          )}
        </section>
      ) : (
        <>
          {results.length > 0 && (services.tmdb != null || serverMode) && (
            <div className="search-results-head">
              <h2 className="search-section-title">
                Results for “{query.trim()}”
              </h2>
              <div className="search-sort" role="group" aria-label="Sort results">
                {SORTS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`search-sort-chip${sort === s.id ? " is-active" : ""}`}
                    onClick={() => setSort(s.id)}
                    aria-pressed={sort === s.id}
                  >
                    {s.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="search-see-all"
                  onClick={() =>
                    openBrowse({
                      kind: "search",
                      type: filter === "all" ? null : filter,
                      query: query.trim(),
                    })
                  }
                >
                  See all
                  <span className="search-see-all-arrow" aria-hidden>
                    ›
                  </span>
                </button>
              </div>
            </div>
          )}
          <MediaGrid
            items={sortedResults ?? results}
            onSelect={openDetail}
            showPosterRatings={settings?.showPosterRatings ?? false}
            empty={
              // After a failed search nothing is known about what matches.
              !loading && error == null ? (
                <EmptyState
                  icon="search"
                  title={catalogKeyRequired ? "Catalog key needed" : "No results"}
                  subtitle={
                    catalogKeyRequired
                      ? "Add a TMDB key in Settings to search the live catalog."
                      : `Nothing matched “${query.trim()}”. Try a different title or filter.`
                  }
                />
              ) : null
            }
          />
        </>
      )}
    </div>
  );
}
