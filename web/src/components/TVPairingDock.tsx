import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  createTVRemoteSession,
  fetchTVRemoteSession,
  revokeTVRemoteSession,
} from "../lib/serverApi";
import { configuredServerURL, isServerMode } from "../lib/serverMode";
import {
  acknowledgedRemoteSequence,
  setTVRemoteSession,
  useTVRemoteSession,
} from "../lib/tvRemoteSession";
import { useModalA11y } from "./useModalA11y";
import "./TVRemote.css";

const PAIRED_CHECK_MS = 2_000;

/** What to type in the phone's browser, or null when this TV is the server's own
 *  computer: the address it uses for itself leads a phone nowhere. */
function phoneAddress(): string | null {
  const base = (configuredServerURL() ?? window.location.origin).replace(/\/+$/, "");
  const address = base.replace(/^https?:\/\//, "");
  return /^(localhost|127\.|\[::1\])/.test(address) ? null : `${address}/remote`;
}

/** Keeps the TV's phone-remote session alive, and shows its one-time pairing
 *  code in a dialog when the nav rail's "Phone remote" opens it. Nothing is
 *  drawn while it is closed, so it never sits over the TV screens. */
export function TVPairingDock({
  covered = false,
  open = false,
  onClose,
}: {
  covered?: boolean;
  open?: boolean;
  onClose: () => void;
}) {
  const session = useTVRemoteSession();
  const [error, setError] = useState<string | null>(null);
  const [expiredSessionId, setExpiredSessionId] = useState<string | null>(null);
  const [pairedSessionId, setPairedSessionId] = useState<string | null>(null);
  const newCodeHintId = useId();
  const titleId = useId();
  const showing = open && !covered;
  const dialogRef = useModalA11y<HTMLDivElement>(onClose, showing);
  const refreshInFlight = useRef(false);
  const pairingDeadline = session == null ? NaN : Date.parse(session.pairingExpiresAt);
  const codeExpired = session != null && (
    expiredSessionId === session.id || !Number.isFinite(pairingDeadline) || pairingDeadline <= Date.now()
  );

  const refresh = useCallback(async () => {
    if (!isServerMode() || refreshInFlight.current) return;
    refreshInFlight.current = true;
    const previous = session;
    setError(null);
    setTVRemoteSession(null);
    try {
      if (previous != null) {
        await revokeTVRemoteSession(previous.id).catch(() => {});
      }
      const next = await createTVRemoteSession();
      setTVRemoteSession(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      refreshInFlight.current = false;
    }
  }, [session]);

  useEffect(() => {
    if (!covered && session == null && !refreshInFlight.current) void refresh();
  }, [covered, refresh, session]);

  useEffect(() => {
    if (session == null || codeExpired) return;
    // The deadline belongs to the one-time code, not the paired controller.
    // Hide the code locally without revoking or recreating the viewer session.
    const timer = window.setTimeout(
      () => setExpiredSessionId(session.id),
      Math.max(0, pairingDeadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [codeExpired, pairingDeadline, session]);

  // A server restart drops every remote session. Check this one when the
  // dialog opens so the TV never shows a code that can no longer pair, and keep
  // checking so it says when a phone has used the code.
  useEffect(() => {
    if (!showing || session == null) return;
    let current = true;
    let timer: number | undefined;
    const check = async () => {
      try {
        const state = await fetchTVRemoteSession(session.id, acknowledgedRemoteSequence(session.id));
        if (!current) return;
        setPairedSessionId(state.paired ? session.id : null);
      } catch (reason) {
        if (!current) return;
        if (reason instanceof Error && (reason as Error & { status?: number }).status === 404) {
          setTVRemoteSession(null);
          return;
        }
      }
      timer = window.setTimeout(() => void check(), PAIRED_CHECK_MS);
    };
    void check();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [session, showing]);

  // Detail, the player and other overlays own the screen: close rather than
  // reopen over them later. The session itself stays for a paired phone.
  useEffect(() => {
    if (covered && open) onClose();
  }, [covered, open, onClose]);

  if (!showing) return null;
  const paired = session != null && pairedSessionId === session.id;

  return (
    <div className="tv-pairing-scrim">
      <div
        ref={dialogRef}
        className="tv-pairing-dock glass-raised"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <h2 id={titleId} className="tv-pairing-eyebrow">Phone remote</h2>
        {!isServerMode() ? (
          <p>TV mode needs Server Mode. Open this screen from your YAWF Stream server.</p>
        ) : session != null ? (
          <>
            {paired ? (
              <>
                <strong className="tv-pairing-paired" role="status">Your phone is paired</strong>
                <p>Start a film, then use the phone to pause, skip or stop it.</p>
              </>
            ) : codeExpired ? (
              <p role="status">The pairing code has expired.</p>
            ) : (
              <>
                <strong className="tv-pairing-code">{session.pairingCode}</strong>
                {phoneAddress() != null ? (
                  <p>On your phone, open <b>{phoneAddress()}</b> and enter this one-time code.</p>
                ) : (
                  <p>On your phone, open this server&rsquo;s address with <b>/remote</b> after it, and enter this one-time code.</p>
                )}
              </>
            )}
            <p id={newCodeHintId}>
              {paired
                ? "Pairing another phone disconnects this one."
                : "Creating a new code disconnects any paired phone."}
            </p>
            <button
              type="button"
              className="btn"
              aria-describedby={newCodeHintId}
              onClick={() => void refresh()}
            >
              {paired ? "Pair another phone" : "New code"}
            </button>
          </>
        ) : error == null ? (
          <p>Creating a private pairing code…</p>
        ) : (
          <>
            <p role="alert">{error}</p>
            <button type="button" className="btn" onClick={() => void refresh()}>
              Retry
            </button>
          </>
        )}
        <button type="button" className="btn tv-pairing-close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
