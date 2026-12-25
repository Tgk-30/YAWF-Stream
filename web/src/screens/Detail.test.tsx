// @vitest-environment jsdom
//
// Render/interaction tests for the Detail screen. The screen wires many child
// surfaces and services together, so everything external is mocked: the data
// hooks (useDetail/useStreams), the app store slice it reads, serverMode +
// ServerSessionContext, the storage taste-event store, the TasteProfile rebuild,
// and serverApi. Child components are replaced with doubles that expose their
// props as DOM so the parent wiring (play / watchlist / back / taste / related)
// can be asserted without their internals.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { createPortal } from "react-dom";
import { readFileSync } from "node:fs";
import type { MediaPreview, MediaItem } from "../models/media";
import type { DetailState } from "../data/detail";
import { createProgressWriteQueue } from "../store/progressWriteQueue";
import type { StreamsState } from "../data/streams";
import { defaultSettings } from "../data/settings";
import { TorrentResult } from "../services/indexers/models";

// --- mutable mock state -----------------------------------------------------

let mockDetailItem: MediaPreview | null = null;
let mockDetailVisitId: string | null = null;
let mockDetail: DetailState;
let mockStreams: StreamsState;
let mockWatchlist: MediaPreview[] = [];
let inWatchlistResult = false;
let mockCached: any = null;
let mockContinueWatching: any[] = [];
let serverModeOn = false;
let transcodeAvailable = false;
let subtitleSidecarAvailable = true;
let transcodeQualities: Array<"480p" | "360p"> = [];
let pickerSelection = { season: 1, episode: 3 };
let mockActiveProfile: { id: string } | null = null;
let mockServerSession: { profileId: string; isKid?: boolean } | null = null;
let capturedStreamPlay: (() => void) | null = null;
let capturedRefreshCurrentSource: ((position: number, handoff: any, beforeCommit?: () => Promise<void>) => Promise<void>) | null = null;
let capturedTryNextSource: (() => Promise<void>) | null = null;
const streamPickerMode = vi.hoisted(() => ({ real: false }));
const episodePickerMode = vi.hoisted(() => ({ real: false }));
const localStorageValues = new Map<string, string>();
const testLocalStorage = {
  getItem: (key: string) => localStorageValues.get(key) ?? null,
  setItem: (key: string, value: string) => localStorageValues.set(key, value),
  removeItem: (key: string) => localStorageValues.delete(key),
  clear: () => localStorageValues.clear(),
  key: (index: number) => [...localStorageValues.keys()][index] ?? null,
  get length() { return localStorageValues.size; },
};
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: testLocalStorage,
});
const useStreamsMock = vi.hoisted(() => vi.fn());
const loadCanonicalEpisodesMock = vi.hoisted(() => vi.fn());
const cinemetaFetch = vi.hoisted(() => vi.fn());
const tauriState = vi.hoisted(() => ({ on: false, desktop: false }));
const downloadsFfmpegAvailable = vi.hoisted(() => vi.fn(async () => true));
const downloadsRuntime = vi.hoisted(() => ({
  enqueue: vi.fn(async () => {}),
  enqueueSeason: vi.fn(async () => {}),
}));

const closeDetail = vi.fn();
const openDetail = vi.fn();
const navigate = vi.fn();
const openSettingsSection = vi.fn();
const toggleWatchlist = vi.fn();
const recordResume = vi.fn();
const refreshContinueWatching = vi.fn(async () => {});
const openDetailPlayer = vi.fn();
const closeDetailPlayer = vi.fn();
const openDetailSources = vi.fn();
const closeDetailSources = vi.fn();
const openTrailer = vi.fn();
const closeTrailer = vi.fn();

let mockServices: any = {
  tmdb: null,
  indexers: null,
  debrid: null,
  ai: null,
  subtitles: null,
  translator: null,
};
let mockSettings: any = { transcode: false };

vi.mock("../store/AppStore", () => ({
  useAppStore: () => {
    const [detailSourcesOpen, setDetailSourcesOpen] = useState(false);
    const [trailerOpen, setTrailerOpen] = useState(false);
    return {
    detailItem: mockDetailItem,
    detailVisitId: mockDetailVisitId,
    closeDetail,
    openDetail,
    navigate,
    openSettingsSection,
    services: mockServices,
    settings: mockSettings,
    watchlist: mockWatchlist,
    toggleWatchlist,
    recordResume,
    continueWatching: mockContinueWatching,
    refreshContinueWatching,
    detailSourcesOpen,
    openDetailSources: () => {
      openDetailSources();
      setDetailSourcesOpen(true);
    },
    closeDetailSources: () => {
      closeDetailSources();
      setDetailSourcesOpen(false);
    },
    detailPlayerOpen: true,
    openDetailPlayer: () => {
      openDetailPlayer();
      setDetailSourcesOpen(false);
    },
    closeDetailPlayer,
    trailerOpen,
    openTrailer: () => { openTrailer(); setTrailerOpen(true); },
    closeTrailer: () => { closeTrailer(); setTrailerOpen(false); },
    activeProfile: mockActiveProfile,
    };
  },
  useCachedResolutions: () =>
    mockCached ? { [mockDetailItem?.id ?? "x"]: mockCached } : {},
}));

vi.mock("../data/episodes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../data/episodes")>();
  return {
    ...actual,
    loadCanonicalSeasonEpisodes: (input: unknown) =>
      loadCanonicalEpisodesMock(input, actual.loadCanonicalSeasonEpisodes),
  };
});

vi.mock("../data/detail", () => ({
  useDetail: () => mockDetail,
}));

let streamsAttempt: unknown;
vi.mock("../data/streams", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data/streams")>()),
  // The last argument only counts the retries; the other checks are about what
  // is searched for.
  useStreams: (...args: unknown[]) => {
    useStreamsMock(...args.slice(0, 9));
    streamsAttempt = args[9];
    return mockStreams;
  },
  filterStreamRows: (rows: Array<{ cachedOn: unknown }>, settings: { streamCachedOnly?: boolean }) =>
    settings.streamCachedOnly ? rows.filter((row) => row.cachedOn != null) : rows,
}));

vi.mock("../data/library", () => ({
  isInWatchlist: () => inWatchlistResult,
}));

vi.mock("../lib/serverMode", () => ({
  isServerMode: () => serverModeOn,
  configuredServerURL: () => "https://srv.example.com",
}));

vi.mock("../lib/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/tauri")>()),
  isTauri: () => tauriState.on,
  isDesktopTauri: () => tauriState.desktop,
}));

vi.mock("../lib/ServerSessionContext", () => ({
  useServerSession: () => mockServerSession,
  useTranscodeAvailable: () => transcodeAvailable,
  useDirectTorrentAvailable: () => false,
  useTranscodeCapabilities: () => ({
    adaptive: transcodeAvailable,
    qualities: transcodeQualities,
    seekOffset: transcodeAvailable,
    subtitleSidecar: transcodeAvailable && subtitleSidecarAvailable,
    hardwareEncoder: "libx264",
    availableVideoEncoders: transcodeAvailable ? ["libx264"] : [],
    toneMapping: false,
  }),
}));

vi.mock("../lib/downloadsBridge", () => ({
  getDownloadsBridge: () => ({ downloadsFfmpegAvailable }),
}));
vi.mock("../services/downloads", () => ({
  startDownloadsRuntime: () => downloadsRuntime,
}));

const createRequest = vi.fn<(...a: any[]) => any>();
const resolveServerStream = vi.fn<(...a: any[]) => any>();
const fetchServerEpisodes = vi.fn<(...a: any[]) => any>();
const fetchServerSeasons = vi.fn<(...a: any[]) => any>();
const serverOptimizedSource = vi.fn((stream: any, options: any) => {
  const requestedStart = Number.isFinite(options.startSeconds) && options.startSeconds > 0
    ? Math.min(86_400, options.startSeconds)
    : 0;
  const timelineOffset = Math.floor(requestedStart);
  return {
    url: `${stream.streamURL.replace(/\/+$/, "")}/index.m3u8${
      timelineOffset > 0 ? `?start=${timelineOffset}` : ""
    }`,
    timelineOffsetSeconds: timelineOffset,
    startPositionSeconds: requestedStart - timelineOffset,
    quality: options.quality,
  };
});
const serverExternalPlaybackURL = vi.fn(
  (stream: any) => `${stream.streamURL}/external-test` as string | null,
);
const serverStreamAudioTracks = vi.fn(async (
  _stream?: unknown,
  _options?: { retryFailed?: boolean },
) => []);
const serverStreamSourceInfo = vi.fn(async (
  _stream?: unknown,
  _options?: { retryFailed?: boolean; signal?: AbortSignal },
) => ({
  tracks: [], durationSeconds: 600,
}));
vi.mock("../lib/serverApi", () => ({
  asServerTranscodeStream: (stream: any) => ({
    ...stream,
    streamURL: `${stream.streamURL.replace(/\/+$/, "")}/index.m3u8`,
  }),
  serverOptimizedSource: (stream: any, options: any) =>
    serverOptimizedSource(stream, options),
  serverExternalPlaybackURL: (stream: any) => serverExternalPlaybackURL(stream),
  serverStreamAudioTracks: (stream: any, options?: { retryFailed?: boolean }) =>
    serverStreamAudioTracks(stream, options),
  serverStreamSourceInfo: (stream: any, options?: { retryFailed?: boolean; signal?: AbortSignal }) =>
    options == null ? serverStreamSourceInfo(stream) : serverStreamSourceInfo(stream, options),
  createRequest: (...a: unknown[]) => createRequest(...a),
  fetchServerEpisodes: (...a: unknown[]) => fetchServerEpisodes(...a),
  fetchServerSeasons: (...a: unknown[]) => fetchServerSeasons(...a),
  resolveServerStream: (...a: unknown[]) => resolveServerStream(...a),
}));

// Taste store + profile rebuild.
const recentTasteEvents = vi.fn<(...a: any[]) => Promise<any[]>>(async () => []);
const addTasteEvent = vi.fn<(...a: any[]) => Promise<void>>(async () => {});
const rebuildTasteContext = vi.fn<(...a: any[]) => Promise<string>>(
  async () => "ctx",
);
const listHistory = vi.fn<(...a: any[]) => Promise<any[]>>(async () => []);
const listHistoryForMedia = vi.fn<(...a: any[]) => Promise<any[]>>(async () => []);
const getResume = vi.fn<(...a: any[]) => Promise<any>>(async () => null);
const storeRecordHistory = vi.fn<(...a: any[]) => Promise<any>>(async () => ({}));
const deleteHistory = vi.fn<(...a: any[]) => Promise<void>>(async () => {});
const listLibrary = vi.fn<(...a: any[]) => Promise<any[]>>(async () => []);
const addToLibrary = vi.fn<(...a: any[]) => Promise<any>>(async () => ({}));
const removeFromLibrary = vi.fn<(...a: any[]) => Promise<void>>(async () => {});
let movieHistory: any = null;
vi.mock("../storage", () => ({
  getStore: () => ({
    recentTasteEvents,
    addTasteEvent,
    listHistory,
    listHistoryForMedia,
    getResume,
    recordHistory: storeRecordHistory,
    deleteHistory,
    listLibrary,
    addToLibrary,
    removeFromLibrary,
  }),
}));
vi.mock("../services/ai/TasteProfile", () => ({
  rebuildTasteContext: (...a: unknown[]) => rebuildTasteContext(...a),
}));

// --- child doubles ----------------------------------------------------------

vi.mock("../components/DetailHero", () => ({
  DetailHero: ({
    item,
    inWatchlist,
    onToggleWatchlist,
    onRequest,
    requestState,
    tasteSignal,
    onTasteSignal,
    playLabel,
    onPlay,
    onDownload,
    downloadDisabledReason,
    externalRatings,
    completionLabel,
    movieWatched,
    onToggleMovieWatched,
    inLibrary,
    onToggleLibrary,
  }: any) => (
    <div data-testid="hero">
      {onToggleLibrary && inLibrary != null && (
        <button onClick={onToggleLibrary} aria-pressed={inLibrary}>
          {inLibrary ? "In Library" : "Library"}
        </button>
      )}
      <span data-testid="hero-title">{item?.title}</span>
      <span data-testid="hero-inwl">{String(inWatchlist)}</span>
      <span data-testid="hero-reqstate">{requestState}</span>
      <span data-testid="hero-taste">{tasteSignal ?? "none"}</span>
      <span data-testid="hero-completion">{completionLabel ?? "none"}</span>
      <span data-testid="hero-play-label">{playLabel}</span>
      {externalRatings}
      <button onClick={onPlay}>play</button>
      {onToggleMovieWatched && (
        <button onClick={onToggleMovieWatched} aria-pressed={movieWatched}>
          {movieWatched ? "Mark unwatched" : "Mark watched"}
        </button>
      )}
      {onDownload && (
        <button onClick={onDownload} disabled={downloadDisabledReason != null}>
          download
        </button>
      )}
      <button onClick={onToggleWatchlist}>toggle-wl</button>
      <button onClick={() => onTasteSignal?.("liked")}>like</button>
      <button onClick={() => onTasteSignal?.("disliked")}>dislike</button>
      {onRequest && <button onClick={onRequest}>request</button>}
    </div>
  ),
}));

vi.mock("../components/DetailAnalysis", () => ({
  DetailAnalysis: () => <div data-testid="analysis" />,
}));

vi.mock("../components/OmdbRatings", () => ({
  OmdbRatings: ({ imdbId }: any) => (
    <div data-testid="omdb" data-imdb={imdbId ?? ""} />
  ),
}));

let mockPlaySource: { title: string; infoHash?: string } = { title: "Src" };

vi.mock("../components/StreamPicker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/StreamPicker")>();
  const ActualStreamPicker = actual.StreamPicker;
  return {
  ...actual,
  StreamPicker: (props: any) => {
    if (streamPickerMode.real) return <ActualStreamPicker {...props} />;
    const { onOpenSettings, onPlay, resolveStream, episodeContext, openError, openNote } = props;
    return (
    <div
      data-testid="streampicker"
      data-season={episodeContext?.season ?? ""}
      data-episode={episodeContext?.episode ?? ""}
    >
      {openError}
      {openNote}
      <button onClick={() => onOpenSettings("sources")}>open-settings</button>
      <button
        data-testid="play-stream"
        onClick={() =>
          onPlay(
            { streamURL: "https://cdn.example/x.mp4", fileName: "x.mp4", codec: "H.264" },
            mockPlaySource,
          )
        }
      >
        play-stream
      </button>
      <button
        data-testid="play-transcode-stream"
        onClick={() => onPlay(
          { streamURL: "https://cdn.example/current.mkv", fileName: "current.mkv", codec: "H.265" },
          { title: "Current" },
        )}
      >
        play-transcode-stream
      </button>
      <button
        data-testid="capture-stream-play"
        onClick={() => {
          capturedStreamPlay = () => onPlay(
            { streamURL: "https://cdn.example/captured.mkv", fileName: "captured.mkv", codec: "H.265" },
            { title: "Captured" },
          );
        }}
      >
        capture-stream-play
      </button>
      <button
        data-testid="resolve-and-play-stream"
        onClick={() => {
          const source = {
            infoHash: "HASH",
            title: "show.mkv",
            codec: "H.265",
          };
          void resolveStream({ result: source, cachedOn: "real_debrid" }).then(
            (stream: any) => onPlay(stream, source),
          );
        }}
      >
        resolve-and-play-stream
      </button>
      <button
        data-testid="resolve-exact-stream"
        onClick={() => {
          const source = {
            infoHash: "HASH",
            title: "collection.mkv",
            codec: "H.265",
            fileIndex: 0,
            fileNameHint: "Requested.Small.mp4",
          };
          void resolveStream({ result: source, cachedOn: "torbox" });
        }}
      >
        resolve-exact-stream
      </button>
    </div>
    );
  },
  };
});

vi.mock("../components/EpisodePicker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/EpisodePicker")>();
  const ActualEpisodePicker = actual.EpisodePicker;
  return {
  EpisodePicker: (props: any) => {
    if (episodePickerMode.real) return <ActualEpisodePicker {...props} />;
    const { onSelect, onToggleWatched, onToggleSeriesWatched, selected } = props;
    return (
    <>
      <span
        data-testid="episode-picker-selection"
        data-season={selected.season}
        data-episode={selected.episode}
      />
      <button
        data-testid="pick-episode"
        onClick={() => onSelect(pickerSelection)}
      >
        pick-ep
      </button>
      <button
        data-testid="mark-episode-watched"
        onClick={() => onToggleWatched?.({ season: 1, episode: 2 }, true)}
      >
        mark-episode-watched
      </button>
      <button
        data-testid="mark-episode-unwatched"
        onClick={() => onToggleWatched?.({ season: 1, episode: 2 }, false)}
      >
        mark-episode-unwatched
      </button>
      <button
        data-testid="mark-series-watched"
        onClick={() => onToggleSeriesWatched?.(true)}
      >
        mark-series-watched
      </button>
    </>
    );
  },
  };
});

vi.mock("../components/CastRail", () => ({
  CastRail: ({ cast }: any) => (
    <div data-testid="castrail" data-count={cast.length} />
  ),
}));

vi.mock("../components/Rail", () => ({
  Rail: ({ title, items, onSelect }: any) => (
    <div data-testid="related" data-title={title}>
      {items.map((it: MediaPreview) => (
        <button key={it.id} onClick={() => onSelect?.(it)}>
          related-{it.id}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../components/Spinner", () => ({
  Spinner: ({ label }: { label?: string }) => (
    <div data-testid="spinner" role="status">{label}</div>
  ),
}));

vi.mock("../components/VideoPlayer", () => ({
  VideoPlayer: ({
    url,
    title,
    subtitle,
    nowPlaying,
    sourceFileName,
    playbackAuthorization,
    engine,
    iosHlsPlaybackMode,
    requestWebviewFallback,
    upNext,
    onPlayNext,
    autoCountdown,
    playerPreferences,
    onClose,
    onProgress,
    onEnded,
    refreshCurrentSource,
    onTryNextSource,
    startPositionSeconds,
    timelineOffsetSeconds,
    externalPlaybackUrl,
    initialHandoffState,
    serverOptimized,
    scrobbleContext,
    savedPrefs,
  }: any) => {
    capturedRefreshCurrentSource = refreshCurrentSource ?? null;
    capturedTryNextSource = onTryNextSource ?? null;
    return createPortal(
    <div
      data-testid="player"
      data-url={url}
      data-title={title}
      data-subtitle={subtitle ?? ""}
      data-source-file={sourceFileName ?? ""}
      data-has-playback-authorization={String(playbackAuthorization != null)}
      data-engine={engine}
      data-ios-hls-playback={iosHlsPlaybackMode}
      data-pause-year={nowPlaying?.year ?? ""}
      data-pause-runtime={nowPlaying?.runtimeMinutes ?? ""}
      data-pause-rating={nowPlaying?.rating ?? ""}
      data-pause-overview={nowPlaying?.overview ?? ""}
      data-pause-episode={nowPlaying?.episodeLabel ?? ""}
      data-pause-backdrop={nowPlaying?.backdropUrl ?? ""}
      data-has-fallback={String(requestWebviewFallback != null)}
      data-up-next={upNext?.label ?? ""}
      data-auto-countdown={String(autoCountdown)}
      data-default-audio-language={playerPreferences?.defaultAudioLanguage ?? ""}
      data-default-subtitle-language={playerPreferences?.defaultSubtitleLanguage ?? ""}
      data-default-subtitle-behavior={playerPreferences?.defaultSubtitleBehavior ?? ""}
      data-default-playback-speed={playerPreferences?.defaultPlaybackSpeed ?? ""}
      data-default-volume={playerPreferences?.defaultVolume ?? ""}
      data-remember-per-title-track-choices={String(
        playerPreferences?.rememberPerTitleTrackChoices ?? "",
      )}
      data-start-position={String(startPositionSeconds ?? 0)}
      data-timeline-offset={String(timelineOffsetSeconds ?? 0)}
      data-external-playback-url={externalPlaybackUrl ?? ""}
      data-handoff-rate={String(initialHandoffState?.playbackRate ?? "")}
      data-initial-quality-intent={serverOptimized?.initialQualityIntent ?? ""}
      data-has-source-info={String(serverOptimized?.loadSourceInfo != null)}
      data-scrobble-tmdb={scrobbleContext?.tmdbId ?? ""}
      data-scrobble-season={scrobbleContext?.season ?? ""}
      data-scrobble-episode={scrobbleContext?.episode ?? ""}
      data-saved-audio-lang={savedPrefs?.preferredAudioLang ?? ""}
    >
      {requestWebviewFallback != null && (
        <button
          type="button"
          onClick={() => {
            void requestWebviewFallback().then((fallbackUrl: string | null) => {
              document.body.dataset.webviewFallback = fallbackUrl ?? "";
            });
          }}
        >
          request-webview-fallback
        </button>
      )}
      {serverOptimized?.loadSourceInfo != null && (
        <>
          <button type="button" onClick={() => void serverOptimized.loadSourceInfo()}>
            load-source-info
          </button>
          <button
            type="button"
            onClick={() => void serverOptimized.loadSourceInfo({
              retryFailed: true,
              signal: new AbortController().signal,
            })}
          >
            retry-source-info
          </button>
        </>
      )}
      {serverOptimized?.loadAudioTracks != null && (
        <button
          type="button"
          onClick={() => void serverOptimized.loadAudioTracks({ retryFailed: true })}
        >
          retry-audio-tracks
        </button>
      )}
      <button type="button" onClick={() => onProgress?.(80, 100)}>
        report-progress
      </button>
      <button type="button" onClick={() => onEnded?.(100, 100)}>
        report-ended
      </button>
      <button type="button" onClick={onPlayNext}>
        play-next
      </button>
      <button type="button" onClick={onClose}>
        close-player
      </button>
      <button
        type="button"
        onClick={() => refreshCurrentSource?.(88, {
          paused: false,
          volume: 0.35,
          muted: false,
          playbackRate: 1.5,
        })}
      >
        refresh-current-source
      </button>
    </div>,
    document.body,
    );
  },
}));

import { setNetworkMode } from "../lib/networkPolicy";
import { Detail } from "./Detail";

// --- fixtures ---------------------------------------------------------------

function preview(id: string, over: Partial<MediaPreview> = {}): MediaPreview {
  return { id, type: "movie", title: `Title ${id}`, ...over };
}

function mediaItem(over: Partial<MediaItem> = {}): MediaItem {
  return {
    id: "tt100",
    type: "movie",
    title: "The Movie",
    year: 2020,
    posterPath: null,
    backdropPath: null,
    overview: "An overview.",
    genres: ["Drama", "Mystery"],
    imdbRating: 7.5,
    rtRating: null,
    runtime: 120,
    status: null,
    tmdbId: 100,
    lastFetched: new Date().toISOString(),
    ...over,
  };
}

function detailState(over: Partial<DetailState["data"]> = {}): DetailState {
  return {
    data: {
      item: mediaItem(),
      cast: [],
      related: [],
      imdbId: "tt100",
      ...over,
    },
    loading: false,
    error: null,
    source: "live",
  };
}

function streamsState(): StreamsState {
  return {
    rows: [],
    loading: false,
    error: null,
    hasIndexers: true,
    hasDebrid: true,
    missingImdbId: false,
    sourceErrors: [],
  };
}

function serverSeasonGuide(
  counts: number[],
  guideVersion = "2",
  numbering: "cinemeta" | "tmdb" = "cinemeta",
) {
  return {
    seasons: counts.map((episodeCount, index) => ({
      id: index + 1,
      seasonNumber: index + 1,
      name: `Season ${index + 1}`,
      episodeCount,
    })),
    numbering,
    guideVersion,
  };
}

function continueWatchingEpisode(item: MediaPreview, episodeId: string) {
  return {
    id: `${item.id}:${episodeId}`,
    mediaId: item.id,
    episodeId,
    progressSeconds: 120,
    durationSeconds: 1_200,
    completed: false,
    lastWatched: "2026-10-23T12:00:00.000Z",
    streamQuality: null,
    preview: item,
  };
}

function showTybwChildWithHistory(
  episodeId: string,
  title = "Bleach: Thousand-Year Blood War",
): MediaPreview {
  const child = preview("tybw", { type: "series", title, year: 2022, tmdbId: 215105 });
  mockDetailItem = child;
  mockDetail = detailState({
    item: mediaItem({
      id: "tt14986406", type: "series", title, year: 2022, tmdbId: 215105,
    }),
    imdbId: "tt14986406",
  });
  mockContinueWatching = [continueWatchingEpisode(child, episodeId)];
  serverModeOn = true;
  fetchServerSeasons.mockReset();
  fetchServerEpisodes.mockReset();
  return child;
}

function downloadRow(
  title: string,
  sizeBytes: number,
  fileIndex: number | null = null,
  fileNameHint: string | null = null,
) {
  return {
    result: TorrentResult.fromSearch({
      infoHash: title,
      title,
      sizeBytes,
      seeders: 10,
      leechers: 0,
      indexerName: "Test source",
      fileIndex,
      fileNameHint,
    }),
    cachedOn: null,
  };
}

beforeEach(() => {
  mockPlaySource = { title: "Src" };
  mockDetailItem = preview("m1", { type: "movie", title: "Selected" });
  mockDetail = detailState();
  mockStreams = streamsState();
  mockWatchlist = [];
  inWatchlistResult = false;
  mockCached = null;
  mockContinueWatching = [];
  serverModeOn = false;
  transcodeAvailable = false;
  subtitleSidecarAvailable = true;
  transcodeQualities = [];
  tauriState.on = false;
  tauriState.desktop = false;
  pickerSelection = { season: 1, episode: 3 };
  mockActiveProfile = null;
  mockServerSession = null;
  capturedStreamPlay = null;
  capturedRefreshCurrentSource = null;
  capturedTryNextSource = null;
  streamPickerMode.real = false;
  episodePickerMode.real = false;
  mockServices = {
    tmdb: null,
    indexers: null,
    debrid: null,
    ai: null,
    subtitles: null,
    translator: null,
  };
  mockSettings = { transcode: false, ratingScale: "thumbs" };
  vi.stubGlobal("fetch", cinemetaFetch);
  cinemetaFetch.mockRejectedValue(new Error("offline test"));
  loadCanonicalEpisodesMock.mockReset();
  loadCanonicalEpisodesMock.mockImplementation((input, fallback) => fallback(input));
  testLocalStorage.clear();
  vi.clearAllMocks();
  useStreamsMock.mockClear();
  movieHistory = null;
  recentTasteEvents.mockResolvedValue([]);
  listHistory.mockResolvedValue([]);
  listHistoryForMedia.mockResolvedValue([]);
  getResume.mockImplementation(async (_mediaId, episodeId) =>
    episodeId == null ? movieHistory : null,
  );
  storeRecordHistory.mockImplementation(async (entry) => {
    if (entry.episodeId == null) movieHistory = { ...entry };
    return entry;
  });
  listLibrary.mockImplementation(async () => []);
  deleteHistory.mockImplementation(async (mediaId, episodeId) => {
    if (mediaId === "m1" && episodeId == null) movieHistory = null;
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("Detail null guard", () => {
  it("renders nothing when there is no selected item", () => {
    mockDetailItem = null;
  mockDetailVisitId = null;
    const { container } = render(<Detail />);
    expect(container.firstChild).toBeNull();
  });
});

describe("Detail on a kids profile", () => {
  const refusedAs = (type: "movie" | "series", isKid: boolean) => {
    serverModeOn = true;
    mockServerSession = { profileId: "kid", isKid };
    mockDetailItem = preview("m9", { type, title: "Glass Mountain" });
    mockDetail = { ...detailState(), error: "HTTP 403", refused: true };
    render(<Detail />);
  };

  it("says a title is above the age limit and offers only the way back", async () => {
    refusedAs("movie", true);
    expect(screen.getByText("Glass Mountain isn't available here")).toBeInTheDocument();
    expect(screen.getByText("It's above the age limit set for this profile.")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(closeDetail).toHaveBeenCalledTimes(1);
  });

  it("explains that shows can't be opened at all", () => {
    refusedAs("series", true);
    expect(screen.getByText(/This profile can only open films/)).toBeInTheDocument();
  });

  it("doesn't blame an age limit on a profile without one", () => {
    refusedAs("movie", false);
    expect(screen.queryByText(/age limit/)).toBeNull();
  });
});

describe("Detail while the server is away", () => {
  it("keeps Play, and loads again once the server is back", () => {
    // It offered to set up streaming, which was set up.
    serverModeOn = true;
    mockDetailItem = preview("m9", { type: "movie", title: "Glass Mountain" });
    mockDetail = { ...detailState({ imdbId: null }), error: "The server could not be reached." };
    mockStreams = { ...streamsState(), missingImdbId: true };
    render(<Detail />);
    expect(screen.getByTestId("hero-play-label")).toHaveTextContent("Play");
    expect(streamsAttempt).toBe(0);
    act(() => void window.dispatchEvent(new Event("yawf:server-returned")));
    expect(streamsAttempt).toBe(1);
  });
});

describe("Detail without a server when TMDB is no help", () => {
  const failedAs = (over: Partial<DetailState>) => {
    serverModeOn = false;
    mockDetailItem = preview("m9", { type: "movie", title: "Glass Mountain" });
    mockDetail = { ...detailState({ imdbId: null }), source: "fixtures", ...over };
    mockStreams = { ...streamsState(), missingImdbId: true };
    render(<Detail />);
  };

  it("offers another try when TMDB could not be reached, not a new key", async () => {
    failedAs({ error: "TMDB could not be reached. Check your internet connection." });
    expect(
      screen.getByText(/the full details could not be loaded: TMDB could not be reached\. Check your internet connection\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/free TMDB key/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(streamsAttempt).toBe(1);
  });

  it("says when TMDB does not accept the key", () => {
    failedAs({ error: "Invalid TMDB API key", keyRefused: true });
    expect(screen.getByText(/TMDB does not accept the saved key/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check the key in Settings" })).toBeInTheDocument();
  });

  it("asks for a key when there is none", () => {
    failedAs({});
    expect(screen.getByText(/add a free TMDB key/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a key in Settings" })).toBeInTheDocument();
  });

  it("survives a title that was never saved for Offline mode, and has a way back", async () => {
    // The page returned before its last hook, which crashed the app.
    serverModeOn = false;
    setNetworkMode("offline");
    try {
      mockDetailItem = preview("m9", { type: "movie", title: "Glass Mountain" });
      mockDetail = { ...detailState(), loading: true };
      const { rerender } = render(<Detail />);
      mockDetail = { ...detailState({ item: null }), error: "Not available offline (not cached yet)." };
      rerender(<Detail />);
      expect(screen.getByText("Glass Mountain isn't saved on this device")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Go back" }));
      expect(closeDetail).toHaveBeenCalledTimes(1);
    } finally {
      setNetworkMode("standard");
    }
  });
});

describe("Detail base render", () => {
  it("normalizes a flattened Bleach S1E27 before stream and file selection", async () => {
    mockDetailItem = preview("bleach", {
      type: "series",
      title: "Bleach",
      tmdbId: 30984,
    });
    mockDetail = detailState({
      item: mediaItem({
        id: "tt0434665",
        type: "series",
        title: "Bleach",
        tmdbId: 30984,
      }),
      imdbId: "tt0434665",
    });
    const videos = [20, 21, ...Array.from({ length: 14 }, () => 1)].flatMap((count, seasonIndex) =>
      Array.from({ length: count }, (_, episodeIndex) => {
        const season = seasonIndex + 1;
        const number = episodeIndex + 1;
        return {
          id: `tt0434665:${season}:${number}`,
          season,
          number,
          episode: number,
          name: season === 2 && number === 7 ? "Release the Death Blow!" : `S${season}E${number}`,
        };
      }),
    );
    const childVideos = [13, 13, 14, 10].flatMap((count, seasonIndex) =>
      Array.from({ length: count }, (_, episodeIndex) => ({
        id: `tt14986406:${seasonIndex + 1}:${episodeIndex + 1}`,
        season: seasonIndex + 1,
        number: episodeIndex + 1,
        episode: episodeIndex + 1,
        name: `S${seasonIndex + 1}E${episodeIndex + 1}`,
      })),
    );
    cinemetaFetch.mockImplementation(async (input: RequestInfo | URL) =>
      new Response(JSON.stringify({
        meta: String(input).includes("tt14986406")
          ? { id: "tt14986406", type: "series", videos: childVideos }
          : { id: "tt0434665", type: "series", videos },
      })),
    );
    pickerSelection = { season: 2, episode: 7 };
    const resolveStream = vi.fn(async () => ({
      streamURL: "https://cdn.example/original.mkv",
      fileName: "Bleach.S02E07.mkv",
      codec: "H.264",
    }));
    mockServices.debrid = { hasServices: true, resolveStream };
    testLocalStorage.setItem("ds_episode_overrides", JSON.stringify({
      bleach: { season: 1, episode: 27 },
    }));

    render(<Detail />);

    await waitFor(() => {
      expect(useStreamsMock).toHaveBeenLastCalledWith(
        "tt0434665",
        "series",
        2,
        7,
        "Bleach",
        2020,
        mockServices.indexers,
        mockServices.debrid,
        false,
      );
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-season", "2");
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-episode", "7");
    });

    await userEvent.click(screen.getByTestId("pick-episode"));
    const picker = await screen.findByTestId("streampicker");
    expect(picker).toHaveAttribute("data-season", "2");
    expect(picker).toHaveAttribute("data-episode", "7");
    await userEvent.click(screen.getByTestId("resolve-exact-stream"));
    await waitFor(() => expect(resolveStream).toHaveBeenCalledWith(
      "HASH",
      "torbox",
      expect.objectContaining({ season: 2, episode: 7 }),
    ));
  });

  it.each(["cinemeta", "tmdb", "parent-only"] as const)(
    "opens a TYBW search shortcut only with the verified continuation guide (%s)",
    async (numbering) => {
      serverModeOn = true;
      mockDetailItem = preview("tmdb-30984", {
        type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
        searchContinuationSeason: 17,
      });
      mockDetail = detailState({
        item: mediaItem({
          id: "tt0434665", type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
        }),
        imdbId: "tt0434665",
      });
      testLocalStorage.setItem("ds_episode_overrides", JSON.stringify({
        "tmdb-30984": { season: 2, episode: 7 },
      }));
      const seasons = [
        { id: 2, seasonNumber: 2, episodeCount: 21, name: "Season 2" },
        { id: 17, seasonNumber: 17, episodeCount: 13, name: "Thousand-Year Blood War" },
        { id: 18, seasonNumber: 18, episodeCount: 13, name: "The Separation" },
      ];
      fetchServerSeasons.mockResolvedValue({
        seasons: numbering === "parent-only" ? seasons.slice(0, 1) : seasons,
        numbering: numbering === "parent-only" ? "cinemeta" : numbering,
        guideVersion: numbering === "tmdb" ? null : "2",
      });
      fetchServerEpisodes.mockResolvedValue({
        episodes: [], numbering: "cinemeta", guideVersion: "2",
      });
      render(<Detail />);

      if (numbering === "cinemeta") {
        const selection = await screen.findByTestId("episode-picker-selection");
        expect(selection).toHaveAttribute("data-season", "17");
        expect(selection).toHaveAttribute("data-episode", "1");
        expect(useStreamsMock).toHaveBeenLastCalledWith(
          "tt14986406", "series", 1, 1, "Bleach: Thousand-Year Blood War", 2022,
          mockServices.indexers, mockServices.debrid, false,
        );
        expect(JSON.parse(testLocalStorage.getItem("ds_episode_overrides")!))
          .toEqual({ "tmdb-30984": { season: 2, episode: 7 } });

        pickerSelection = { season: 18, episode: 3 };
        await userEvent.click(screen.getByTestId("pick-episode"));
        await waitFor(() => expect(useStreamsMock).toHaveBeenLastCalledWith(
          "tt14986406", "series", 2, 3, "Bleach: Thousand-Year Blood War", 2022,
          mockServices.indexers, mockServices.debrid, false,
        ));
      } else {
        expect(await screen.findByRole("button", { name: "Retry episode guide" })).toBeInTheDocument();
        expect(useStreamsMock.mock.calls.every(([id]) => id == null)).toBe(true);
      }
    },
  );

  it("retains the continuation episode across history clones, but not on a fresh open", async () => {
    serverModeOn = true;
    mockDetailItem = preview("tmdb-30984", {
      type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
      searchContinuationSeason: 17,
    });
    mockDetailVisitId = "1000:1";
    mockDetail = detailState({
      item: mediaItem({ id: "tt0434665", type: "series", title: "Bleach", tmdbId: 30984 }),
      imdbId: "tt0434665",
    });
    fetchServerSeasons.mockResolvedValue({
      numbering: "cinemeta", guideVersion: "2",
      seasons: [17, 18].map((seasonNumber) => ({
        id: seasonNumber, seasonNumber, episodeCount: 13, name: `Season ${seasonNumber}`,
      })),
    });
    fetchServerEpisodes.mockResolvedValue({ episodes: [], numbering: "cinemeta", guideVersion: "2" });
    const { rerender } = render(<Detail />);
    await screen.findByTestId("episode-picker-selection");
    pickerSelection = { season: 18, episode: 3 };
    await userEvent.click(screen.getByTestId("pick-episode"));
    expect(await screen.findByTestId("streampicker")).toHaveAttribute("data-episode", "3");

    mockDetailItem = { ...mockDetailItem };
    useStreamsMock.mockClear();
    rerender(<Detail />);
    await userEvent.click(screen.getByRole("button", { name: /Episodes$/ }));
    const selection = await screen.findByTestId("episode-picker-selection");
    expect(selection).toHaveAttribute("data-season", "18");
    expect(selection).toHaveAttribute("data-episode", "3");
    expect(useStreamsMock).toHaveBeenLastCalledWith(
      "tt14986406", "series", 2, 3, "Bleach: Thousand-Year Blood War", 2022,
      mockServices.indexers, mockServices.debrid, false,
    );
    expect(useStreamsMock.mock.calls.some((call) => call[0] === "tt14986406" && call[2] === 1)).toBe(false);

    mockDetailVisitId = "1000:2";
    rerender(<Detail />);
    expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-season", "17");
    expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-episode", "1");
    mockDetailVisitId = null;
  });

  it("shows a title picked on another title's page from its top, with focus on it", () => {
    mockDetailItem = preview("tmdb-601", { type: "movie", title: "First Film", tmdbId: 601 });
    mockDetail = detailState({ item: mediaItem({ id: "tt0000601", title: "First Film", tmdbId: 601 }), imdbId: "tt0000601" });
    const { rerender } = render(<Detail />);
    const page = screen.getByRole("dialog", { name: "First Film details" });
    page.scrollTop = 1400;
    rerender(<Detail />);
    expect(page.scrollTop).toBe(1400);

    // The card that was picked leaves with the old title's row.
    (document.activeElement as HTMLElement | null)?.blur();
    mockDetailItem = preview("tmdb-602", { type: "movie", title: "Second Film", tmdbId: 602 });
    mockDetail = detailState({ item: mediaItem({ id: "tt0000602", title: "Second Film", tmdbId: 602 }), imdbId: "tt0000602" });
    rerender(<Detail />);
    expect(screen.getByRole("dialog", { name: "Second Film details" })).toBe(page);
    expect(page.scrollTop).toBe(0);
    expect(page).toHaveFocus();
  });

  it("maps Bleach display S17 to TYBW search, file selection, and scrobble identity", async () => {
    mockDetailItem = preview("bleach", {
      type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
    });
    mockDetail = detailState({
      item: mediaItem({
        id: "tt0434665", type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
      }),
      imdbId: "tt0434665",
    });
    const guide = (imdbId: string, counts: number[]) => JSON.stringify({
      meta: {
        id: imdbId,
        type: "series",
        videos: counts.flatMap((count, seasonIndex) =>
          Array.from({ length: count }, (_, episodeIndex) => ({
            id: `${imdbId}:${seasonIndex + 1}:${episodeIndex + 1}`,
            season: seasonIndex + 1,
            number: episodeIndex + 1,
            episode: episodeIndex + 1,
            name: `S${seasonIndex + 1}E${episodeIndex + 1}`,
          })),
        ),
      },
    });
    cinemetaFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      return new Response(url.includes("tt14986406")
        ? guide("tt14986406", [13, 13, 14, 10])
        : guide("tt0434665", Array.from({ length: 16 }, () => 1)));
    });
    const resolveStream = vi.fn(async () => ({
      streamURL: "https://cdn.example/tybw.mkv",
      fileName: "Bleach.S01E07.mkv",
      codec: "H.264",
    }));
    mockServices.debrid = { hasServices: true, resolveStream };
    pickerSelection = { season: 17, episode: 7 };
    testLocalStorage.setItem("ds_episode_overrides", JSON.stringify({
      bleach: pickerSelection,
    }));

    render(<Detail />);

    await waitFor(() => expect(useStreamsMock).toHaveBeenLastCalledWith(
      "tt14986406",
      "series",
      1,
      7,
      "Bleach: Thousand-Year Blood War",
      2022,
      mockServices.indexers,
      mockServices.debrid,
      false,
    ));
    await userEvent.click(screen.getByText("play"));
    await userEvent.click(screen.getByTestId("resolve-exact-stream"));
    await waitFor(() => expect(resolveStream).toHaveBeenCalledWith(
      "HASH",
      "torbox",
      expect.objectContaining({
        season: 1,
        episode: 7,
        fileIndex: 0,
        fileName: "Requested.Small.mp4",
      }),
    ));

    await userEvent.click(screen.getByTestId("play-stream"));
    const player = await screen.findByTestId("player");
    expect(player).toHaveAttribute("data-scrobble-tmdb", "215105");
    expect(player).toHaveAttribute("data-scrobble-season", "1");
    expect(player).toHaveAttribute("data-scrobble-episode", "7");
    expect(player).toHaveAttribute("data-pause-episode", "S17 E7 - S1E7");
  });

  it("recovers child-owned continuation history without a stale episode or stream request", async () => {
    const child = showTybwChildWithHistory("s17e7", "Sennen Kessen-hen");
    let resolveSeasons!: (value: ReturnType<typeof serverSeasonGuide>) => void;
    fetchServerSeasons.mockImplementation(() => new Promise((resolve) => {
      resolveSeasons = resolve;
    }));
    fetchServerEpisodes.mockImplementation(async ({ season }: { season: number }) => ({
      episodes: [{
        id: `tt14986406:${season}:1`,
        mediaId: "tt14986406",
        seasonNumber: season,
        episodeNumber: 1,
        title: `S${season}E1`,
      }],
      numbering: "cinemeta",
      guideVersion: "2",
    }));

    const view = render(<Detail />);
    await waitFor(() => expect(fetchServerSeasons).toHaveBeenCalledTimes(1));
    expect(useStreamsMock.mock.calls.every((call) => call[0] == null)).toBe(true);
    expect(fetchServerEpisodes).not.toHaveBeenCalled();

    await act(async () => {
      resolveSeasons(serverSeasonGuide([13, 13, 14, 10]));
    });
    await waitFor(() => {
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-season", "1");
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-episode", "7");
      expect(useStreamsMock).toHaveBeenLastCalledWith(
        "tt14986406",
        "series",
        1,
        7,
        "Sennen Kessen-hen",
        2022,
        mockServices.indexers,
        mockServices.debrid,
        false,
      );
    });
    expect(fetchServerEpisodes).not.toHaveBeenCalledWith(
      expect.objectContaining({ season: 17 }),
    );

    const transitionCall = useStreamsMock.mock.calls.length;
    mockContinueWatching = [continueWatchingEpisode(child, "s19e4")];
    view.rerender(<Detail />);
    await waitFor(() => {
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-season", "3");
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-episode", "4");
    });
    expect(useStreamsMock.mock.calls.slice(transitionCall).every(
      (call) => call[0] == null || (call[0] === "tt14986406" && call[2] === 3 && call[3] === 4),
    )).toBe(true);
    expect(fetchServerEpisodes).not.toHaveBeenCalledWith(
      expect.objectContaining({ season: 19 }),
    );
    expect(storeRecordHistory).not.toHaveBeenCalled();
    expect(testLocalStorage.getItem("ds_episode_overrides")).toBeNull();
  });

  it("does not mount the real picker while stale child coordinates await validation", async () => {
    const child = showTybwChildWithHistory("s17e7");
    episodePickerMode.real = true;
    let resolveDetailSeasons!: (value: ReturnType<typeof serverSeasonGuide>) => void;
    let detailGuideReleased = false;
    let seasonsRequestCount = 0;
    fetchServerSeasons.mockImplementation(() => {
      seasonsRequestCount += 1;
      if (seasonsRequestCount === 1) {
        return new Promise((resolve) => {
          resolveDetailSeasons = resolve;
        });
      }
      if (!detailGuideReleased) {
        resolveDetailSeasons(serverSeasonGuide([13, 13, 14, 10]));
        return new Promise((resolve) => {
          resolveDetailSeasons = resolve;
        });
      }
      return Promise.resolve(serverSeasonGuide([13, 13, 14, 10]));
    });
    fetchServerEpisodes.mockImplementation(async ({ season }: { season: number }) => ({
      episodes: [{
        id: `tt14986406:${season}:1`,
        mediaId: "tt14986406",
        seasonNumber: season,
        episodeNumber: 1,
        title: `S${season}E1`,
      }],
      numbering: "cinemeta",
      guideVersion: "2",
    }));

    render(<Detail />);
    await waitFor(() => expect(fetchServerSeasons).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetchServerEpisodes).not.toHaveBeenCalledWith(
      expect.objectContaining({ season: 17 }),
    );
    expect(fetchServerSeasons).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Loading the episode guide…")).toBeInTheDocument();
    expect(useStreamsMock.mock.calls.every((call) => call[0] == null)).toBe(true);

    await act(async () => {
      detailGuideReleased = true;
      resolveDetailSeasons(serverSeasonGuide([13, 13, 14, 10]));
    });
    await waitFor(() => expect(fetchServerSeasons).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Season 1" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(useStreamsMock).toHaveBeenLastCalledWith(
        "tt14986406",
        "series",
        1,
        7,
        child.title,
        2022,
        mockServices.indexers,
        mockServices.debrid,
        false,
      );
    });
    expect(fetchServerEpisodes).not.toHaveBeenCalledWith(
      expect.objectContaining({ season: 17 }),
    );
    expect(storeRecordHistory).not.toHaveBeenCalled();
    expect(testLocalStorage.getItem("ds_episode_overrides")).toBeNull();
  });

  it("retries a failed child guide without exposing stale episode sources", async () => {
    const child = showTybwChildWithHistory("s17e7");
    episodePickerMode.real = true;
    let resolveRetry!: (value: ReturnType<typeof serverSeasonGuide>) => void;
    fetchServerSeasons
      .mockRejectedValueOnce(new Error("temporary guide outage"))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRetry = resolve;
      }))
      .mockResolvedValue(serverSeasonGuide([13, 13, 14, 10]));
    fetchServerEpisodes.mockImplementation(async ({ season }: { season: number }) => ({
      episodes: [{
        id: `tt14986406:${season}:1`,
        mediaId: "tt14986406",
        seasonNumber: season,
        episodeNumber: 1,
        title: `S${season}E1`,
      }],
      numbering: "cinemeta",
      guideVersion: "2",
    }));

    render(<Detail />);
    const retry = await screen.findByRole("button", { name: "Retry episode guide" });
    expect(useStreamsMock.mock.calls.every((call) => call[0] == null)).toBe(true);
    expect(fetchServerEpisodes).not.toHaveBeenCalled();

    await userEvent.click(retry);
    expect(screen.getByText("Loading the episode guide…")).toBeInTheDocument();
    expect(useStreamsMock.mock.calls.every((call) => call[0] == null)).toBe(true);
    await act(async () => {
      resolveRetry(serverSeasonGuide([13, 13, 14, 10]));
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Season 1" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(useStreamsMock).toHaveBeenLastCalledWith(
        "tt14986406",
        "series",
        1,
        7,
        child.title,
        2022,
        mockServices.indexers,
        mockServices.debrid,
        false,
      );
    });
    expect(fetchServerSeasons.mock.calls.every(
      ([input]) => input.tmdbId === 215105 && input.imdbId === "tt14986406",
    )).toBe(true);
    expect(fetchServerEpisodes).not.toHaveBeenCalledWith(
      expect.objectContaining({ season: 17 }),
    );
    expect(storeRecordHistory).not.toHaveBeenCalled();
    expect(testLocalStorage.getItem("ds_episode_overrides")).toBeNull();
  });

  it("fails closed instead of guessing E1 when child recovery is unverified", async () => {
    const child = showTybwChildWithHistory("s17e7");
    episodePickerMode.real = true;
    fetchServerSeasons.mockResolvedValue(serverSeasonGuide([13, 13, 14, 10], "1"));
    fetchServerEpisodes.mockResolvedValue({
      episodes: [], numbering: "cinemeta", guideVersion: "1",
    });

    const first = render(<Detail />);
    expect(await screen.findByText(
      "The episode guide isn't available right now. Try again before choosing an episode.",
    )).toBeInTheDocument();
    expect(screen.queryByTestId("episode-picker-selection")).toBeNull();
    expect(useStreamsMock.mock.calls.every((call) => call[0] == null)).toBe(true);
    expect(fetchServerEpisodes).not.toHaveBeenCalled();
    first.unmount();

    vi.clearAllMocks();
    useStreamsMock.mockClear();
    mockContinueWatching = [continueWatchingEpisode(child, "s17e14")];
    fetchServerSeasons.mockReset();
    fetchServerEpisodes.mockReset();
    fetchServerSeasons.mockResolvedValue(serverSeasonGuide([13, 13, 14, 10]));
    fetchServerEpisodes.mockResolvedValue({
      episodes: [], numbering: "cinemeta", guideVersion: "2",
    });

    render(<Detail />);
    expect(await screen.findByText(
      "The episode guide isn't available right now. Try again before choosing an episode.",
    )).toBeInTheDocument();
    expect(useStreamsMock.mock.calls.every((call) => call[0] == null)).toBe(true);
    expect(useStreamsMock).not.toHaveBeenCalledWith(
      "tt14986406", "series", 1, 1,
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
    );
    expect(fetchServerEpisodes).not.toHaveBeenCalled();
    expect(storeRecordHistory).not.toHaveBeenCalled();
    expect(testLocalStorage.getItem("ds_episode_overrides")).toBeNull();
  });

  it("preserves a selected child season that is present in the canonical guide", async () => {
    const child = showTybwChildWithHistory("s17e7");
    fetchServerSeasons.mockResolvedValue(
      serverSeasonGuide([...Array.from({ length: 16 }, () => 1), 8]),
    );
    fetchServerEpisodes.mockResolvedValue({
      episodes: [], numbering: "cinemeta", guideVersion: "2",
    });

    render(<Detail />);
    await waitFor(() => {
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-season", "17");
      expect(screen.getByTestId("episode-picker-selection")).toHaveAttribute("data-episode", "7");
      expect(useStreamsMock).toHaveBeenLastCalledWith(
        "tt14986406", "series", 17, 7,
        child.title, 2022,
        mockServices.indexers, mockServices.debrid, false,
      );
    });
    expect(fetchServerEpisodes).toHaveBeenCalledWith(expect.objectContaining({ season: 17 }));
  });

  it("passes TYBW source coordinates through the real season-pack file guard", async () => {
    mockDetailItem = preview("bleach", {
      type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
    });
    mockDetail = detailState({
      item: mediaItem({
        id: "tt0434665", type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
      }),
      imdbId: "tt0434665",
    });
    const guide = (imdbId: string, counts: number[]) => JSON.stringify({
      meta: {
        id: imdbId,
        type: "series",
        videos: counts.flatMap((count, seasonIndex) =>
          Array.from({ length: count }, (_, episodeIndex) => ({
            id: `${imdbId}:${seasonIndex + 1}:${episodeIndex + 1}`,
            season: seasonIndex + 1,
            number: episodeIndex + 1,
            episode: episodeIndex + 1,
            name: `S${seasonIndex + 1}E${episodeIndex + 1}`,
          })),
        ),
      },
    });
    cinemetaFetch.mockImplementation(async (input: RequestInfo | URL) =>
      new Response(String(input).includes("tt14986406")
        ? guide("tt14986406", [13, 13, 14, 10])
        : guide("tt0434665", Array.from({ length: 16 }, () => 1))),
    );
    const pack = TorrentResult.fromSearch({
      infoHash: "TYBW-PACK",
      title: "Bleach Thousand-Year Blood War Complete",
      sizeBytes: 1_000,
      seeders: 5,
      leechers: 0,
      indexerName: "test",
    });
    mockStreams = {
      ...streamsState(),
      rows: [{ result: pack, cachedOn: "real_debrid" }],
      hasDebrid: true,
    };
    const resolveStream = vi.fn(async () => ({
      streamURL: "https://cdn.example/tybw.mkv",
      fileName: "Bleach.S01E07.mkv",
      codec: "H.264",
    }));
    mockServices.debrid = { hasServices: true, resolveStream };
    mockSettings = { ...defaultSettings(), streamCachedOnly: false };
    streamPickerMode.real = true;
    pickerSelection = { season: 17, episode: 7 };
    testLocalStorage.setItem("ds_episode_overrides", JSON.stringify({
      bleach: pickerSelection,
    }));

    render(<Detail />);
    await waitFor(() => expect(useStreamsMock).toHaveBeenLastCalledWith(
      "tt14986406",
      "series",
      1,
      7,
      "Bleach: Thousand-Year Blood War",
      2022,
      mockServices.indexers,
      mockServices.debrid,
      false,
    ));
    await userEvent.click(screen.getByText("play"));
    await userEvent.click(screen.getByText(pack.title).closest("button")!);

    expect(await screen.findByTestId("player")).toHaveAttribute(
      "data-scrobble-season",
      "1",
    );
    expect(resolveStream).toHaveBeenCalledWith(
      "tybw-pack",
      "real_debrid",
      expect.objectContaining({ season: 1, episode: 7 }),
    );
    expect(screen.queryByText(/Couldn't find S17E07/)).toBeNull();
  });

  it("rejects refresh and try-next after the picker leaves the playing episode", async () => {
    mockDetailItem = preview("bleach", {
      type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
    });
    mockDetail = detailState({
      item: mediaItem({
        id: "tt0434665", type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
      }),
      imdbId: "tt0434665",
    });
    const guide = (imdbId: string, counts: number[]) => JSON.stringify({
      meta: {
        id: imdbId,
        type: "series",
        videos: counts.flatMap((count, seasonIndex) =>
          Array.from({ length: count }, (_, episodeIndex) => ({
            id: `${imdbId}:${seasonIndex + 1}:${episodeIndex + 1}`,
            season: seasonIndex + 1,
            number: episodeIndex + 1,
            episode: episodeIndex + 1,
            name: `S${seasonIndex + 1}E${episodeIndex + 1}`,
          })),
        ),
      },
    });
    cinemetaFetch.mockImplementation(async (input: RequestInfo | URL) =>
      new Response(String(input).includes("tt14986406")
        ? guide("tt14986406", [13, 13, 14, 10])
        : guide("tt0434665", Array.from({ length: 16 }, () => 1))),
    );
    const resolveStream = vi.fn(async () => ({
      streamURL: "https://cdn.example/active.mkv",
      fileName: "Bleach.S01E07.mkv",
      codec: "H.264",
    }));
    mockServices.debrid = { hasServices: true, resolveStream };
    mockStreams.rows = [downloadRow("other-source", 1_000)];
    pickerSelection = { season: 17, episode: 7 };
    testLocalStorage.setItem("ds_episode_overrides", JSON.stringify({
      bleach: pickerSelection,
    }));

    render(<Detail />);
    await waitFor(() => expect(useStreamsMock).toHaveBeenLastCalledWith(
      "tt14986406", "series", 1, 7,
      "Bleach: Thousand-Year Blood War", 2022,
      mockServices.indexers, mockServices.debrid, false,
    ));
    await userEvent.click(screen.getByText("play"));
    await userEvent.click(screen.getByTestId("resolve-and-play-stream"));
    expect(await screen.findByTestId("player")).toBeInTheDocument();
    resolveStream.mockClear();

    pickerSelection = { season: 2, episode: 1 };
    await userEvent.click(screen.getByTestId("pick-episode"));
    await waitFor(() => expect(screen.getByTestId("episode-picker-selection"))
      .toHaveAttribute("data-season", "2"));

    await expect(capturedRefreshCurrentSource?.(88, {
      paused: false, volume: 1, muted: false, playbackRate: 1,
    })).rejects.toThrow(
      "Return to the episode that is currently playing before refreshing its source.",
    );
    await expect(capturedTryNextSource?.()).rejects.toThrow(
      "Return to the episode that is currently playing before trying another source.",
    );
    expect(resolveStream).not.toHaveBeenCalled();
  });

  it("marks all 416 canonical original and TYBW display episodes", async () => {
    mockDetailItem = preview("bleach", {
      type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
    });
    mockDetail = detailState({
      item: mediaItem({
        id: "tt0434665", type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
      }),
      imdbId: "tt0434665",
    });
    const originalCounts = [20, 21, 22, 28, 18, 22, 20, 16, 22, 16, 7, 17, 36, 51, 26, 24];
    const sequelCounts = [13, 13, 14, 10];
    const guide = (imdbId: string, counts: number[]) => JSON.stringify({
      meta: {
        id: imdbId,
        type: "series",
        videos: counts.flatMap((count, seasonIndex) =>
          Array.from({ length: count }, (_, episodeIndex) => ({
            id: `${imdbId}:${seasonIndex + 1}:${episodeIndex + 1}`,
            season: seasonIndex + 1,
            number: episodeIndex + 1,
            episode: episodeIndex + 1,
            name: `${imdbId} S${seasonIndex + 1}E${episodeIndex + 1}`,
          })),
        ),
      },
    });
    cinemetaFetch.mockImplementation(async (input: RequestInfo | URL) =>
      new Response(String(input).includes("tt14986406")
        ? guide("tt14986406", sequelCounts)
        : guide("tt0434665", originalCounts)),
    );
    const mergedTmdbEpisodes = vi.fn(async () =>
      Array.from({ length: 50 }, (_, index) => ({
        id: `wrong-${index + 1}`, mediaId: "tmdb-30984", seasonNumber: 2,
        episodeNumber: index + 1, title: "Merged Blood War",
      })),
    );
    mockServices.tmdb = { getEpisodes: mergedTmdbEpisodes };
    const displayCounts = [...originalCounts, ...sequelCounts];
    loadCanonicalEpisodesMock.mockImplementation(async (input: { season: number }) =>
      Array.from({ length: displayCounts[input.season - 1] ?? 0 }, (_, index) => ({
        id: `display-${input.season}-${index + 1}`,
        mediaId: input.season >= 17 ? "tt14986406" : "tt0434665",
        seasonNumber: input.season,
        episodeNumber: index + 1,
        title: `Display S${input.season}E${index + 1}`,
      })),
    );

    render(<Detail />);
    await waitFor(() => expect(screen.getByTestId("episode-picker-selection"))
      .toBeInTheDocument());
    await userEvent.click(screen.getByTestId("mark-series-watched"));

    await waitFor(() => expect(storeRecordHistory).toHaveBeenCalledTimes(416));
    expect(loadCanonicalEpisodesMock).toHaveBeenCalledTimes(20);
    expect(mergedTmdbEpisodes).not.toHaveBeenCalled();
    expect(storeRecordHistory).toHaveBeenCalledWith(expect.objectContaining({
      episodeId: "s17e1",
      completed: true,
    }));
  });

  it("does not persist partial watched state when a middle season guide fails", async () => {
    mockDetailItem = preview("bleach", {
      type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
    });
    mockDetail = detailState({
      item: mediaItem({
        id: "tt0434665", type: "series", title: "Bleach", year: 2004, tmdbId: 30984,
      }),
      imdbId: "tt0434665",
    });
    serverModeOn = true;
    mockServices.tmdb = {};
    fetchServerSeasons.mockResolvedValue({
      seasons: Array.from({ length: 20 }, (_, index) => ({
        id: index + 1,
        seasonNumber: index + 1,
        name: `Season ${index + 1}`,
        episodeCount: 1,
      })),
      numbering: "cinemeta",
      guideVersion: "2",
    });
    fetchServerEpisodes.mockImplementation(async ({ season }: { season: number }) => {
      if (season === 10) throw new Error("middle season unavailable");
      return {
        episodes: [{
          id: `display-${season}-1`,
          mediaId: season >= 17 ? "tt14986406" : "tt0434665",
          seasonNumber: season,
          episodeNumber: 1,
          title: `Display S${season}E1`,
        }],
        numbering: "cinemeta",
        guideVersion: "2",
      };
    });

    render(<Detail />);
    await waitFor(() => expect(screen.getByTestId("episode-picker-selection"))
      .toBeInTheDocument());
    await userEvent.click(screen.getByTestId("mark-series-watched"));

    await waitFor(() => expect(loadCanonicalEpisodesMock).toHaveBeenCalledTimes(20));
    await act(async () => { await Promise.resolve(); });
    expect(storeRecordHistory).not.toHaveBeenCalled();
  });

  it("does not enqueue a partial whole-show download when a middle season guide fails", async () => {
    mockDetailItem = preview("generic-show", {
      type: "series", title: "Generic show", year: 2020, tmdbId: 42,
    });
    mockDetail = detailState({
      item: mediaItem({
        id: "tt7654321", type: "series", title: "Generic show", year: 2020, tmdbId: 42,
      }),
      imdbId: "tt7654321",
    });
    tauriState.on = true;
    tauriState.desktop = true;
    mockStreams.rows = [downloadRow("Generic source", 1_000)];
    const getEpisodes = vi.fn(async (_tmdbId: number, season: number) => {
      if (season === 10) throw new Error("middle season unavailable");
      return [{
        id: `generic-${season}-1`,
        mediaId: "tt7654321",
        seasonNumber: season,
        episodeNumber: 1,
        title: `Generic S${season}E1`,
      }];
    });
    mockServices = {
      ...mockServices,
      tmdb: {
        getSeasons: vi.fn(async () => Array.from({ length: 20 }, (_, index) => ({
          id: index + 1,
          seasonNumber: index + 1,
          name: `Season ${index + 1}`,
          episodeCount: 1,
        }))),
        getEpisodes,
      },
      indexers: {
        searchAll: vi.fn(async () => [TorrentResult.fromSearch({
          infoHash: "BATCH-SOURCE",
          title: "Generic episode",
          sizeBytes: 1_000,
          seeders: 1,
          leechers: 0,
          indexerName: "test",
        })]),
      },
      debrid: { hasServices: true },
    };
    cinemetaFetch.mockRejectedValue(new Error("generic Cinemeta unavailable"));

    render(<Detail />);
    await waitFor(() => expect(screen.getByTestId("episode-picker-selection"))
      .toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "download" }));
    await userEvent.click(screen.getByRole("button", { name: "Whole show" }));

    await waitFor(() => expect(loadCanonicalEpisodesMock).toHaveBeenCalledTimes(20));
    expect(await screen.findByText("The episode guide could not be loaded."))
      .toBeInTheDocument();
    expect(downloadsRuntime.enqueueSeason).not.toHaveBeenCalled();
  });

  it("renders hero, omdb, stream picker, cast rail and related", () => {
    mockDetail = detailState({
      cast: [{ id: 1, name: "Actor", character: "Role", profilePath: null } as any],
      related: [preview("rel1")],
    });
    render(<Detail />);
    expect(screen.getByTestId("hero")).toBeInTheDocument();
    expect(screen.getByTestId("hero-title").textContent).toBe("The Movie");
    expect(screen.getByTestId("omdb").getAttribute("data-imdb")).toBe("tt100");
    expect(screen.getByTestId("omdb").closest('[data-testid="hero"]')).not.toBeNull();
    expect(screen.getByTestId("streampicker")).toBeInTheDocument();
    expect(screen.getByTestId("castrail").getAttribute("data-count")).toBe("1");
    expect(screen.getByText("related-rel1")).toBeInTheDocument();
  });

  it("refreshes Continue Watching once when a player session closes", async () => {
    render(<Detail />);
    await userEvent.click(screen.getByTestId("play-stream"));
    expect(await screen.findByTestId("player")).toBeInTheDocument();

    await userEvent.click(screen.getByText("report-progress"));
    expect(recordResume).toHaveBeenCalledWith(
      createProgressWriteQueue,
      mockDetailItem,
      80,
      100,
      null,
      undefined,
    );
    await userEvent.click(screen.getByText("report-ended"));
    expect(recordResume).toHaveBeenLastCalledWith(
      createProgressWriteQueue,
      mockDetailItem,
      100,
      100,
      null,
      undefined,
    );
    await userEvent.click(screen.getByText("close-player"));

    await waitFor(() => expect(refreshContinueWatching).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("player")).not.toBeInTheDocument();
  });

  it("reads Continue Watching when the player is gone, not when a timer says so", async () => {
    render(<Detail />);
    await userEvent.click(screen.getByTestId("play-stream"));
    expect(await screen.findByTestId("player")).toBeInTheDocument();
    let playerWasGone = false;
    refreshContinueWatching.mockImplementationOnce(async () => {
      playerWasGone = screen.queryByTestId("player") == null;
    });

    // The player hands in its last place and tracks while it unmounts. A slow
    // phone can run a timer before that.
    fireEvent.click(screen.getByText("close-player"));

    expect(refreshContinueWatching).toHaveBeenCalledTimes(1);
    expect(playerWasGone).toBe(true);
  });

  it("omits the hero when the detail item is null (no metadata yet)", () => {
    mockDetail = detailState({ item: null });
    render(<Detail />);
    expect(screen.queryByTestId("hero")).toBeNull();
    // The stream picker still renders even without metadata.
    expect(screen.getByTestId("streampicker")).toBeInTheDocument();
  });

  it("is a modal dialog and closes the main Detail overlay with Escape", async () => {
    render(<Detail />);
    const dialog = screen.getByRole("dialog", { name: "Selected details" });
    expect(dialog).toHaveAttribute("aria-modal", "true");

    await userEvent.keyboard("{Escape}");
    expect(closeDetail).toHaveBeenCalledTimes(1);
  });

  it("series: streams open on a dedicated page, not inline at the bottom", async () => {
    mockDetailItem = preview("s1", { type: "series", title: "The Series", tmdbId: 200 });
    mockDetail = detailState({ item: mediaItem({ type: "series", id: "s1", tmdbId: 200 }) });
    render(<Detail />);
    // For a series the picker is NOT inline - it lives on its own page.
    expect(screen.queryByTestId("streampicker")).not.toBeInTheDocument();
    // Picking an episode opens the dedicated streams page.
    const episodeTrigger = screen.getByTestId("pick-episode");
    await userEvent.click(episodeTrigger);
    const streamsDialog = screen.getByRole("dialog", { name: /Streams/ });
    expect(streamsDialog).toBeInTheDocument();
    expect(streamsDialog.parentElement).toBe(document.body);
    expect(streamsDialog).toHaveFocus();
    expect(screen.getByTestId("streampicker")).toBeInTheDocument();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: /Episodes/ })).toHaveFocus();
    // "‹ Episodes" back button returns to the episode list (closes the page).
    await userEvent.click(screen.getByRole("button", { name: /Episodes/ }));
    expect(screen.queryByTestId("streampicker")).not.toBeInTheDocument();
    expect(episodeTrigger).toHaveFocus();
  });

  it("routes the source page open, close, and Escape controls through app history", async () => {
    mockDetailItem = preview("s1", { type: "series", title: "The Series", tmdbId: 200 });
    mockDetail = detailState({ item: mediaItem({ type: "series", id: "s1", tmdbId: 200 }) });
    render(<Detail />);

    await userEvent.click(screen.getByTestId("pick-episode"));
    expect(openDetailSources).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: /Episodes/ }));
    expect(closeDetailSources).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.keyboard("{Escape}");
    expect(closeDetailSources).toHaveBeenCalledTimes(2);
    expect(closeDetail).not.toHaveBeenCalled();
  });

  it("restores movie Detail semantics after the body-level player closes", async () => {
    render(<Detail />);
    const detail = screen.getByRole("dialog", { name: "Selected details" });
    const chrome = detail.querySelector(":scope > .detail-sticky-chrome");
    const content = detail.querySelector(":scope > .detail-inner");
    await userEvent.click(screen.getByTestId("play-stream"));
    const player = await screen.findByTestId("player");
    expect(player.parentElement).toBe(document.body);
    expect(player.closest("[inert], [aria-hidden='true']")).toBeNull();
    expect(detail).not.toHaveAttribute("aria-modal");
    for (const region of [chrome, content]) {
      expect(region).toHaveAttribute("inert");
      expect(region).toHaveAttribute("aria-hidden", "true");
    }
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "play-stream" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "close-player" }));
    expect(detail).toHaveAttribute("aria-modal", "true");
    for (const region of [chrome, content]) {
      expect(region).not.toHaveAttribute("inert");
      expect(region).not.toHaveAttribute("aria-hidden");
    }
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "play-stream" })).toBeEnabled();
    expect(closeDetail).not.toHaveBeenCalled();
  });

  it("keeps the nested trailer active and restores Detail when it closes", async () => {
    mockServices.tmdb = { getTrailer: vi.fn(async () => "synthetic-trailer") };
    render(<Detail />);
    const detail = screen.getByRole("dialog", { name: "Selected details" });
    await userEvent.click(await screen.findByRole("button", { name: "Watch trailer" }));
    const trailer = screen.getByRole("dialog", { name: "Trailer: Selected" });
    expect(detail).toContainElement(trailer);
    expect(detail).not.toHaveAttribute("aria-modal");
    expect(trailer).toHaveAttribute("aria-modal", "true");
    expect(trailer.closest("[inert], [aria-hidden='true']")).toBeNull();
    expect(detail.querySelector(".detail-inner")).toHaveAttribute("inert");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Close trailer" }));
    expect(screen.queryByRole("dialog", { name: "Trailer: Selected" })).toBeNull();
    expect(detail).toHaveAttribute("aria-modal", "true");
    expect(detail.querySelector(".detail-inner")).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
    expect(closeDetail).not.toHaveBeenCalled();
    expect(closeTrailer).toHaveBeenCalledTimes(1);
  });

  it("restores streams portal ownership and preserves pre-existing inert content", async () => {
    mockDetailItem = preview("s1", { type: "series", title: "The Series", tmdbId: 200 });
    mockDetail = detailState({ item: mediaItem({ type: "series", id: "s1", tmdbId: 200 }) });
    render(<Detail />);
    const detail = screen.getByRole("dialog", { name: "The Series details" });
    const chrome = detail.querySelector(".detail-sticky-chrome")!;
    const content = detail.querySelector(".detail-inner")!;
    chrome.setAttribute("inert", "");
    await userEvent.click(screen.getByTestId("pick-episode"));
    const streams = screen.getByRole("dialog", { name: /Streams/ });
    expect(detail).not.toHaveAttribute("aria-modal");
    expect(streams).toHaveAttribute("aria-modal", "true");
    expect(streams.parentElement).toBe(document.body);
    expect(streams.closest("[inert], [aria-hidden='true']")).toBeNull();
    expect(content).toHaveAttribute("inert");
    expect(content).toHaveAttribute("aria-hidden", "true");
    await userEvent.click(screen.getByRole("button", { name: /Episodes/ }));
    expect(detail).toHaveAttribute("aria-modal", "true");
    expect(chrome).toHaveAttribute("inert");
    expect(content).not.toHaveAttribute("inert");
    expect(content).not.toHaveAttribute("aria-hidden");
    expect(screen.getByTestId("pick-episode")).toBeEnabled();
  });

  it("inerts and restores both Detail content regions around the streams portal", async () => {
    mockDetailItem = preview("s1", { type: "series", title: "The Series", tmdbId: 200 });
    mockDetail = detailState({ item: mediaItem({ type: "series", id: "s1", tmdbId: 200 }) });
    render(<Detail />);

    const detailDialog = screen.getByRole("dialog", { name: "The Series details" });
    const stickyChrome = detailDialog.querySelector<HTMLElement>(
      ":scope > .detail-sticky-chrome",
    );
    const detailInner = detailDialog.querySelector<HTMLElement>(":scope > .detail-inner");
    expect(stickyChrome).not.toHaveAttribute("inert");
    expect(detailInner).not.toHaveAttribute("inert");

    await userEvent.click(screen.getByTestId("pick-episode"));
    expect(stickyChrome).toHaveAttribute("inert");
    expect(detailInner).toHaveAttribute("inert");

    await userEvent.click(screen.getByRole("button", { name: /Episodes/ }));
    expect(stickyChrome).not.toHaveAttribute("inert");
    expect(detailInner).not.toHaveAttribute("inert");
  });

  it("closes the streams page before the player opens", async () => {
    mockDetailItem = preview("s1", { type: "series", title: "The Series", tmdbId: 200 });
    mockDetail = detailState({ item: mediaItem({ type: "series", id: "s1", tmdbId: 200 }) });
    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.click(screen.getByTestId("play-stream"));
    expect(await screen.findByTestId("player")).toBeInTheDocument();

    expect(screen.queryByRole("dialog", { name: /Streams/ })).not.toBeInTheDocument();
    expect(screen.getByTestId("player")).toBeInTheDocument();
  });

  it("closes the streams page on Escape when no player is mounted", async () => {
    mockDetailItem = preview("s1", { type: "series", title: "The Series", tmdbId: 200 });
    mockDetail = detailState({ item: mediaItem({ type: "series", id: "s1", tmdbId: 200 }) });
    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    expect(screen.getByRole("dialog", { name: /Streams/ })).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Streams/ })).not.toBeInTheDocument(),
    );
  });

  it("renders the AI analysis only when the provider exposes analyzeTitle", () => {
    mockServices.ai = { analyzeTitle: vi.fn() };
    render(<Detail />);
    expect(screen.getByTestId("analysis")).toBeInTheDocument();
  });

  it("omits AI analysis and its upsell when no analyzeTitle provider is configured", () => {
    mockServices.ai = null;
    render(<Detail />);
    expect(screen.queryByTestId("analysis")).toBeNull();
    expect(screen.queryByText(/Add an AI provider/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Settings" })).not.toBeInTheDocument();
  });

  it("reflects watchlist membership in the hero", () => {
    inWatchlistResult = true;
    render(<Detail />);
    expect(screen.getByTestId("hero-inwl").textContent).toBe("true");
  });

  it("marks and unmarks an episode through history without touching continue watching", async () => {
    mockDetailItem = preview("s1", {
      type: "series",
      title: "The Series",
      tmdbId: 200,
    });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "The Series", tmdbId: 200 }),
    });
    render(<Detail />);

    await userEvent.click(screen.getByTestId("mark-episode-watched"));
    await waitFor(() =>
      expect(storeRecordHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaId: "s1",
          episodeId: "s1e2",
          progressSeconds: 1,
          durationSeconds: 1,
          completed: true,
        }),
      ),
    );
    await userEvent.click(screen.getByTestId("mark-episode-unwatched"));
    await waitFor(() =>
      expect(deleteHistory).toHaveBeenCalledWith("s1", "s1e2"),
    );
    expect(recordResume).not.toHaveBeenCalled();
    expect(refreshContinueWatching).not.toHaveBeenCalled();
  });

  it("keeps a finished title's remembered audio when it is played again", async () => {
    // Continue Watching drops a finished title, but its own history row still
    // holds the audio chosen last time.
    mockContinueWatching = [];
    movieHistory = {
      mediaId: "m1",
      episodeId: null,
      progressSeconds: 300,
      durationSeconds: 300,
      completed: true,
      preferredAudioId: "1",
      preferredAudioLang: "fra",
    };
    mockCached = {
      stream: {
        fileName: "movie.mp4",
        streamURL: "https://cdn/movie.mp4",
        codec: "H.264",
      },
    };
    render(<Detail />);
    await screen.findByRole("button", { name: "Mark unwatched" });
    await userEvent.click(screen.getByText("play"));

    const player = await screen.findByTestId("player");
    expect(player).toHaveAttribute("data-saved-audio-lang", "fra");
    expect(player).toHaveAttribute("data-start-position", "0");
  });

  it("keeps a movie's resume point when it is marked watched and unwatched", async () => {
    movieHistory = {
      mediaId: "m1",
      episodeId: null,
      progressSeconds: 1200,
      durationSeconds: 6000,
      completed: false,
      lastWatched: "2026-02-01T00:00:00.000Z",
      streamQuality: "480p",
    };
    render(<Detail />);
    for (const [button, completed] of [["Mark watched", true], ["Mark unwatched", false]] as const) {
      await userEvent.click(await screen.findByRole("button", { name: button }));
      await waitFor(() =>
        expect(storeRecordHistory).toHaveBeenLastCalledWith(
          expect.objectContaining({
            mediaId: "m1",
            episodeId: null,
            progressSeconds: 1200,
            durationSeconds: 6000,
            completed,
            lastWatched: "2026-02-01T00:00:00.000Z",
            streamQuality: "480p",
          }),
        ),
      );
    }
    expect(await screen.findByRole("button", { name: "Mark watched" })).toBeInTheDocument();
    expect(deleteHistory).not.toHaveBeenCalled();
    expect(refreshContinueWatching).not.toHaveBeenCalled();
  });

  it("drops a queued episode's card once its title is left, not while it is open", async () => {
    mockDetailItem = preview("s1", { type: "series", title: "The Series", tmdbId: 200 });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "The Series", tmdbId: 200 }),
    });
    mockContinueWatching = [{
      mediaId: "s1",
      episodeId: "s1e2",
      progressSeconds: 0,
      durationSeconds: null,
      completed: false,
      queuedNext: true,
      lastWatched: "2026-02-01T00:00:00.000Z",
      preview: mockDetailItem,
    }];
    const { unmount } = render(<Detail />);
    await userEvent.click(screen.getByTestId("mark-episode-watched"));
    await waitFor(() => expect(storeRecordHistory).toHaveBeenCalled());
    await waitFor(() => expect(listHistoryForMedia).toHaveBeenCalledTimes(2));
    expect(refreshContinueWatching).not.toHaveBeenCalled();
    unmount();
    expect(refreshContinueWatching).toHaveBeenCalledTimes(1);
  });

  it("marks and unmarks a movie through its completed history row", async () => {
    render(<Detail />);

    await userEvent.click(await screen.findByRole("button", { name: "Mark watched" }));
    await waitFor(() =>
      expect(storeRecordHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaId: "m1",
          episodeId: null,
          progressSeconds: 1,
          durationSeconds: 1,
          completed: true,
        }),
      ),
    );
    expect(await screen.findByRole("button", { name: "Mark unwatched" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await userEvent.click(screen.getByRole("button", { name: "Mark unwatched" }));
    await waitFor(() => expect(deleteHistory).toHaveBeenCalledWith("m1", null));
    expect(await screen.findByRole("button", { name: "Mark watched" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});

describe("Detail actions", () => {
  it("owns one accessible Back control as direct sticky chrome and closes through it", async () => {
    render(<Detail />);
    const dialog = screen.getByRole("dialog", { name: "Selected details" });
    const backButtons = screen.getAllByRole("button", { name: "Back" });
    const back = backButtons[0];
    const stickyChrome = back.parentElement;

    expect(backButtons).toHaveLength(1);
    expect(stickyChrome).toHaveClass("detail-sticky-chrome");
    expect(stickyChrome?.parentElement).toBe(dialog);
    expect(dialog.firstElementChild).toBe(stickyChrome);

    await userEvent.click(back);
    expect(closeDetail).toHaveBeenCalledTimes(1);
  });

  it("declares sticky safe-area placement in the Detail scroll container", () => {
    const detailCss = readFileSync("src/screens/Detail.css", "utf8");
    const detailRule = detailCss.match(/\.detail\s*\{([^}]*)\}/)?.[1] ?? "";
    const chromeRule = detailCss.match(/\.detail-sticky-chrome\s*\{([^}]*)\}/)?.[1] ?? "";
    const backRule = detailCss.match(/\.detail-back\s*\{([^}]*)\}/)?.[1] ?? "";

    expect(detailRule).toMatch(/overflow-y:\s*auto;/);
    expect(chromeRule).toMatch(/position:\s*sticky;/);
    expect(chromeRule).toMatch(
      /top:\s*max\(var\(--sp-lg\),\s*var\(--safe-area-top\)\);/,
    );
    expect(chromeRule).toMatch(
      /left:\s*max\(var\(--sp-lg\),\s*var\(--safe-area-left\)\);/,
    );
    expect(chromeRule).toMatch(/z-index:\s*[1-9]\d*;/);
    expect(chromeRule).toMatch(/height:\s*0;/);
    expect(chromeRule).toMatch(/pointer-events:\s*none;/);
    expect(backRule).toMatch(/pointer-events:\s*auto;/);
  });

  it("toggles the watchlist for the selected item", async () => {
    render(<Detail />);
    await userEvent.click(screen.getByText("toggle-wl"));
    expect(toggleWatchlist).toHaveBeenCalledWith(
      expect.objectContaining({ id: "m1" }),
    );
  });

  it("saves the title to Library from its page", async () => {
    // The saved list holds the title once it has been added.
    listLibrary.mockImplementation(async () =>
      addToLibrary.mock.calls.length > 0
        ? [{ id: "entry-1", mediaId: "m1", folderId: "system-favorites", listType: "favorites" }]
        : [],
    );
    render(<Detail />);
    await userEvent.click(await screen.findByRole("button", { name: "Library" }));
    expect(addToLibrary).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        mediaId: "m1",
        listType: "favorites",
        folderId: null,
        preview: expect.objectContaining({ id: "m1" }),
      }),
    );
    expect(await screen.findByRole("button", { name: "In Library" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("opens the section the stream picker asks for", async () => {
    render(<Detail />);
    await userEvent.click(screen.getByText("open-settings"));
    expect(openSettingsSection).toHaveBeenCalledExactlyOnceWith("sources");
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(["movie", "episode"] as const)(
    "opens Providers once after an Invalid API token %s resolution without playing",
    async (kind) => {
      serverModeOn = true;
      streamPickerMode.real = true;
      mockSettings = { ...defaultSettings(), streamCachedOnly: false };
      const source = TorrentResult.fromSearch({
        infoHash: "A".repeat(40),
        title: kind === "movie" ? "Movie.1080p.mp4" : "Show.S01E03.1080p.mp4",
        sizeBytes: 1_000,
        seeders: 5,
        leechers: 0,
        indexerName: "Test source",
      });
      mockStreams = {
        ...streamsState(),
        rows: [{ result: source, cachedOn: null, cacheStatus: "unavailable" }],
      };
      resolveServerStream.mockRejectedValueOnce(new Error("Invalid API token"));
      if (kind === "episode") {
        mockDetailItem = preview("s1", { type: "series" });
        mockDetail = detailState({ item: mediaItem({ type: "series" }) });
        fetchServerSeasons.mockResolvedValue(serverSeasonGuide([3]));
        fetchServerEpisodes.mockResolvedValue({ episodes: [], numbering: "tmdb" });
      }

      render(<Detail />);
      if (kind === "episode") await userEvent.click(screen.getByTestId("pick-episode"));
      await userEvent.click(screen.getByText(source.title).closest("button")!);

      expect(await screen.findByText("Invalid API token")).toBeInTheDocument();
      expect(resolveServerStream).toHaveBeenCalledTimes(1);
      await userEvent.click(screen.getByRole("button", { name: "Check provider" }));
      expect(openSettingsSection).toHaveBeenCalledExactlyOnceWith("debrid");
      expect(navigate).not.toHaveBeenCalled();
      expect(openDetailPlayer).not.toHaveBeenCalled();
      expect(screen.queryByTestId("player")).toBeNull();
    },
  );

  it("opens the section the episode stream picker asks for", async () => {
    mockDetailItem = preview("s1", { type: "series" });
    mockDetail = detailState({ item: mediaItem({ type: "series" }) });
    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.click(screen.getByText("open-settings"));
    expect(openSettingsSection).toHaveBeenCalledExactlyOnceWith("sources");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("forwards a related-item click to openDetail", async () => {
    mockDetail = detailState({ related: [preview("rel9")] });
    render(<Detail />);
    await userEvent.click(screen.getByText("related-rel9"));
    expect(openDetail).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rel9" }),
    );
  });
});

describe("Detail play", () => {
  it("opens API keys when the title cannot be resolved to a searchable id", async () => {
    mockDetail = detailState({ imdbId: null });
    mockStreams = { ...streamsState(), missingImdbId: true };
    render(<Detail />);

    await userEvent.click(screen.getByText("play"));
    expect(openSettingsSection).toHaveBeenCalledExactlyOnceWith("keys");
  });

  it("labels Play as Resume when there is saved progress", () => {
    mockContinueWatching = [{
      mediaId: "m1",
      episodeId: null,
      progressSeconds: 23,
      durationSeconds: 4_000,
      completed: false,
    }];
    render(<Detail />);
    expect(screen.getByTestId("hero-play-label")).toHaveTextContent("Resume");
  });

  it("keeps the Play label for a finished or unstarted title", () => {
    mockContinueWatching = [{
      mediaId: "m1",
      episodeId: null,
      progressSeconds: 3_990,
      durationSeconds: 4_000,
      completed: true,
    }];
    const { unmount } = render(<Detail />);
    expect(screen.getByTestId("hero-play-label")).toHaveTextContent("Play");
    unmount();
    mockContinueWatching = [];
    render(<Detail />);
    expect(screen.getByTestId("hero-play-label")).toHaveTextContent("Play");
  });

  it("opens Providers when Play is pressed with no debrid service", async () => {
    mockStreams = { ...streamsState(), hasDebrid: false };
    render(<Detail />);

    await userEvent.click(screen.getByText("play"));
    expect(openSettingsSection).toHaveBeenCalledExactlyOnceWith("debrid");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("keeps pending metadata out of the missing-id setup route until it settles", async () => {
    const scrollIntoView = vi.fn();
    const orig = document.getElementById.bind(document);
    const getElementByIdSpy = vi.spyOn(document, "getElementById").mockImplementation((id) => {
      const el = orig(id);
      if (el) (el as any).scrollIntoView = scrollIntoView;
      return el;
    });
    mockDetail = { ...detailState({ imdbId: null }), loading: true };
    mockStreams = { ...streamsState(), missingImdbId: true };
    const { rerender } = render(<Detail />);

    expect(screen.getByTestId("hero-play-label")).toHaveTextContent("Play");
    expect(useStreamsMock).toHaveBeenLastCalledWith(
      null,
      "movie",
      null,
      null,
      "Selected",
      2020,
      mockServices.indexers,
      mockServices.debrid,
      true,
    );
    await userEvent.click(screen.getByText("play"));
    expect(openSettingsSection).not.toHaveBeenCalled();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());

    mockDetail = { ...mockDetail, loading: false };
    rerender(<Detail />);

    expect(screen.getByTestId("hero-play-label")).toHaveTextContent("Set up streaming");
    expect(useStreamsMock).toHaveBeenLastCalledWith(
      null,
      "movie",
      null,
      null,
      "Selected",
      2020,
      mockServices.indexers,
      mockServices.debrid,
      false,
    );
    await userEvent.click(screen.getByText("play"));
    expect(openSettingsSection).toHaveBeenCalledExactlyOnceWith("keys");
    getElementByIdSpy.mockRestore();
  });

  it("moves focus to the stream list it reveals, without a competing scroll", async () => {
    streamPickerMode.real = true;
    const scrollIntoView = vi.fn();
    const orig = document.getElementById.bind(document);
    const byId = vi.spyOn(document, "getElementById").mockImplementation((id) => {
      const el = orig(id);
      if (el) (el as any).scrollIntoView = scrollIntoView;
      return el;
    });
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      render(<Detail />);
      await userEvent.click(screen.getByText("play"));
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      const heading = screen.getByRole("heading", { name: "Available streams" });
      expect(document.activeElement).toBe(heading);
      // The scroll is the only movement: focusing must not jump the page first.
      expect(focus.mock.calls.find(([, ], i) => focus.mock.instances[i] === heading))
        .toEqual([{ preventScroll: true }]);
    } finally {
      focus.mockRestore();
      byId.mockRestore();
      streamPickerMode.real = false;
    }
  });

  it("scrolls to the stream picker when there is no cached resolution", async () => {
    const scrollIntoView = vi.fn();
    const orig = document.getElementById.bind(document);
    vi.spyOn(document, "getElementById").mockImplementation((id) => {
      const el = orig(id);
      if (el) (el as any).scrollIntoView = scrollIntoView;
      return el;
    });
    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  });

  it("uses movie metadata in player chrome and keeps the resolved filename in diagnostics", async () => {
    mockSettings = {
      transcode: false,
      ratingScale: "thumbs",
      defaultAudioLanguage: "ja",
      defaultSubtitleLanguage: "en",
      defaultSubtitleBehavior: "preferred",
      defaultPlaybackSpeed: 1.25,
      defaultVolume: 40,
      rememberPerTitleTrackChoices: false,
    };
    mockDetail = detailState({
      item: mediaItem({
        backdropPath: "/backdrop.jpg",
        posterPath: "/poster.jpg",
        overview: "A movie overview.",
      }),
    });
    mockCached = {
      stream: {
        fileName: "movie.mp4",
        streamURL: "https://cdn/movie.mp4",
        codec: "H.264",
      },
    };
    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    await waitFor(() => {
      expect(screen.getByTestId("player")).toBeInTheDocument();
    });
    expect(screen.getByTestId("player").getAttribute("data-title")).toBe(
      "The Movie (2020)",
    );
    expect(screen.getByTestId("player")).toHaveAttribute("data-source-file", "movie.mp4");
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-engine",
      "webview-direct",
    );
    expect(screen.getByTestId("player")).toHaveAttribute("data-pause-year", "2020");
    expect(screen.getByTestId("player")).toHaveAttribute("data-pause-runtime", "120");
    expect(screen.getByTestId("player")).toHaveAttribute("data-pause-rating", "7.5");
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-pause-overview",
      "A movie overview.",
    );
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-pause-backdrop",
      "https://image.tmdb.org/t/p/w1280/backdrop.jpg",
    );
    expect(screen.getByTestId("player")).toHaveAttribute("data-default-audio-language", "ja");
    expect(screen.getByTestId("player")).toHaveAttribute("data-default-subtitle-language", "en");
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-default-subtitle-behavior",
      "preferred",
    );
    expect(screen.getByTestId("player")).toHaveAttribute("data-default-playback-speed", "1.25");
    expect(screen.getByTestId("player")).toHaveAttribute("data-default-volume", "40");
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-remember-per-title-track-choices",
      "false",
    );
  });

  it("snapshots the iOS HLS engine for one player and adopts changes only after close and reopen", async () => {
    mockSettings = { ...defaultSettings(), iosHlsPlaybackMode: "native" };
    mockCached = {
      stream: {
        fileName: "movie.mp4",
        streamURL: "https://cdn/movie.mp4",
        codec: "H.264",
      },
    };
    const rendered = render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    await waitFor(() => expect(screen.getByTestId("player")).toHaveAttribute(
      "data-ios-hls-playback",
      "native",
    ));

    mockSettings = { ...mockSettings, iosHlsPlaybackMode: "compatibility" };
    rendered.rerender(<Detail />);
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-ios-hls-playback",
      "native",
    );

    await userEvent.click(screen.getByText("close-player"));
    await userEvent.click(screen.getByText("play"));
    await waitFor(() => expect(screen.getByTestId("player")).toHaveAttribute(
      "data-ios-hls-playback",
      "compatibility",
    ));
  });

  it("falls back to the resolved filename only when media metadata is unavailable", async () => {
    mockDetailItem = preview("m1", { title: "" });
    mockDetail = detailState({ item: null });
    render(<Detail />);

    await userEvent.click(screen.getByTestId("play-stream"));
    const player = await screen.findByTestId("player");
    expect(player).toHaveAttribute("data-title", "x.mp4");
    expect(player).toHaveAttribute("data-source-file", "x.mp4");
  });

  it("uses show and episode metadata for series player title and subtitle", async () => {
    const getEpisodes = vi.fn(async () => [
      {
        id: "ep-3",
        mediaId: "s1",
        seasonNumber: 1,
        episodeNumber: 3,
        title: "The Arrival",
      },
    ]);
    mockDetailItem = preview("s1", { type: "series", title: "Obsession", tmdbId: 200 });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "Obsession", tmdbId: 200 }),
    });
    mockServices.tmdb = { getEpisodes, getSeasons: vi.fn(async () => []) };
    render(<Detail />);

    await userEvent.click(screen.getByTestId("pick-episode"));
    await waitFor(() => expect(getEpisodes).toHaveBeenCalledWith(200, 1));
    await userEvent.click(screen.getByTestId("play-stream"));

    const player = await screen.findByTestId("player");
    expect(player).toHaveAttribute("data-title", "Obsession");
    expect(player).toHaveAttribute("data-subtitle", "S1 E3 - The Arrival");
    expect(player).toHaveAttribute("data-up-next", "S1 E4");
    expect(player).toHaveAttribute("data-auto-countdown", "false");
  });

  async function playSeriesEpisode(
    selection: { season: number; episode: number },
    getSeasons: ReturnType<typeof vi.fn>,
    getEpisodes: ReturnType<typeof vi.fn>,
  ) {
    pickerSelection = selection;
    mockDetailItem = preview("s1", { type: "series", title: "Queue show", tmdbId: 200 });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "Queue show", tmdbId: 200 }),
    });
    mockServices.tmdb = { getSeasons, getEpisodes };
    render(<Detail />);
    await waitFor(() => expect(getSeasons).toHaveBeenCalledWith(200));
    await userEvent.click(screen.getByTestId("pick-episode"));
    await waitFor(() => expect(getEpisodes).toHaveBeenCalledWith(200, selection.season));
    await userEvent.click(screen.getByTestId("play-stream"));
    return screen.findByTestId("player");
  }

  it("queues an aired next episode within the current season at terminal playback", async () => {
    const getSeasons = vi.fn(async () => [{ seasonNumber: 1, episodeCount: 3 }]);
    const getEpisodes = vi.fn(async () => [
      { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
      { seasonNumber: 1, episodeNumber: 2, airDate: "2020-01-08" },
      { seasonNumber: 1, episodeNumber: 3, airDate: "2020-01-15" },
    ]);
    await playSeriesEpisode({ season: 1, episode: 1 }, getSeasons, getEpisodes);

    await userEvent.click(screen.getByRole("button", { name: "report-ended" }));
    await waitFor(() =>
      expect(storeRecordHistory).toHaveBeenCalledWith(
        expect.objectContaining({ episodeId: "s1e2", queuedNext: true }),
      ),
    );
  });

  it("queues an aired first episode of the next regular season at a boundary", async () => {
    const getSeasons = vi.fn(async () => [
      { seasonNumber: 1, episodeCount: 2 },
      { seasonNumber: 2, episodeCount: 4 },
    ]);
    const getEpisodes = vi.fn(async (_tmdbId: number, season: number) =>
      season === 2
        ? [{ seasonNumber: 2, episodeNumber: 1, airDate: "2020-02-01" }]
        : [
            { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
            { seasonNumber: 1, episodeNumber: 2, airDate: "2020-01-08" },
          ],
    );
    await playSeriesEpisode({ season: 1, episode: 2 }, getSeasons, getEpisodes);

    await userEvent.click(screen.getByRole("button", { name: "report-ended" }));
    await waitFor(() =>
      expect(storeRecordHistory).toHaveBeenCalledWith(
        expect.objectContaining({ episodeId: "s2e1", queuedNext: true }),
      ),
    );
  });

  it("offers the next episode only after it has aired", async () => {
    const getSeasons = vi.fn(async () => [{ seasonNumber: 1, episodeCount: 3 }]);
    const getEpisodes = vi.fn(async () => [
      { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
      { seasonNumber: 1, episodeNumber: 2, airDate: "2020-01-08" },
      { seasonNumber: 1, episodeNumber: 3, airDate: "2999-01-15" },
    ]);
    const player = await playSeriesEpisode({ season: 1, episode: 1 }, getSeasons, getEpisodes);
    expect(player).toHaveAttribute("data-up-next", "S1 E2");

    cleanup();
    const newest = await playSeriesEpisode({ season: 1, episode: 2 }, getSeasons, getEpisodes);
    expect(newest).toHaveAttribute("data-up-next", "");
  });

  it("does not offer a season that starts later", async () => {
    const getSeasons = vi.fn(async () => [
      { seasonNumber: 1, episodeCount: 1 },
      { seasonNumber: 2, episodeCount: 8, airDate: "2999-02-01" },
    ]);
    const getEpisodes = vi.fn(async () => [
      { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
    ]);
    const player = await playSeriesEpisode({ season: 1, episode: 1 }, getSeasons, getEpisodes);
    expect(player).toHaveAttribute("data-up-next", "");
  });

  it("does not queue a speculative next episode when its canonical guide request fails", async () => {
    const getSeasons = vi.fn(async () => [{ seasonNumber: 1, episodeCount: 2 }]);
    const getEpisodes = vi.fn(async () => [
      { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
      { seasonNumber: 1, episodeNumber: 2, airDate: "2020-01-08" },
    ]);
    await playSeriesEpisode({ season: 1, episode: 1 }, getSeasons, getEpisodes);
    loadCanonicalEpisodesMock.mockRejectedValue(new Error("episode guide unavailable"));

    await userEvent.click(screen.getByRole("button", { name: "report-ended" }));
    await waitFor(() => expect(loadCanonicalEpisodesMock).toHaveBeenCalled());
    expect(storeRecordHistory).not.toHaveBeenCalledWith(
      expect.objectContaining({ queuedNext: true }),
    );
  });

  describe("opening the next episode by itself", () => {
    async function playNext(
      resolveStream: ReturnType<typeof vi.fn>,
      title = "Queue.show.S01E02.1080p.mkv",
      cache: Partial<StreamsState["rows"][number]> = { cachedOn: "real_debrid" },
    ) {
      mockServices.debrid = { hasServices: true, resolveStream };
      const getSeasons = vi.fn(async () => [{ seasonNumber: 1, episodeCount: 3 }]);
      const getEpisodes = vi.fn(async () => [
        { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
        { seasonNumber: 1, episodeNumber: 2, airDate: "2020-01-08" },
      ]);
      await playSeriesEpisode({ season: 1, episode: 1 }, getSeasons, getEpisodes);
      mockStreams = {
        ...streamsState(),
        rows: [{ ...downloadRow(title, 1_000), ...cache }],
      } as StreamsState;
      // The default: with an unknown state it must not hide every release.
      mockSettings = { ...mockSettings, streamCachedOnly: true };
      await userEvent.click(screen.getByRole("button", { name: "play-next" }));
    }
    const nextStream = {
      streamURL: "https://cdn.example/two.mp4",
      fileName: "Queue.show.S01E02.mp4",
      codec: "H.264",
    };

    it("says so until the source answers, then plays it", async () => {
      let answer!: (stream: typeof nextStream) => void;
      await playNext(vi.fn(() => new Promise((resolve) => { answer = resolve; })));

      const cover = await screen.findByRole("dialog", { name: "Opening S1 E2" });
      expect(cover).toHaveTextContent("Opening S1 E2…");
      expect(screen.queryByTestId("player")).not.toBeInTheDocument();

      await act(async () => answer(nextStream));
      expect(await screen.findByTestId("player")).toHaveAttribute("data-url", nextStream.streamURL);
      expect(screen.queryByRole("dialog", { name: "Opening S1 E2" })).not.toBeInTheDocument();
    });

    it("stops on Cancel, even when the source still answers", async () => {
      let answer!: (stream: typeof nextStream) => void;
      await playNext(vi.fn(() => new Promise((resolve) => { answer = resolve; })));

      await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog", { name: "Opening S1 E2" })).not.toBeInTheDocument();
      await act(async () => answer(nextStream));
      expect(screen.queryByTestId("player")).not.toBeInTheDocument();
      expect(screen.queryByText(/did not start by itself/)).not.toBeInTheDocument();
    });

    it("does not start after the title was closed", async () => {
      let answer!: (stream: typeof nextStream) => void;
      await playNext(vi.fn(() => new Promise((resolve) => { answer = resolve; })));
      await screen.findByRole("dialog", { name: "Opening S1 E2" });
      const opened = openDetailPlayer.mock.calls.length;

      cleanup();
      await act(async () => answer(nextStream));
      expect(openDetailPlayer).toHaveBeenCalledTimes(opened);
    });

    it("shows the sources and the reason when the source fails", async () => {
      await playNext(vi.fn(async () => { throw new Error("Provider said no."); }));
      expect(await screen.findByText(/S1 E2 did not start by itself\./)).toBeInTheDocument();
      expect(openDetailSources).toHaveBeenCalled();
      expect(screen.queryByRole("dialog", { name: "Opening S1 E2" })).not.toBeInTheDocument();
    });

    // Real-Debrid no longer tells which releases are ready.
    it("goes on in the season pack that was playing when the provider doesn't say what is ready", async () => {
      const pack = "Queue.show.S01.COMPLETE.1080p.mkv";
      mockPlaySource = { title: pack, infoHash: pack };
      const resolveStream = vi.fn(async () => nextStream);
      await playNext(resolveStream, pack, { cacheStatus: "unavailable" });
      await waitFor(() => expect(resolveStream).toHaveBeenCalledTimes(1));
      expect(await screen.findByTestId("player")).toHaveAttribute("data-url", nextStream.streamURL);
    });

    it("says why it did not start when that release is not in the pack", async () => {
      mockPlaySource = { title: "Queue.show.S01E01.1080p.mkv", infoHash: "FIRST" };
      const resolveStream = vi.fn(async () => nextStream);
      await playNext(resolveStream, undefined, { cacheStatus: "unavailable" });
      expect(await screen.findByText(/S1 E2 did not start by itself: your provider doesn't say/)).toBeInTheDocument();
      expect(openDetailSources).toHaveBeenCalled();
      expect(resolveStream).not.toHaveBeenCalled();
    });

    it("refuses another episode's file from a season pack", async () => {
      await playNext(
        vi.fn(async () => ({ ...nextStream, fileName: "Queue.show.S01E01.mp4" })),
        "Queue.show.S01.COMPLETE.1080p.mkv",
      );
      expect(await screen.findByText(/Couldn't find S01E02 in this season pack/)).toBeInTheDocument();
      expect(screen.queryByTestId("player")).not.toBeInTheDocument();
    });
  });

  it("does not queue after a series finale", async () => {
    const getSeasons = vi.fn(async () => [{ seasonNumber: 1, episodeCount: 2 }]);
    const getEpisodes = vi.fn(async () => [
      { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
      { seasonNumber: 1, episodeNumber: 2, airDate: "2020-01-08" },
    ]);
    await playSeriesEpisode({ season: 1, episode: 2 }, getSeasons, getEpisodes);

    await userEvent.click(screen.getByRole("button", { name: "report-ended" }));
    expect(storeRecordHistory).not.toHaveBeenCalledWith(
      expect.objectContaining({ queuedNext: true }),
    );
  });

  it("does not queue an unaired next episode", async () => {
    const getSeasons = vi.fn(async () => [{ seasonNumber: 1, episodeCount: 2 }]);
    const getEpisodes = vi.fn(async () => [
      { seasonNumber: 1, episodeNumber: 1, airDate: "2020-01-01" },
      { seasonNumber: 1, episodeNumber: 2, airDate: "2999-01-01" },
    ]);
    await playSeriesEpisode({ season: 1, episode: 1 }, getSeasons, getEpisodes);

    await userEvent.click(screen.getByRole("button", { name: "report-ended" }));
    await waitFor(() => expect(getEpisodes).toHaveBeenCalledWith(200, 1));
    await Promise.resolve();
    expect(storeRecordHistory).not.toHaveBeenCalledWith(
      expect.objectContaining({ queuedNext: true }),
    );
  });

  it("does not queue when no live episode guide is available", async () => {
    pickerSelection = { season: 1, episode: 1 };
    mockDetailItem = preview("s1", { type: "series", title: "Queue show", tmdbId: 200 });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "Queue show", tmdbId: 200 }),
    });
    mockServices.tmdb = null;
    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.click(screen.getByTestId("play-stream"));
    await userEvent.click(screen.getByRole("button", { name: "report-ended" }));

    expect(storeRecordHistory).not.toHaveBeenCalledWith(
      expect.objectContaining({ queuedNext: true }),
    );
  });

  it("requests a transcode HLS url for an MKV cached stream", async () => {
    const getTranscodeHLS = vi.fn(async () => "https://cdn/stream.m3u8");
    mockServices.debrid = { getTranscodeHLS };
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://cdn/movie.mkv",
        codec: "H.264",
      },
    };
    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    await waitFor(() => expect(getTranscodeHLS).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId("player")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-engine",
      "webview-hls-transcode",
    );
  });

  it("shows bounded mobile transcode preparation then falls back to the original source", async () => {
    vi.useFakeTimers();
    try {
      const getTranscodeHLS = vi.fn(() => new Promise<string | null>(() => {}));
      mockServices.debrid = { getTranscodeHLS };
      mockCached = {
        stream: {
          fileName: "movie.mkv",
          streamURL: "https://cdn/movie.mkv",
          codec: "H.265",
        },
      };
      render(<Detail />);
      await act(async () => {
        fireEvent.click(screen.getByText("play"));
        await Promise.resolve();
      });

      expect(screen.getByRole("status")).toHaveTextContent(
        "Preparing browser-compatible playback",
      );
      await act(async () => {
        vi.advanceTimersByTime(8_000);
        await Promise.resolve();
      });

      expect(screen.getByTestId("player")).toHaveAttribute(
        "data-url",
        "https://cdn/movie.mkv",
      );
      expect(screen.getByTestId("player")).toHaveAttribute(
        "data-engine",
        "webview-direct",
      );
      expect(getTranscodeHLS).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a stale episode callback from cancelling the current episode preparation", async () => {
    let resolveTranscode!: (url: string | null) => void;
    const getTranscodeHLS = vi.fn(
      () => new Promise<string | null>((resolve) => { resolveTranscode = resolve; }),
    );
    mockDetailItem = preview("s1", { type: "series", title: "Series", tmdbId: 200 });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "Series", tmdbId: 200 }),
    });
    mockServices.debrid = { getTranscodeHLS };
    mockCached = {
      stream: {
        fileName: "episode.mkv",
        streamURL: "https://cdn/episode.mkv",
        codec: "H.265",
      },
    };
    pickerSelection = { season: 1, episode: 1 };
    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.click(screen.getByTestId("capture-stream-play"));
    pickerSelection = { season: 1, episode: 2 };
    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.click(screen.getByTestId("play-transcode-stream"));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Preparing browser-compatible playback",
    );

    await act(async () => {
      capturedStreamPlay?.();
      await Promise.resolve();
    });
    expect(getTranscodeHLS).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Preparing browser-compatible playback",
    );

    await act(async () => {
      resolveTranscode("https://cdn/episode-2.m3u8");
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("player")).toHaveAttribute(
      "data-url",
      "https://cdn/episode-2.m3u8",
    ));
    expect(screen.getByTestId("player")).toHaveAttribute("data-subtitle", "S1 E2");
  });

  it("does not commit a pending transcode after the debrid service is replaced", async () => {
    let resolveTranscode!: (url: string | null) => void;
    const getTranscodeHLS = vi.fn(
      () => new Promise<string | null>((resolve) => { resolveTranscode = resolve; }),
    );
    mockServices.debrid = { getTranscodeHLS };
    mockCached = {
      stream: { fileName: "movie.mkv", streamURL: "https://cdn/movie.mkv", codec: "H.265" },
    };
    const { rerender } = render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    expect(screen.getByRole("status")).toBeInTheDocument();

    mockServices = {
      ...mockServices,
      debrid: { getTranscodeHLS: vi.fn(async () => "https://cdn/new-service.m3u8") },
    };
    rerender(<Detail />);
    resolveTranscode("https://cdn/stale-service.m3u8");
    await act(async () => { await Promise.resolve(); });

    expect(screen.queryByTestId("player")).toBeNull();
    expect(screen.queryByText("Preparing browser-compatible playback…")).toBeNull();
  });

  it("does not commit pending transcodes across local or server profile changes", async () => {
    const runProfileChange = async (server: boolean) => {
      let resolveTranscode!: (url: string | null) => void;
      const getTranscodeHLS = vi.fn(
        () => new Promise<string | null>((resolve) => { resolveTranscode = resolve; }),
      );
      serverModeOn = server;
      mockActiveProfile = server ? null : { id: "local-a" };
      mockServerSession = server ? { profileId: "server-a" } : null;
      mockServices.debrid = { getTranscodeHLS };
      mockCached = {
        stream: { fileName: "movie.mkv", streamURL: "https://cdn/movie.mkv", codec: "H.265" },
      };
      const rendered = render(<Detail />);
      await userEvent.click(screen.getByText("play"));
      expect(screen.getByRole("status")).toBeInTheDocument();

      if (server) mockServerSession = { profileId: "server-b" };
      else mockActiveProfile = { id: "local-b" };
      rendered.rerender(<Detail />);
      resolveTranscode("https://cdn/stale-profile.m3u8");
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByTestId("player")).toBeNull();
      rendered.unmount();
    };

    await runProfileChange(false);
    await runProfileChange(true);
  });

  it("invalidates pending transcode ownership when the title changes", async () => {
    let resolveTranscode!: (url: string | null) => void;
    mockServices.debrid = {
      getTranscodeHLS: vi.fn(
        () => new Promise<string | null>((resolve) => { resolveTranscode = resolve; }),
      ),
    };
    mockCached = {
      stream: { fileName: "movie.mkv", streamURL: "https://cdn/movie.mkv", codec: "H.265" },
    };
    const { rerender } = render(<Detail />);
    await userEvent.click(screen.getByText("play"));

    mockDetailItem = preview("m2", { type: "movie", title: "Replacement" });
    mockDetail = detailState({ item: mediaItem({ id: "m2", title: "Replacement" }) });
    mockCached = null;
    rerender(<Detail />);
    resolveTranscode("https://cdn/stale-title.m3u8");
    await act(async () => { await Promise.resolve(); });

    expect(screen.queryByTestId("player")).toBeNull();
    expect(screen.queryByText("Preparing browser-compatible playback…")).toBeNull();
  });

  it("invalidates pending transcode ownership when Detail closes", async () => {
    let resolveTranscode!: (url: string | null) => void;
    mockServices.debrid = {
      getTranscodeHLS: vi.fn(
        () => new Promise<string | null>((resolve) => { resolveTranscode = resolve; }),
      ),
    };
    mockCached = {
      stream: { fileName: "movie.mkv", streamURL: "https://cdn/movie.mkv", codec: "H.265" },
    };
    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    resolveTranscode("https://cdn/stale-close.m3u8");
    await act(async () => { await Promise.resolve(); });

    expect(closeDetail).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("player")).toBeNull();
    expect(screen.queryByText("Preparing browser-compatible playback…")).toBeNull();
  });

  it("does not open a stale transcode after Detail unmounts", async () => {
    let resolveTranscode!: (url: string | null) => void;
    const getTranscodeHLS = vi.fn(
      () => new Promise<string | null>((resolve) => { resolveTranscode = resolve; }),
    );
    mockServices.debrid = { getTranscodeHLS };
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://cdn/movie.mkv",
        codec: "H.265",
      },
    };
    const { unmount } = render(<Detail />);
    await act(async () => {
      fireEvent.click(screen.getByText("play"));
      await Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Preparing browser-compatible playback",
    );

    unmount();
    await act(async () => {
      resolveTranscode("https://cdn/stale.m3u8");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(openDetailPlayer).not.toHaveBeenCalled();
    expect(screen.queryByTestId("player")).toBeNull();
  });

  it("re-resolves the same source and preserves position and handoff state", async () => {
    const resolveStream = vi
      .fn()
      .mockResolvedValueOnce({
        fileName: "show.mkv",
        streamURL: "https://cdn.example/temporary-1.mkv",
        codec: "H.265",
      })
      .mockResolvedValueOnce({
        fileName: "show.mkv",
        streamURL: "https://cdn.example/temporary-2.mkv",
        codec: "H.265",
      });
    mockServices.debrid = {
      hasServices: true,
      resolveStream,
      getTranscodeHLS: vi.fn(async () => null),
    };
    mockStreams.rows = [{
      result: TorrentResult.fromSearch({
        infoHash: "HASH",
        title: "show.mkv",
        sizeBytes: 1_000,
        seeders: 1,
        leechers: 0,
        indexerName: "test",
      }),
      cachedOn: "real_debrid",
    }];
    render(<Detail />);
    await userEvent.click(screen.getByTestId("resolve-and-play-stream"));
    await waitFor(() => expect(screen.getByTestId("player")).toHaveAttribute(
      "data-url",
      "https://cdn.example/temporary-1.mkv",
    ));

    await userEvent.click(screen.getByRole("button", { name: "refresh-current-source" }));
    await waitFor(() => expect(screen.getByTestId("player")).toHaveAttribute(
      "data-url",
      "https://cdn.example/temporary-2.mkv",
    ));
    expect(resolveStream).toHaveBeenCalledTimes(2);
    expect(resolveStream.mock.calls[1]?.[0]).toBe("hash");
    expect(screen.getByTestId("player")).toHaveAttribute("data-start-position", "88");
    expect(screen.getByTestId("player")).toHaveAttribute("data-handoff-rate", "1.5");
  });

  it("forwards an exact selector, including index zero, to local debrid", async () => {
    const resolveStream = vi.fn(async () => ({
      fileName: "Requested.Small.mp4",
      streamURL: "https://cdn.example/requested.mp4",
      codec: "H.264",
    }));
    mockServices.debrid = { hasServices: true, resolveStream };

    render(<Detail />);
    await userEvent.click(screen.getByTestId("resolve-exact-stream"));
    await waitFor(() => expect(resolveStream).toHaveBeenCalledWith(
      "HASH",
      "torbox",
      { fileIndex: 0, fileName: "Requested.Small.mp4" },
    ));
  });

  it("re-resolves cached instant play from provenance when the source list is empty", async () => {
    const resolveStream = vi.fn(async () => ({
      fileName: "movie.mp4",
      streamURL: "https://cdn.example/cached-fresh.mp4",
      codec: "H.264",
      sizeBytes: 1_000,
      debridService: "RD",
    }));
    mockServices.debrid = {
      hasServices: true,
      resolveStream,
      getTranscodeHLS: vi.fn(async () => null),
    };
    mockStreams.rows = [];
    mockCached = {
      mediaId: "m1",
      infoHash: "CACHED-HASH",
      fileIndex: 0,
      fileNameHint: "movie.mp4",
      debridService: "RD",
      resolvedAt: new Date().toISOString(),
      stream: {
        fileName: "movie.mp4",
        streamURL: "https://cdn.example/cached-old.mp4",
        codec: "H.264",
        sizeBytes: 1_000,
        debridService: "RD",
      },
    };
    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-url",
      "https://cdn.example/cached-old.mp4",
    );

    await userEvent.click(screen.getByRole("button", { name: "refresh-current-source" }));
    await waitFor(() => expect(screen.getByTestId("player")).toHaveAttribute(
      "data-url",
      "https://cdn.example/cached-fresh.mp4",
    ));
    expect(resolveStream).toHaveBeenCalledWith("cached-hash", "real_debrid", {
      fileIndex: 0,
      fileName: "movie.mp4",
    });
    expect(screen.getByTestId("player")).toHaveAttribute("data-start-position", "88");
    expect(screen.getByTestId("player")).toHaveAttribute("data-handoff-rate", "1.5");
  });

  it("does not reopen playback when a pending refresh resolves after close", async () => {
    let resolveRefresh!: (stream: any) => void;
    const resolveStream = vi
      .fn()
      .mockResolvedValueOnce({
        fileName: "show.mp4",
        streamURL: "https://cdn.example/first.mp4",
        codec: "H.264",
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));
    mockServices.debrid = {
      hasServices: true,
      resolveStream,
      getTranscodeHLS: vi.fn(async () => null),
    };
    mockStreams.rows = [{
      result: TorrentResult.fromSearch({
        infoHash: "HASH",
        title: "show.mp4",
        sizeBytes: 1_000,
        seeders: 1,
        leechers: 0,
        indexerName: "test",
      }),
      cachedOn: "real_debrid",
    }];
    render(<Detail />);
    await userEvent.click(screen.getByTestId("resolve-and-play-stream"));
    await waitFor(() => expect(screen.getByTestId("player")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "refresh-current-source" }));
    await userEvent.click(screen.getByRole("button", { name: "close-player" }));
    expect(screen.queryByTestId("player")).not.toBeInTheDocument();

    resolveRefresh({
      fileName: "show.mp4",
      streamURL: "https://cdn.example/stale.mp4",
      codec: "H.264",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByTestId("player")).not.toBeInTheDocument();
  });

  it("still attempts the custom web player when HLS transcode is unavailable", async () => {
    const getTranscodeHLS = vi.fn(async () => null);
    mockServices.debrid = { getTranscodeHLS };
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://cdn/movie.mkv",
        codec: "H.265",
      },
    };
    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    await waitFor(() =>
      expect(screen.getByTestId("player")).toBeInTheDocument(),
    );
    expect(getTranscodeHLS).toHaveBeenCalled();
    expect(screen.getByTestId("player")).toHaveAttribute(
      "data-engine",
      "webview-direct",
    );
  });

  it("keeps the legacy server transcode preference on servers without selector qualities", async () => {
    serverModeOn = true;
    transcodeAvailable = true;
    mockSettings = { ...mockSettings, transcode: true, dataSaver: true };
    resolveServerStream.mockResolvedValue({
      fileName: "legacy.mp4",
      streamURL: "https://server.example/api/stream/session-legacy/index.m3u8",
      codec: "H.264",
    });
    mockDetailItem = preview("s1", { type: "series", title: "Obsession", tmdbId: 200 });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "Obsession", tmdbId: 200 }),
    });
    mockServices.tmdb = { getEpisodes: vi.fn(async () => []), getSeasons: vi.fn(async () => []) };

    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.click(screen.getByTestId("resolve-and-play-stream"));
    await waitFor(() => expect(resolveServerStream).toHaveBeenCalled());
    expect(resolveServerStream.mock.calls.at(-1)?.[1]).toMatchObject({
      transcode: true,
      transcodeOptions: { profile: "data-saver" },
    });
  });

  it("passes implicit compatibility quality intent to the player", async () => {
    serverModeOn = true;
    transcodeAvailable = true;
    transcodeQualities = ["480p", "360p"];
    resolveServerStream.mockResolvedValue({ fileName: "show.mkv", streamURL: "https://server.example/api/stream/session-1", codec: "H.265" });
    mockDetailItem = preview("s1", { type: "series", title: "Obsession", tmdbId: 200 });
    mockDetail = detailState({ item: mediaItem({ id: "s1", type: "series", title: "Obsession", tmdbId: 200 }) });
    mockServices.tmdb = { getEpisodes: vi.fn(async () => []), getSeasons: vi.fn(async () => []) };
    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    await userEvent.click(screen.getByTestId("resolve-and-play-stream"));
    expect(await screen.findByTestId("player")).toHaveAttribute("data-initial-quality-intent", "automatic");
  });

  it("automatically uses server HLS for an incompatible source in the hosted web app", async () => {
    serverModeOn = true;
    transcodeAvailable = true;
    transcodeQualities = ["480p"];
    resolveServerStream.mockResolvedValue({
      fileName: "show.mkv",
      streamURL: "https://server.example/api/stream/session-1",
      codec: "H.265",
    });
    mockDetailItem = preview("s1", { type: "series", title: "Obsession", tmdbId: 200 });
    mockDetail = detailState({
      item: mediaItem({ id: "s1", type: "series", title: "Obsession", tmdbId: 200 }),
    });
    mockServices.tmdb = { getEpisodes: vi.fn(async () => []), getSeasons: vi.fn(async () => []) };

    render(<Detail />);
    await userEvent.click(screen.getByTestId("pick-episode"));
    expect(document.querySelector(".episode-streams")).not.toBeNull();
    await userEvent.click(screen.getByTestId("resolve-and-play-stream"));

    const player = await screen.findByTestId("player");
    expect(player).toHaveAttribute("data-engine", "webview-hls-transcode");
    expect(player).toHaveAttribute("data-has-source-info", "true");
    await userEvent.click(screen.getByText("load-source-info"));
    expect(serverStreamSourceInfo).toHaveBeenCalledWith(expect.objectContaining({
      streamURL: "https://server.example/api/stream/session-1",
      fileName: "show.mkv",
    }));
    await userEvent.click(screen.getByText("retry-source-info"));
    expect(serverStreamSourceInfo).toHaveBeenLastCalledWith(
      expect.objectContaining({
        streamURL: "https://server.example/api/stream/session-1",
        fileName: "show.mkv",
      }),
      { retryFailed: true, signal: expect.any(AbortSignal) },
    );
    await userEvent.click(screen.getByText("retry-audio-tracks"));
    expect(serverStreamAudioTracks).toHaveBeenCalledWith(
      expect.objectContaining({
        streamURL: "https://server.example/api/stream/session-1",
        fileName: "show.mkv",
      }),
      { retryFailed: true },
    );
    expect(player).toHaveAttribute(
      "data-url",
      "https://server.example/api/stream/session-1/index.m3u8",
    );
    expect(player).toHaveAttribute(
      "data-source-file",
      "show.mkv",
    );
    expect(serverOptimizedSource).toHaveBeenCalledWith(
      expect.objectContaining({
        streamURL: "https://server.example/api/stream/session-1",
      }),
      { quality: "480p", startSeconds: 0, preserveSubtitles: true },
    );
    expect(document.querySelector(".episode-streams")).toBeNull();
  });

  it("starts initial server HLS near the saved absolute resume position when seek offsets are advertised", async () => {
    serverModeOn = true;
    transcodeAvailable = true;
    mockContinueWatching = [{
      mediaId: "m1",
      episodeId: null,
      progressSeconds: 912,
      durationSeconds: 4_000,
      completed: false,
    }];
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://server.example/api/stream/resume-session",
        codec: "H.265",
      },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));

    const player = await screen.findByTestId("player");
    expect(serverOptimizedSource).toHaveBeenCalledWith(
      expect.objectContaining({
        streamURL: "https://server.example/api/stream/resume-session",
      }),
      { quality: "480p", startSeconds: 912, preserveSubtitles: true },
    );
    expect(player).toHaveAttribute(
      "data-url",
      "https://server.example/api/stream/resume-session/index.m3u8?start=912",
    );
    expect(player).toHaveAttribute("data-timeline-offset", "912");
    expect(player).toHaveAttribute("data-start-position", "0");
  });

  it("preserves the fractional remainder of an initial server HLS resume", async () => {
    const actualServerApi = await vi.importActual<typeof import("../lib/serverApi")>(
      "../lib/serverApi",
    );
    serverOptimizedSource.mockImplementationOnce(actualServerApi.serverOptimizedSource);
    serverModeOn = true;
    transcodeAvailable = true;
    mockContinueWatching = [{
      mediaId: "m1",
      episodeId: null,
      progressSeconds: 731.8,
      durationSeconds: 4_000,
      completed: false,
    }];
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://server.example/api/stream/fractional-resume-session",
        codec: "H.265",
      },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));

    const player = await screen.findByTestId("player");
    expect(serverOptimizedSource).toHaveBeenCalledWith(
      expect.objectContaining({
        streamURL: "https://server.example/api/stream/fractional-resume-session",
      }),
      { quality: "480p", startSeconds: 731.8, preserveSubtitles: true },
    );
    expect(player).toHaveAttribute(
      "data-url",
      "https://server.example/api/stream/fractional-resume-session/index.m3u8?quality=480p&start=731&subtitles=preserve",
    );
    expect(player).toHaveAttribute("data-timeline-offset", "731");
    expect(Number(player.getAttribute("data-start-position"))).toBeCloseTo(0.8, 10);
  });

  it("does not ask for subtitles on the first server stream when the server cannot keep them", async () => {
    serverModeOn = true;
    transcodeAvailable = true;
    subtitleSidecarAvailable = false;
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://server.example/api/stream/no-sidecar-session",
        codec: "H.265",
      },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));

    await screen.findByTestId("player");
    expect(serverOptimizedSource).toHaveBeenCalledWith(
      expect.objectContaining({
        streamURL: "https://server.example/api/stream/no-sidecar-session",
      }),
      { quality: "480p", startSeconds: 0, preserveSubtitles: false },
    );
  });

  it("keeps embedded subtitles on the WebView fallback stream", async () => {
    const actualServerApi = await vi.importActual<typeof import("../lib/serverApi")>(
      "../lib/serverApi",
    );
    // One call builds the first stream, the second the WebView fallback.
    serverOptimizedSource
      .mockImplementationOnce(actualServerApi.serverOptimizedSource)
      .mockImplementationOnce(actualServerApi.serverOptimizedSource);
    serverModeOn = true;
    transcodeAvailable = true;
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://server.example/api/stream/fallback-session",
        codec: "H.265",
      },
    };
    delete document.body.dataset.webviewFallback;

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    await screen.findByTestId("player");
    await userEvent.click(screen.getByText("request-webview-fallback"));

    await waitFor(() =>
      expect(document.body.dataset.webviewFallback).toBe(
        "https://server.example/api/stream/fallback-session/index.m3u8?quality=480p&subtitles=preserve",
      ),
    );
    delete document.body.dataset.webviewFallback;
  });

  it("does not expose a protected server player URL when its external capability is unavailable", async () => {
    serverModeOn = true;
    serverExternalPlaybackURL.mockReturnValueOnce(null);
    mockCached = {
      stream: {
        fileName: "movie.mp4",
        streamURL: "https://server.example/api/stream/protected-session",
        codec: "H.264",
      },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));

    const player = await screen.findByTestId("player");
    expect(player).toHaveAttribute("data-url", "https://server.example/api/stream/protected-session");
    expect(player).toHaveAttribute("data-external-playback-url", "");
    expect(serverExternalPlaybackURL).toHaveBeenCalledWith(
      expect.objectContaining({
        streamURL: "https://server.example/api/stream/protected-session",
      }),
    );
  });

  it("routes 2160p DV/HDR H265-in-MP4 straight to native mpv on desktop", async () => {
    tauriState.on = true;
    tauriState.desktop = true;
    const getTranscodeHLS = vi.fn(async () => "https://cdn/lossy.m3u8");
    mockServices.debrid = { getTranscodeHLS };
    mockSettings = {
      ...mockSettings,
      builtInPlayer: true,
      preferredExternalPlayer: "IINA",
    };
    mockCached = {
      stream: {
        fileName:
          "Obsession.2026.2160p.iT.WEB-DL.UNRATED.DV.HDR10+.MULTi.H265.MP4",
        streamURL: "https://cdn/obsession.mp4",
        // Route defensively from the filename even if cached metadata is stale.
        codec: "Unknown",
        restrictedId: "rd-id",
        playbackAuthorization: `Bearer ${"A".repeat(43)}`,
      },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    const player = await screen.findByTestId("player");

    expect(player).toHaveAttribute("data-engine", "native-mpv");
    expect(player).toHaveAttribute("data-has-fallback", "true");
    expect(player).toHaveAttribute("data-has-playback-authorization", "true");
    // RD HLS is lazy recovery only. It must not run before native has failed.
    expect(getTranscodeHLS).not.toHaveBeenCalled();
  });

  it.each([
    [true, "webview-direct"],
    [false, "native-mpv"],
  ])("on Linux, with the built-in player %s, an MKV goes to %s", async (builtInPlayer, engine) => {
    tauriState.on = true;
    tauriState.desktop = true;
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)",
    );
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const getTranscodeHLS = vi.fn(async () => "https://cdn/lossy.m3u8");
    mockServices.debrid = { getTranscodeHLS };
    mockSettings = { ...mockSettings, builtInPlayer };
    mockCached = {
      stream: { fileName: "movie.mkv", streamURL: "https://cdn/movie.mkv", codec: "HEVC" },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    const player = await screen.findByTestId("player");
    expect(player).toHaveAttribute("data-engine", engine);
    expect(player).toHaveAttribute("data-has-fallback", "true");
    expect(getTranscodeHLS).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("keeps a browser-playable H264 MP4 in the webview even on desktop", async () => {
    // The structural guarantee behind routing: the browser-playable check runs
    // BEFORE isTauri(), so a container/codec the webview can decode never gets
    // upgraded to native mpv just because we're on desktop. Pinned here because
    // the existing webview-direct test runs in a browser session (isTauri=false);
    // this exercises the desktop branch to prove it still yields webview-direct.
    tauriState.on = true;
    tauriState.desktop = true;
    const getTranscodeHLS = vi.fn(async () => "https://cdn/lossy.m3u8");
    mockServices.debrid = { getTranscodeHLS };
    mockSettings = {
      ...mockSettings,
      builtInPlayer: true,
      preferredExternalPlayer: "IINA",
    };
    mockCached = {
      stream: {
        fileName: "movie.mp4",
        streamURL: "https://cdn/movie.mp4",
        codec: "H.264",
      },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    const player = await screen.findByTestId("player");

    expect(player).toHaveAttribute("data-engine", "webview-direct");
    // Never routed to native and never asked RD to transcode - it just plays.
    expect(player).not.toHaveAttribute("data-engine", "native-mpv");
    expect(getTranscodeHLS).not.toHaveBeenCalled();
  });

  it("requests browser-compatible HLS for an incompatible source on Android", async () => {
    tauriState.on = true;
    tauriState.desktop = false;
    const getTranscodeHLS = vi.fn(async () => "https://cdn/android.m3u8");
    mockServices.debrid = { getTranscodeHLS };
    mockCached = {
      stream: {
        fileName: "movie.mkv",
        streamURL: "https://cdn/movie.mkv",
        codec: "H.265",
      },
    };

    render(<Detail />);
    await userEvent.click(screen.getByText("play"));
    const player = await screen.findByTestId("player");

    expect(getTranscodeHLS).toHaveBeenCalled();
    expect(player).toHaveAttribute("data-engine", "webview-hls-transcode");
    expect(player).toHaveAttribute("data-url", "https://cdn/android.m3u8");
  });
});

describe("Detail taste signal", () => {
  it("reads the newest taste event to seed the hero thumb on mount", async () => {
    recentTasteEvents.mockResolvedValue([
      { mediaId: "m1", eventType: "liked" },
    ]);
    render(<Detail />);
    await waitFor(() =>
      expect(screen.getByTestId("hero-taste").textContent).toBe("liked"),
    );
  });

  it("records a like and rebuilds the taste context", async () => {
    render(<Detail />);
    await userEvent.click(screen.getByText("like"));
    expect(screen.getByTestId("hero-taste").textContent).toBe("liked");
    await waitFor(() => expect(addTasteEvent).toHaveBeenCalled());
    const evt = addTasteEvent.mock.calls[0][0] as any;
    expect(evt.eventType).toBe("liked");
    expect(evt.mediaId).toBe("m1");
    expect(evt.signalStrength).toBe(1);
    // genres carried in metadata from the loaded item.
    expect(evt.metadata.genres).toContain("Mystery");
    await waitFor(() => expect(rebuildTasteContext).toHaveBeenCalled());
  });

  it("toggles an active like back off as a not_interested event", async () => {
    recentTasteEvents.mockResolvedValue([
      { mediaId: "m1", eventType: "liked" },
    ]);
    render(<Detail />);
    await waitFor(() =>
      expect(screen.getByTestId("hero-taste").textContent).toBe("liked"),
    );
    await userEvent.click(screen.getByText("like"));
    expect(screen.getByTestId("hero-taste").textContent).toBe("none");
    await waitFor(() => expect(addTasteEvent).toHaveBeenCalled());
    const evt = addTasteEvent.mock.calls[0][0] as any;
    expect(evt.eventType).toBe("not_interested");
    expect(evt.signalStrength).toBe(0);
  });

  it("records a dislike with negative signal strength", async () => {
    render(<Detail />);
    await userEvent.click(screen.getByText("dislike"));
    expect(screen.getByTestId("hero-taste").textContent).toBe("disliked");
    await waitFor(() => expect(addTasteEvent).toHaveBeenCalled());
    expect((addTasteEvent.mock.calls[0][0] as any).signalStrength).toBe(-1);
  });
});

describe("Detail downloads", () => {
  it("passes the selected source size into the download queue", async () => {
    tauriState.on = true;
    tauriState.desktop = true;
    mockServices = {
      tmdb: null,
      indexers: {},
      debrid: { hasServices: true },
      ai: null,
      subtitles: null,
      translator: null,
    };
    mockSettings = {
      transcode: false,
      ratingScale: "thumbs",
      streamCachedOnly: false,
    };
    mockStreams = streamsState();
    mockStreams.rows = [downloadRow(
      "Movie 2160p",
      8_000_000_000,
      0,
      "Requested.Small.mp4",
    )];

    render(<Detail />);
    await userEvent.click(screen.getByRole("button", { name: "download" }));
    expect(screen.getByRole("button", { name: "Original file (as-is)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "Download movie" }));
    // The panel closes, so the confirmation has to outlive it.
    expect(await screen.findByText("Added to Downloads.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Download options" })).toBeNull();

    await waitFor(() =>
      expect(downloadsRuntime.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          sizeBytes: 8_000_000_000,
          fileIndex: 0,
          fileNameHint: "Requested.Small.mp4",
        }),
      ),
    );
  });

  it("shows an estimate for the selected resolution and updates it for optimization", async () => {
    tauriState.on = true;
    tauriState.desktop = true;
    mockServices = {
      tmdb: null,
      indexers: {},
      debrid: { hasServices: true },
      ai: null,
      subtitles: null,
      translator: null,
    };
    mockSettings = {
      transcode: false,
      ratingScale: "thumbs",
      streamCachedOnly: false,
    };
    mockStreams = streamsState();
    mockStreams.rows = [
      downloadRow("Movie 2160p", 8 * 1024 * 1024 * 1024),
      downloadRow("Movie 720p", 1536 * 1024 * 1024),
    ];

    render(<Detail />);
    await userEvent.click(screen.getByRole("button", { name: "download" }));
    expect(await screen.findByText("Estimated total: 8.0 GB")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Download resolution"), {
      target: { value: "720p" },
    });
    expect(screen.getByText("Estimated total: 1.5 GB")).toBeInTheDocument();

    const optimized = screen.getByRole("button", { name: "Optimized copy" });
    await waitFor(() => expect(optimized).toBeEnabled());
    await userEvent.click(optimized);
    expect(screen.getByText("Estimated total: up to 1.5 GB")).toBeInTheDocument();
    expect(screen.getByLabelText("Audio languages to keep")).toBeInTheDocument();
    expect(screen.getByLabelText("Subtitle languages to keep")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Smaller file (slow)" }));
    expect(screen.getByText("Planning estimate: about 768 MB")).toBeInTheDocument();
  });

  it("does not offer desktop downloads on Android", () => {
    tauriState.on = true;
    tauriState.desktop = false;
    render(<Detail />);
    expect(screen.queryByRole("button", { name: "download" })).toBeNull();
    expect(downloadsFfmpegAvailable).not.toHaveBeenCalled();
  });
});

describe("Detail numeric rating", () => {
  it("records a 1–10 pick as a normalized 'rated' taste event", async () => {
    mockSettings.ratingScale = "ten";
    render(<Detail />);
    // The stars sit behind an explicit "Rate" button now.
    await userEvent.click(await screen.findByRole("button", { name: "Rate" }));
    await userEvent.click(await screen.findByLabelText("8 out of 10"));
    await waitFor(() => expect(addTasteEvent).toHaveBeenCalled());
    const evt = addTasteEvent.mock.calls[0][0] as any;
    expect(evt.eventType).toBe("rated");
    expect(evt.mediaId).toBe("m1");
    expect(evt.signalStrength).toBeCloseTo(0.6, 5);
    expect(evt.metadata.rating).toBe("8");
    expect(evt.metadata.scale).toBe("ten");
    expect(evt.metadata.norm).toBe("0.8000");
    await waitFor(() => expect(rebuildTasteContext).toHaveBeenCalled());
  });

  it("seeds the 1–10 control from the newest saved rating", async () => {
    mockSettings.ratingScale = "ten";
    recentTasteEvents.mockResolvedValue([
      {
        mediaId: "m1",
        eventType: "rated",
        metadata: { norm: "0.7" },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    render(<Detail />);
    // Collapsed, the saved score shows on the Rate button; revealing it seeds
    // the stars from that value.
    await userEvent.click(
      await screen.findByRole("button", { name: "Your rating: 7/10" }),
    );
    expect(await screen.findByText("7/10")).toBeTruthy();
    expect(
      screen.getByLabelText("7 out of 10").getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("commits a 0–100 rating only on release", async () => {
    mockSettings.ratingScale = "hundred";
    render(<Detail />);
    await userEvent.click(await screen.findByRole("button", { name: "Rate" }));
    const slider = await screen.findByLabelText("Rate out of 100");
    fireEvent.change(slider, { target: { value: "90" } });
    expect(addTasteEvent).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(addTasteEvent).toHaveBeenCalled());
    const evt = addTasteEvent.mock.calls[0][0] as any;
    expect(evt.metadata.scale).toBe("hundred");
    expect(evt.metadata.rating).toBe("90");
    expect(evt.metadata.norm).toBe("0.9000");
    expect(evt.signalStrength).toBeCloseTo(0.8, 5);
  });

  it("hides the numeric control in thumbs mode (hero thumbs only)", async () => {
    mockSettings.ratingScale = "thumbs";
    render(<Detail />);
    await screen.findByTestId("hero");
    expect(screen.queryByLabelText("Your rating")).toBeNull();
  });
});

describe("Detail server-mode title request", () => {
  it("does not expose a request action outside server mode", () => {
    serverModeOn = false;
    render(<Detail />);
    expect(screen.queryByText("request")).toBeNull();
    expect(screen.getByTestId("hero-reqstate").textContent).toBe("idle");
  });

  it("files a request and moves to the requested state", async () => {
    serverModeOn = true;
    createRequest.mockResolvedValue(undefined);
    render(<Detail />);
    await userEvent.click(screen.getByText("request"));
    await waitFor(() =>
      expect(screen.getByTestId("hero-reqstate").textContent).toBe(
        "requested",
      ),
    );
    expect(createRequest).toHaveBeenCalledWith(
      "m1",
      expect.objectContaining({ id: "m1" }),
    );
  });

  function servePendingRequests(mediaIds: string[], approvedIds: string[] = []) {
    cinemetaFetch.mockImplementation(async (url: unknown) => {
      if (String(url) === "https://srv.example.com/api/library/requests?status=pending") {
        return new Response(
          JSON.stringify({
            requests: mediaIds.map((mediaId, i) => ({ id: `r${i}`, mediaId, status: "pending" })),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (String(url) === "https://srv.example.com/api/library/requested") {
        return new Response(
          JSON.stringify({
            items: approvedIds.map((mediaId, i) => ({ id: `a${i}`, mediaId, status: "approved" })),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error("offline test");
    });
  }

  it("shows a title already approved for the household as approved", async () => {
    // Only pending requests were checked, so once an admin approved a title its
    // Detail offered "Request" again and a second request went through.
    serverModeOn = true;
    servePendingRequests([], ["m1"]);
    render(<Detail />);
    await waitFor(() =>
      expect(screen.getByTestId("hero-reqstate").textContent).toBe("approved"),
    );
    await userEvent.click(screen.getByText("request"));
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("shows a request filed on an earlier visit as already requested", async () => {
    // The state used to start at "idle" on every open, so a pending request
    // looked unsent until the next tap came back 409.
    serverModeOn = true;
    servePendingRequests(["m1"]);
    render(<Detail />);
    await waitFor(() =>
      expect(screen.getByTestId("hero-reqstate").textContent).toBe("already"),
    );
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("keeps the request action available when another title is pending", async () => {
    serverModeOn = true;
    servePendingRequests(["other"]);
    render(<Detail />);
    await waitFor(() =>
      expect(
        cinemetaFetch.mock.calls.some(
          ([url]) => String(url) === "https://srv.example.com/api/library/requests?status=pending",
        ),
      ).toBe(true),
    );
    await act(async () => {});
    expect(screen.getByTestId("hero-reqstate").textContent).toBe("idle");
  });

  it("treats a 409 as an already-pending request", async () => {
    serverModeOn = true;
    createRequest.mockRejectedValue({ status: 409 });
    render(<Detail />);
    await userEvent.click(screen.getByText("request"));
    await waitFor(() =>
      expect(screen.getByTestId("hero-reqstate").textContent).toBe("already"),
    );
  });

  it("reports a non-409 request failure instead of silently resetting", async () => {
    // Returning to "idle" made a failed request look identical to one never
    // made: the button span back to "Request" with nothing said.
    serverModeOn = true;
    createRequest.mockRejectedValue({ status: 500 });
    render(<Detail />);
    await userEvent.click(screen.getByText("request"));
    await waitFor(() => expect(createRequest).toHaveBeenCalled());
    expect(screen.getByTestId("hero-reqstate").textContent).toBe("failed");
  });

  it("lets the user retry after a failure", async () => {
    serverModeOn = true;
    createRequest.mockRejectedValueOnce({ status: 500 });
    render(<Detail />);
    await userEvent.click(screen.getByText("request"));
    await waitFor(() =>
      expect(screen.getByTestId("hero-reqstate").textContent).toBe("failed"),
    );
    // A failed request must stay actionable.
    createRequest.mockResolvedValueOnce(undefined);
    await userEvent.click(screen.getByText("request"));
    await waitFor(() =>
      expect(screen.getByTestId("hero-reqstate").textContent).toBe("requested"),
    );
  });
  async function recovery117(resolveFresh = true) {
    const old = { fileName: "show.mp4", streamURL: "https://cdn.example/old117.mp4", codec: "H.264" };
    const fresh = { ...old, streamURL: "https://cdn.example/new117.mp4" };
    const resolveStream = vi.fn().mockResolvedValueOnce(old);
    if (resolveFresh) resolveStream.mockResolvedValue(fresh);
    else resolveStream.mockRejectedValue(new Error("fresh resolve failed"));
    mockServices.debrid = { hasServices: true, resolveStream, getTranscodeHLS: vi.fn(async () => null) };
    mockStreams.rows = [{ result: TorrentResult.fromSearch({ infoHash: "HASH", title: "show.mp4", sizeBytes: 1_000, seeders: 1, leechers: 0, indexerName: "test" }), cachedOn: "real_debrid" }];
    render(<Detail />);
    await userEvent.click(screen.getByTestId("resolve-and-play-stream"));
    await waitFor(() => expect(screen.getByTestId("player")).toHaveAttribute("data-url", old.streamURL));
    return { old, fresh };
  }
  it("[recovery117-resolve] failed fresh resolution never invokes old-reader cleanup", async () => {
    const f = await recovery117(false); const cleanup = vi.fn(async () => {});
    await expect(capturedRefreshCurrentSource!(88, {}, cleanup)).rejects.toThrow("fresh resolve failed");
    expect(cleanup).not.toHaveBeenCalled(); expect(screen.getByTestId("player")).toHaveAttribute("data-url", f.old.streamURL);
  });
  it("[recovery117-order] awaits cleanup before committing a freshly resolved stream", async () => {
    const f = await recovery117(); let release!: () => void;
    const cleanup = vi.fn(() => new Promise<void>(r => { release = r; }));
    let task!: Promise<void>; act(() => { task = capturedRefreshCurrentSource!(88, {}, cleanup); });
    await waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
    expect(screen.getByTestId("player")).toHaveAttribute("data-url", f.old.streamURL);
    await act(async () => { release(); await task; });
    expect(screen.getByTestId("player")).toHaveAttribute("data-url", f.fresh.streamURL);
  });
  it("[recovery117-stale] a close during awaited cleanup never mounts or warms a successor", async () => {
    await recovery117(); let release!: () => void;
    const cleanup = vi.fn(() => new Promise<void>(r => { release = r; }));
    let task!: Promise<void>; act(() => { task = capturedRefreshCurrentSource!(88, {}, cleanup); });
    await waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByRole("button", { name: "close-player" }));
    await act(async () => { release(); await task; });
    expect(screen.queryByTestId("player")).toBeNull();
  });
  it.each(["409", "503", "timeout"])("[recovery117-refusal] cleanup %s never commits the fresh stream", async failure => {
    const f = await recovery117(); const cleanup = vi.fn(async () => { throw new Error(failure); });
    await expect(capturedRefreshCurrentSource!(88, {}, cleanup)).rejects.toThrow(failure);
    expect(cleanup).toHaveBeenCalledOnce(); expect(screen.getByTestId("player")).toHaveAttribute("data-url", f.old.streamURL);
  });

});
