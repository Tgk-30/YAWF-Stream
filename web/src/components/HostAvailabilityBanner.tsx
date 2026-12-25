import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  SERVER_REQUEST_FAILED_EVENT,
  SERVER_RETURNED_EVENT,
  SERVER_UNREACHABLE_MESSAGE,
} from "../lib/serverFetch";
import { configuredServerURL, isServerMode } from "../lib/serverMode";
import "./HostAvailabilityBanner.css";

type AvailabilityFailure =
  | { kind: "offline" }
  | { kind: "server"; message: string };

const HEALTH_CHECK_INTERVAL_MS = 60_000;
/** While the connection is lost, look more often so the message goes away soon
 * after the server is back. */
const LOST_CHECK_INTERVAL_MS = 10_000;
const HEALTH_CHECK_TIMEOUT_MS = 8_000;
/** A page can fail several requests at once; one check answers for all. */
const FAILED_REQUEST_CHECK_GAP_MS = 3_000;
/** After a short hiccup the page that failed loads again by itself. Not more
 * often than this: one request can keep failing while the server is fine. */
const HICCUP_RETRY_GAP_MS = 60_000;

/** Goes away by itself when the server answers. If it had the focus, the page
 * gets it, or the keyboard and the TV remote are left without a highlight. For
 * the same reason it is not disabled while it looks. */
function RetryButton({ checking, onRetry }: { checking: boolean; onRetry: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (document.activeElement !== button) return;
      queueMicrotask(() =>
        document.querySelector<HTMLElement>(".route-frame")?.focus({ preventScroll: true }),
      );
    };
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      className="host-availability-retry"
      aria-disabled={checking}
      onClick={checking ? undefined : onRetry}
    >
      {checking ? "Checking" : "Retry"}
    </button>
  );
}

export function HostAvailabilityBanner() {
  const [failure, setFailure] = useState<AvailabilityFailure | null>(null);
  const [checking, setChecking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const serverURL = configuredServerURL();
  const lastCheckRef = useRef(0);
  const lastHiccupRef = useRef(-HICCUP_RETRY_GAP_MS);
  const wasDownRef = useRef(false);

  /** Only a pressed Retry says "Checking"; the regular checks stay quiet. */
  const check = useCallback(async (pressed = false, afterFailedRequest = false) => {
    if (!isServerMode() || serverURL == null) {
      setFailure(null);
      return;
    }
    if (navigator.onLine === false) {
      setFailure({ kind: "offline" });
      return;
    }

    lastCheckRef.current = Date.now();
    if (pressed) setChecking(true);
    const controller = new AbortController();
    const timeout = window.setTimeout(
      () => controller.abort(),
      HEALTH_CHECK_TIMEOUT_MS,
    );
    try {
      const response = await fetch(`${serverURL}/api/health`, {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Health check failed (${response.status}).`);
      }
      setFailure(null);
      if (
        afterFailedRequest &&
        !wasDownRef.current &&
        Date.now() - lastHiccupRef.current >= HICCUP_RETRY_GAP_MS
      ) {
        lastHiccupRef.current = Date.now();
        window.dispatchEvent(new Event(SERVER_RETURNED_EVENT));
      }
    } catch (error) {
      setFailure({
        kind: "server",
        message:
          error instanceof DOMException && error.name === "AbortError"
            ? "The server did not respond before the connection timed out."
            : error instanceof Error && !(error instanceof TypeError)
              ? error.message
              : // The browser's own words here are "Failed to fetch".
                SERVER_UNREACHABLE_MESSAGE,
      });
    } finally {
      window.clearTimeout(timeout);
      if (pressed) setChecking(false);
    }
  }, [serverURL]);

  useEffect(() => {
    if (!isServerMode() || serverURL == null) return;
    void check(attempt > 0);
    const handleOnline = () => void check();
    const handleOffline = () => setFailure({ kind: "offline" });
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void check();
    };
    let planned: number | undefined;
    const handleFailedRequest = () => {
      if (planned != null) return;
      const next = lastCheckRef.current + FAILED_REQUEST_CHECK_GAP_MS - Date.now();
      planned = window.setTimeout(() => {
        planned = undefined;
        void check(false, true);
      }, Math.max(0, next));
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener(SERVER_REQUEST_FAILED_EVENT, handleFailedRequest);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener(SERVER_REQUEST_FAILED_EVENT, handleFailedRequest);
      window.clearTimeout(planned);
    };
  }, [attempt, check, serverURL]);

  const lost = failure?.kind === "server";
  useEffect(() => {
    if (failure == null && wasDownRef.current) {
      window.dispatchEvent(new Event(SERVER_RETURNED_EVENT));
    }
    wasDownRef.current = failure != null;
  }, [failure]);
  useEffect(() => {
    if (!isServerMode() || serverURL == null) return;
    const interval = window.setInterval(
      () => void check(),
      lost ? LOST_CHECK_INTERVAL_MS : HEALTH_CHECK_INTERVAL_MS,
    );
    return () => window.clearInterval(interval);
  }, [check, lost, serverURL]);

  if (failure == null) return null;

  const offline = failure.kind === "offline";
  return (
    <aside
      className={`host-availability${offline ? " is-offline" : ""}`}
      role="alert"
      aria-live="assertive"
    >
      <div>
        <strong>{offline ? "This device is offline" : "Server connection lost"}</strong>
        <p>
          {offline
            ? "Reconnect this device to the internet or your home network, then retry."
            : `${failure.message} The host may be asleep, powered off, or unavailable on this network.`}
        </p>
        {!offline && (
          <p>
            Keep the server awake for remote streaming. For access away from
            home, follow Settings &gt; Server &gt; Remote access.
          </p>
        )}
      </div>
      <RetryButton checking={checking} onRetry={() => setAttempt((current) => current + 1)} />
    </aside>
  );
}
