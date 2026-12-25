import { renewServerHlsLease, serverHlsLeaseTarget } from "./serverApi";

const RENEW_MS = 30_000;
const RETRY_MS = 5_000;
const REQUEST_TIMEOUT_MS = 8_000;

/** Keeps a server conversion alive while the TV app is playing it.
 *
 * The TV app reads the film by itself. Once it has the whole playlist it goes
 * quiet while paused, and the server throws an unread conversion away after two
 * minutes, so Play then failed. The app does report its position every second,
 * paused or not, so each report doubles as a sign that the film is still wanted.
 */
export function keepAndroidTvHls(url: string, onTarget: (target: string) => void): {
  pulse: () => void;
  stop: () => void;
} {
  let target: string | null = null;
  let nextAt = 0;
  let controller: AbortController | null = null;
  let stopped = false;

  const pulse = () => {
    if (stopped || controller != null || Date.now() < nextAt) return;
    const current = new AbortController();
    controller = current;
    nextAt = Date.now() + RENEW_MS;
    const timer = setTimeout(() => current.abort(), REQUEST_TIMEOUT_MS);
    void (async () => {
      if (target != null) {
        await renewServerHlsLease(target, current.signal);
        return;
      }
      // The same address the TV is reading, so this finds its conversion
      // instead of starting another.
      const response = await fetch(url, {
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/vnd.apple.mpegurl" },
        signal: current.signal,
      });
      const found = response.ok ? serverHlsLeaseTarget(url, await response.text()) : null;
      if (stopped) return;
      if (found == null) nextAt = Date.now() + RETRY_MS;
      else {
        target = found;
        onTarget(found);
      }
    })()
      .catch(() => { nextAt = Date.now() + RETRY_MS; })
      .finally(() => {
        clearTimeout(timer);
        if (controller === current) controller = null;
      });
  };

  return {
    pulse,
    stop: () => {
      stopped = true;
      controller?.abort();
    },
  };
}
