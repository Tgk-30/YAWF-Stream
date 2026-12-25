// Cross-environment HTTP for the ported services.
//
// The indexer/debrid/AI/sync services all take an injectable `fetchImpl` of the
// shape `(url, init?: { method?, headers?, body? }) => Promise<{ status, text() }>`
// (a subset of the DOM `fetch`). In a plain browser, the global `fetch` is the
// right implementation - but indexer/debrid/addon hosts are third-party origins
// that don't send CORS headers, so a browser request to them is blocked.
//
// Inside the Tauri desktop webview we route those requests through the Rust side
// via `@tauri-apps/plugin-http`'s `fetch`, which performs the request natively
// (no CORS preflight, no same-origin policy) and returns a standard `Response`.
// That `Response` already exposes `status` + `text()`, so adapting it to the
// services' `FetchImpl` shape is a thin pass-through.
//
// `appFetch` degrades to the global `fetch` whenever we're NOT under Tauri, so
// the same call site works in both the browser (`npm run dev`) and the desktop
// build. TMDB/OMDB are CORS-friendly and work on either path.

import { isTauri } from "./tauri";
import {
  NetworkBlockedError,
  categoryForUrl,
  getNetworkMode,
  isNetworkAllowed,
  isRequestExempt,
} from "./networkPolicy";
import { configuredServerURL } from "./serverMode";

/** The user's own companion server (loopback, LAN, or tailnet) is never gated:
 *  it is their infrastructure, not the public internet. Loopback is already
 *  exempt via isRequestExempt; this covers a non-loopback configured host. */
function isConfiguredServerHost(url: string): boolean {
  const server = configuredServerURL();
  if (server == null) return false;
  try {
    return new URL(url).host === new URL(server).host;
  } catch {
    return false;
  }
}

/** The superset fetch signature the ported services inject. It is structurally
 * assignable to each service module's local `FetchImpl` (indexers accept only
 * `{ headers }`; debrid/AI/sync also accept `method`/`body`). */
export type FetchImpl = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

/** The Tauri plugin's `fetch`, loaded lazily so the browser bundle never tries
 * to resolve the Tauri runtime at module-eval time (it's only present in the
 * desktop webview). Cached after the first successful import. */
type TauriFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;
let cachedTauriFetch: TauriFetch | null = null;

async function loadTauriFetch(): Promise<TauriFetch> {
  if (cachedTauriFetch != null) return cachedTauriFetch;
  const mod = await import("@tauri-apps/plugin-http");
  cachedTauriFetch = mod.fetch as TauriFetch;
  return cachedTauriFetch;
}

/** Addresses the person gave for a source or an AI service, on a port of their
 * own. The apps open other ports than 80 and 443 only after the native part has
 * been told the address, so the first request to one asks for it. */
const ownAddresses = new Map<string, Promise<void> | null>();

export function rememberOwnAddress(address: string): void {
  try {
    const url = new URL(address.trim());
    if (/^https?:$/.test(url.protocol) && url.port !== "" && !ownAddresses.has(url.origin)) {
      ownAddresses.set(url.origin, null);
    }
  } catch {
    // Half typed, or no address at all.
  }
}

async function allowOwnAddress(url: string): Promise<void> {
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return;
  }
  if (!ownAddresses.has(origin)) return;
  let allowed = ownAddresses.get(origin) ?? null;
  if (allowed == null) {
    allowed = import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke<void>("allow_own_address", { address: origin }))
      .catch(() => {
        // The request itself then says that it is not allowed.
        ownAddresses.set(origin, null);
      });
    ownAddresses.set(origin, allowed);
  }
  await allowed;
}

/** A service that gave no answer at all, in words for the person watching. The
 * system's own are "Failed to fetch" in a browser, and in the apps the whole
 * address, with any key in it. */
async function reach(url: string, init: RequestInit | undefined, transport: TauriFetch): Promise<Response> {
  try {
    return await transport(url, init);
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    const stopped = init?.signal?.aborted === true || /abort|cancel|timed? ?out/i.test(`${(error as Error | null)?.name} ${said}`);
    if (stopped) throw error;
    let host = "The address";
    try {
      host = new URL(url).host;
    } catch {
      // A source typed by hand can be no address at all.
    }
    throw new TypeError(
      /not allowed/i.test(said)
        ? `This app is not allowed to open ${host}.`
        : `${host} could not be reached. Check your connection.`,
      { cause: error },
    );
  }
}

/** A CORS-free fetch for the ported services.
 *
 * Under Tauri it dynamically imports the plugin's `fetch` (which proxies through
 * Rust); everywhere else it uses the global `fetch`. The returned `Response` in
 * both cases satisfies the services' `{ status, text() }` contract directly, so
 * no body-buffering adapter is needed. If the dynamic import ever fails (e.g. a
 * misbuilt desktop bundle), we fall back to the global `fetch` rather than throw
 * so the service still attempts the request. */
export const appFetch: FetchImpl = async (url, init) => {
  const category = categoryForUrl(url);
  if (
    category != null &&
    !isRequestExempt(url) &&
    !isConfiguredServerHost(url) &&
    !isNetworkAllowed(category)
  ) {
    throw new NetworkBlockedError(category, getNetworkMode(), url);
  }
  const requestInit = init as RequestInit | undefined;
  if (isTauri()) {
    let tauriFetch: TauriFetch;
    try {
      tauriFetch = await loadTauriFetch();
    } catch {
      // Plugin unavailable - degrade to the global fetch (which may CORS-fail,
      // but that's the same behavior as a non-Tauri browser).
      return reach(url, requestInit, fetch);
    }
    await allowOwnAddress(url);
    // Once the native transport is available, its request result is
    // authoritative. Replaying a rejected write through browser fetch can
    // duplicate a request whose remote outcome is unknown.
    return reach(url, requestInit, tauriFetch);
  }
  return reach(url, requestInit, fetch);
};
