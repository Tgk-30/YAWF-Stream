import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, PlaylistLoaderContext } from "hls.js";

type PlaylistLoader = Loader<PlaylistLoaderContext>;
type PlaylistLoaderClass = { new (config: HlsConfig): PlaylistLoader };

/** Ask again this long after the first list, or after a list without news. */
const RECHECK_MS = 1_000;
/** After this many answers without news, hls.js goes back to its own timing. */
const MAX_RECHECKS = 8;

/** Seconds of film a list offers, or null once the list is complete. */
function publishedSeconds(playlist: string): number | null {
  if (/^#EXT-X-ENDLIST\s*$/m.test(playlist)) return null;
  let seconds = 0;
  for (const match of playlist.matchAll(/^#EXTINF:([0-9.]+)/gm)) seconds += Number(match[1]);
  return Number.isFinite(seconds) ? seconds : null;
}

function targetSeconds(playlist: string): number {
  return Number(/^#EXT-X-TARGETDURATION:(\d+)/m.exec(playlist)?.[1] ?? 0);
}

/**
 * The server lists a film piece by piece while it is still being prepared.
 * hls.js looks for new pieces only once per piece length. Right after the start
 * the list has a single piece, so the player reached its end at the very moment
 * hls.js asked for the next one, and every start had a stop after six seconds.
 *
 * This loader asks early while little is prepared, and holds an answer without
 * news until there is news. With enough film ahead it changes nothing.
 */
export function growingPlaylistLoader(Base: unknown, playhead: () => number): PlaylistLoaderClass {
  const PlainLoader = Base as PlaylistLoaderClass;
  let lastPlaylist: string | null = null;

  return class implements PlaylistLoader {
    private inner: PlaylistLoader;
    private timer: ReturnType<typeof setTimeout> | undefined;
    context: PlaylistLoaderContext | null = null;

    constructor(private readonly config: HlsConfig) {
      this.inner = new PlainLoader(config);
    }

    get stats() { return this.inner.stats; }

    getCacheAge = () => this.inner.getCacheAge?.() ?? null;
    getResponseHeader = (name: string) => this.inner.getResponseHeader?.(name) ?? null;

    abort() {
      clearTimeout(this.timer);
      this.inner.abort();
    }

    destroy() {
      clearTimeout(this.timer);
      this.context = null;
      this.inner.destroy();
    }

    load(context: PlaylistLoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<PlaylistLoaderContext>) {
      this.context = context;
      if ((context.type as string) !== "level") {
        this.inner.load(context, config, callbacks);
        return;
      }
      let rechecks = 0;
      const attempt = () => this.inner.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, loaded, details) => {
          const playlist = typeof response.data === "string" ? response.data : "";
          const published = publishedSeconds(playlist);
          const target = targetSeconds(playlist);
          const short = published != null && target > 0 && published - playhead() < target * 2;
          if (short && lastPlaylist == null) {
            // hls.js counts the wait for the next request from this moment.
            stats.loading.start -= Math.max(0, target * 1_000 - RECHECK_MS);
          } else if (short && playlist === lastPlaylist && rechecks < MAX_RECHECKS) {
            rechecks += 1;
            this.timer = setTimeout(() => {
              this.inner.destroy();
              this.inner = new PlainLoader(this.config);
              attempt();
            }, RECHECK_MS);
            return;
          }
          lastPlaylist = playlist;
          callbacks.onSuccess(response, stats, loaded, details);
        },
      });
      attempt();
    }
  };
}
