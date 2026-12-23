import { serverHlsLeaseTarget } from "./serverApi";
import { readCsrfToken } from "./serverSession";

export interface ServerHlsLeaseIdentity {
  target: string;
  sessionId: string;
  generation: string;
}

/** Reuse the master-derived trust boundary before mutating one exact job. */
export function serverHlsLeaseIdentity(target: string): ServerHlsLeaseIdentity | null {
  try {
    const parsed = new URL(target);
    const master = new URL("index.m3u8", parsed).href;
    const child = `${parsed.pathname.split("/").pop()}${parsed.search}`;
    if (serverHlsLeaseTarget(master, `#EXTM3U\n${child}\n`) !== target) return null;
    const match = /\/api\/stream\/([A-Za-z0-9_-]{1,120})\/(?:1080p|720p|480p|360p)\.m3u8$/.exec(parsed.pathname);
    const generation = parsed.searchParams.get("generation");
    if (match == null || generation == null) return null;
    return { target, sessionId: match[1]!, generation };
  } catch {
    return null;
  }
}

/** Stop the server converting a film the viewer has closed. Without this the
 * encoder ran on for two minutes, and a small server refused the next film.
 * Best effort: a missed request still ends with the server's own idle check. */
export function closeServerHls(target: string): void {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  void releaseServerHlsGeneration(target, controller.signal, true)
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
}

/** The same, for a page that is being reloaded or closed. The browser drops a
 * request the page makes at that point when an offline worker is in charge of
 * it, so the worker, which outlives the page, sends it instead. */
export function closeServerHlsWithPage(target: string): void {
  const worker = typeof navigator === "undefined" ? null : navigator.serviceWorker?.controller;
  const identity = serverHlsLeaseIdentity(target);
  const csrf = readCsrfToken();
  if (worker == null || identity == null || !csrf || new URL(target).origin !== window.location.origin) {
    closeServerHls(target);
    return;
  }
  worker.postMessage({ type: "yawf:stop-converting", url: releaseUrl(target), generation: identity.generation, csrf });
}

function releaseUrl(target: string): string {
  const url = new URL(target);
  url.pathname = url.pathname.replace(/\/(?:1080p|720p|480p|360p)\.m3u8$/, "/transcode/release");
  url.search = "";
  return url.href;
}

/** Which server stream an address belongs to, whatever quality it asks for. */
export function serverStreamSession(url: string): string | null {
  return /\/api\/stream\/([A-Za-z0-9_-]{1,120})(?:[/?#]|$)/.exec(url)?.[1] ?? null;
}

/** Release only a detached reader's exact generation, never its raw grant.
 * `closed` lets the same stream convert again if the film is reopened. */
export async function releaseServerHlsGeneration(target: string, signal: AbortSignal, closed = false): Promise<void> {
  const identity = serverHlsLeaseIdentity(target);
  if (identity == null) throw new Error("Untrusted stream cleanup target.");
  const csrf = readCsrfToken();
  if (csrf == null || csrf.length === 0) throw new Error("Sign in again before replacing this stream.");
  const response = await fetch(releaseUrl(target), {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    headers: { "content-type": "application/json", "x-csrf-token": csrf },
    body: JSON.stringify({ generation: identity.generation, ...(closed ? { closed: true } : {}) }),
    ...(closed ? { keepalive: true } : {}),
    signal,
  });
  if (!response.ok) {
    throw Object.assign(new Error("The previous stream could not be safely stopped."), { status: response.status });
  }
  const text = await response.text();
  let result: unknown;
  try { result = text.length <= 4096 ? JSON.parse(text) : null; } catch { result = null; }
  if (response.status !== 200 || result == null || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
    throw new Error("The server did not confirm that the previous stream stopped.");
  }
}

