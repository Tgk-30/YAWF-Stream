// UpdateBanner - the in-app auto-update prompt.
//
// Mounted once from App.tsx. On mount it runs the launch-time update check
// (checkForUpdates), which is a no-op in a plain browser (isTauri-gated inside
// updater.ts) - so in the browser this component renders nothing and has no
// effect. Under the desktop Tauri shell, when a newer signed release is
// available it slides a small non-blocking glass toast in from the bottom-right.
// A hosted server bundle whose audited native ABI floor is newer than the native
// package gets a blocking, non-dismissible compatibility update. Server or
// Android-only version bumps do not raise that floor. Installing applies the
// update and then relaunches the app. Optional failures remain dismissible;
// compatibility failures stay blocking until native compatibility is restored.

import { useEffect, useRef, useState } from "react";
import {
  checkForUpdates,
  markUpdateChecked,
  updateCheckAgeMs,
  WEEKLY_UPDATE_CHECK_MS,
  type PendingUpdate,
  type UpdateCheckResult,
} from "../lib/updater";
import { isNetworkAllowed } from "../lib/networkPolicy";
import type { NetworkMode } from "../lib/networkPolicy";
import {
  compareAppVersions,
  DESKTOP_NATIVE_COMPATIBILITY_FLOOR,
  getNativeAppVersion,
  requiresDesktopNativeUpdate,
} from "../lib/appVersion";
import { isDesktopTauri, isTauri } from "../lib/tauri";
import { isDesktopWorking } from "../lib/desktopWork";
import { Icon } from "./Icon";
import "./UpdateBanner.css";

type Phase = "checking" | "idle" | "waiting" | "installing" | "error";

type CompatibilityRequirement = {
  currentVersion: string;
  compatibilityFloor: string;
};

type FailureReason =
  | "no-compatible-release"
  | "privacy-blocked"
  | "check-failed"
  | "install-failed";

// How often the running app re-evaluates whether a weekly check is due. The
// actual network check is gated on WEEKLY_UPDATE_CHECK_MS having elapsed, so
// this poll interval only bounds how promptly a long-running instance notices
// the week has passed - it does not itself hit the network every 6h.
const UPDATE_POLL_MS = 6 * 60 * 60 * 1000;
const FAILED_CHECK_RETRY_MS = 15 * 60 * 1000;
// Hosting and downloads end without telling this screen, so look again.
const BUSY_RECHECK_MS = 30 * 1000;

export function UpdateBanner({
  autoCheck,
  autoInstall,
  networkMode = "standard",
  watching = false,
  nativeCompatibilityFloor = DESKTOP_NATIVE_COMPATIBILITY_FLOOR,
}: {
  autoCheck: boolean;
  autoInstall: boolean;
  networkMode?: NetworkMode;
  /** Something is playing, here or on a TV. Installing closes the app. */
  watching?: boolean;
  /** Audited native ABI floor, independent from the rendered UI version. */
  nativeCompatibilityFloor?: string;
}) {
  const [update, setUpdate] = useState<PendingUpdate | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [compatibility, setCompatibility] =
    useState<CompatibilityRequirement | null>(null);
  const [failureReason, setFailureReason] = useState<FailureReason | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  /** 0..1 install fraction, or null for an indeterminate (unknown-size) bar. */
  const [progress, setProgress] = useState<number | null>(0);

  // The version the user dismissed this session - so the weekly re-check doesn't
  // re-surface the SAME version, but a LATER one still gets through. A ref (not
  // state) so the check closure reads the current value without re-running.
  const dismissedVersionRef = useRef<string | null>(null);
  // True while an update is actively surfaced/installing so the weekly poll
  // doesn't re-check over the top of it. Cleared on dismiss so the poll resumes.
  const pendingRef = useRef(false);
  // Share an in-flight feed request across effect refreshes and foreground
  // signals. This prevents duplicate network checks without accepting stale UI.
  const checkPromiseRef = useRef<Promise<UpdateCheckResult> | null>(null);
  const lastNativeVersionRef = useRef<string | null>(null);
  const nativeCompatibilityFloorRef = useRef(nativeCompatibilityFloor);
  nativeCompatibilityFloorRef.current = nativeCompatibilityFloor;
  // A failed optional check is not a weekly success. Keep its retry deadline
  // across effect refreshes, without persisting a stale failure across launches.
  const failedRetryAtRef = useRef<number | null>(null);
  const unpersistedSuccessAtRef = useRef<number | null>(null);
  // Installation is not safely repeatable. Keep one operation even if a user
  // double-clicks or an automatic path races a foreground signal.
  const installPromiseRef = useRef<Promise<void> | null>(null);
  // A queued install is still preventable when privacy changes before the
  // updater plugin starts. Once the plugin call has begun, changing policy
  // cannot truthfully claim to cancel that physical operation.
  const installStartedRef = useRef(false);
  // Event handlers from a prior render can remain queued or retained. Read the
  // current policy through a ref rather than trusting their captured props.
  const networkModeRef = useRef(networkMode);
  networkModeRef.current = networkMode;
  const autoInstallRef = useRef(autoInstall);
  autoInstallRef.current = autoInstall;
  const watchingRef = useRef(watching);
  watchingRef.current = watching;
  // Ends the current wait for a quiet moment: look again, go ahead because the
  // user said so, or give up.
  const endWaitRef = useRef<((next: "look" | "go" | "stop") => void) | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      endWaitRef.current?.("stop");
    };
  }, []);

  useEffect(() => {
    if (!watching) endWaitRef.current?.("look");
  }, [watching]);

  const currentRequirement = (
    fallback: CompatibilityRequirement | null,
  ): CompatibilityRequirement | null => {
    const currentVersion = lastNativeVersionRef.current ?? fallback?.currentVersion;
    const compatibilityFloor = nativeCompatibilityFloorRef.current;
    return currentVersion != null && requiresDesktopNativeUpdate(currentVersion, compatibilityFloor)
      ? { currentVersion, compatibilityFloor }
      : null;
  };

  const beginInstall = (
    pending: PendingUpdate,
    initialRequirement: CompatibilityRequirement | null,
    startedBy: "automatic" | "manual",
  ) => {
    if (installPromiseRef.current != null) return installPromiseRef.current;
    let intent = startedBy;
    // Nobody asked for an automatic restart, so it also waits for hosting and
    // downloads. One the user asked for only waits for what they are watching.
    const isBusy = async () =>
      watchingRef.current ||
      (intent === "automatic" && (await isDesktopWorking())) ||
      watchingRef.current;
    const untilQuiet = async (): Promise<boolean> => {
      while (await isBusy()) {
        if (!mountedRef.current) return false;
        setPhase("waiting");
        const next = await new Promise<"look" | "go" | "stop">((resolve) => {
          const timer = setTimeout(() => resolve("look"), BUSY_RECHECK_MS);
          endWaitRef.current = (reason) => {
            clearTimeout(timer);
            resolve(reason);
          };
        });
        endWaitRef.current = null;
        if (next === "stop") return false;
        if (next === "go") {
          intent = "manual";
          break;
        }
      }
      if (mountedRef.current) setPhase("installing");
      return mountedRef.current;
    };
    let requirement = currentRequirement(initialRequirement);
    const suspendForPrivacy = () => {
      pendingRef.current = false;
      if (!mountedRef.current) return;
      setUpdate(null);
      setCompatibility(requirement);
      setFailureReason(requirement == null ? null : "privacy-blocked");
      setPhase(requirement == null ? "idle" : "error");
    };
    const admitInstall = () => {
      requirement = currentRequirement(requirement);
      if (!isNetworkAllowed("updates", networkModeRef.current)) {
        suspendForPrivacy();
        return false;
      }
      if (requirement != null && compareAppVersions(pending.version, requirement.compatibilityFloor) < 0) {
        pendingRef.current = false;
        if (mountedRef.current) {
          setUpdate(null);
          setCompatibility(requirement);
          setFailureReason("no-compatible-release");
          setPhase("error");
        }
        return false;
      }
      if (intent === "automatic" && !autoInstallRef.current) {
        if (mountedRef.current) {
          setCompatibility(requirement);
          setFailureReason(null);
          setPhase("idle");
        }
        return false;
      }
      return true;
    };
    if (!admitInstall()) return Promise.resolve();
    setFailureReason(null);
    setPhase(intent === "automatic" && watchingRef.current ? "waiting" : "installing");
    setProgress(0);
    const operation = Promise.resolve().then(async () => {
      // Streaming needs the connection too, so do not even download yet.
      if (intent === "automatic" && !(await untilQuiet())) return;
      // Re-check immediately before entering the updater plugin. This closes
      // the gap between a click/auto-install decision and its queued microtask.
      if (!admitInstall()) return;
      installStartedRef.current = true;
      await pending.install((fraction) => {
        if (mountedRef.current) setProgress(fraction);
      }, untilQuiet);
    });
    installPromiseRef.current = operation;
    void operation
      .catch(() => {
        if (!isNetworkAllowed("updates", networkModeRef.current)) {
          suspendForPrivacy();
          return;
        }
        if (mountedRef.current) {
          setCompatibility(requirement);
          setFailureReason("install-failed");
          setPhase("error");
        }
      })
      .finally(() => {
        installStartedRef.current = false;
        if (installPromiseRef.current === operation) {
          installPromiseRef.current = null;
        }
      });
    return operation;
  };

  // Hide an optional update as soon as its download becomes disallowed. Keep
  // a mandatory compatibility gate visible with the precise privacy reason.
  // An updater call that already started remains represented as installing,
  // because a policy change cannot cancel work already admitted to the plugin.
  useEffect(() => {
    if (
      isNetworkAllowed("updates", networkMode) ||
      installStartedRef.current
    ) {
      return;
    }
    endWaitRef.current?.("stop");
    pendingRef.current = false;
    setUpdate(null);
    if (compatibility == null) {
      setFailureReason(null);
      setPhase("idle");
    } else {
      setFailureReason("privacy-blocked");
      setPhase("error");
    }
  }, [compatibility, networkMode]);

  // Check on launch, then re-check weekly for long-running instances. A hosted
  // bundle only blocks when its audited native ABI floor is above the installed
  // desktop. A mandatory recovery check can bypass autoCheck, but installation
  // still follows autoInstall and network privacy is always honored.
  useEffect(() => {
    // Native Android owns its independent APK channel, never the server version.
    if (isTauri() && !isDesktopTauri()) return;
    let cancelled = false;
    let compatibilityResolved = false;
    let automaticRequirement: CompatibilityRequirement | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const sharedCheck = (): Promise<UpdateCheckResult> => {
      const existing = checkPromiseRef.current;
      if (existing != null) return existing;
      const request = checkForUpdates(networkMode);
      checkPromiseRef.current = request;
      void request.finally(() => {
        if (checkPromiseRef.current === request) checkPromiseRef.current = null;
      });
      return request;
    };

    const runCheck = async (
      initialRequirement: CompatibilityRequirement | null = null,
    ) => {
      let requirement = initialRequirement;
      if (installStartedRef.current || installPromiseRef.current != null) return;
      const updateNetworkAllowed = isNetworkAllowed("updates", networkMode);
      if (requirement == null && (!autoCheck || !updateNetworkAllowed || pendingRef.current)) return;
      if (requirement != null) {
        setCompatibility(requirement);
        setUpdate(null);
        if (!updateNetworkAllowed) {
          setFailureReason("privacy-blocked");
          setPhase("error");
          return;
        }
        setFailureReason(null);
        setPhase("checking");
      }
      const result = await sharedCheck();
      if (cancelled) return;
      // The floor may have changed while the request was in flight. Never
      // handle or install its result using an obsolete optional classification.
      requirement = currentRequirement(requirement);
      if (requirement != null) setCompatibility(requirement);
      if (result.status === "available" || result.status === "no-update") {
        failedRetryAtRef.current = null;
        if (retryTimer != null) clearTimeout(retryTimer);
        const now = Date.now();
        markUpdateChecked(now);
        // The helper is best-effort. Avoid repeated focus checks when storage
        // cannot retain the successful timestamp during this mounted session.
        unpersistedSuccessAtRef.current = updateCheckAgeMs(now) === 0 ? null : now;
      }
      if (result.status === "privacy-blocked") {
        if (requirement != null) {
          setFailureReason("privacy-blocked");
          setPhase("error");
        }
        return;
      }
      if (result.status === "check-failed") {
        failedRetryAtRef.current = Date.now() + FAILED_CHECK_RETRY_MS;
        scheduleRetry();
        if (requirement != null) {
          setFailureReason("check-failed");
          setPhase("error");
        }
        return;
      }
      if (result.status === "unsupported") return;
      if (result.status === "no-update") {
        if (requirement != null) {
          setFailureReason("no-compatible-release");
          setPhase("error");
        }
        return;
      }
      const pending = result.update;
      // A release older than the server bundle cannot satisfy its native
      // command contract. Keep the blocking recovery UI instead of relaunching
      // into another known-incompatible package.
      if (
        requirement != null &&
        compareAppVersions(pending.version, requirement.compatibilityFloor) < 0
      ) {
        setFailureReason("no-compatible-release");
        setPhase("error");
        return;
      }
      // Don't re-surface a version the user already dismissed this session; a
      // newer version still gets through. Compatibility updates are never
      // dismissible, so they deliberately ignore this optional-update state.
      if (
        requirement == null &&
        pending.version === dismissedVersionRef.current
      ) {
        return;
      }
      pendingRef.current = true;
      setFailureReason(null);
      setUpdate(pending);
      if (autoInstallRef.current) {
        void beginInstall(pending, requirement, "automatic");
      } else {
        setPhase("idle");
      }
    };

    void getNativeAppVersion().then((nativeVersion) => {
      if (cancelled || installStartedRef.current) return;
      if (nativeVersion != null) lastNativeVersionRef.current = nativeVersion;
      const requirement = currentRequirement(null);
      automaticRequirement = requirement;
      compatibilityResolved = true;
      if (requirement == null) {
        setCompatibility(null);
        setFailureReason(null);
      }
      // An existing offer remains owned across setting changes. Reuse it instead
      // of fetching again, but revalidate the current floor before auto-install.
      if (pendingRef.current && update != null) {
        if (requirement != null && compareAppVersions(update.version, requirement.compatibilityFloor) < 0) {
          pendingRef.current = false;
          setUpdate(null);
          setCompatibility(requirement);
          setFailureReason("no-compatible-release");
          setPhase("error");
        } else if (autoInstallRef.current && isNetworkAllowed("updates", networkModeRef.current)) {
          void beginInstall(update, requirement, "automatic");
        }
        return;
      }
      if (failedRetryAtRef.current != null) {
        checkIfDue();
      } else {
        void runCheck(requirement);
      }
    });

    // Failed checks retry on their own deadline, independent of the
    // last successful weekly check. Focus/visibility cannot bypass the delay.
    const checkIfDue = () => {
      const retryAt = failedRetryAtRef.current;
      const recentUnpersistedSuccess = unpersistedSuccessAtRef.current != null &&
        Date.now() - unpersistedSuccessAtRef.current < WEEKLY_UPDATE_CHECK_MS;
      const due = retryAt != null
        ? Date.now() >= retryAt
        : !recentUnpersistedSuccess && updateCheckAgeMs() >= WEEKLY_UPDATE_CHECK_MS;
      if (
        autoCheck &&
        compatibilityResolved &&
        !document.hidden &&
        !pendingRef.current &&
        checkPromiseRef.current == null &&
        installPromiseRef.current == null &&
        isNetworkAllowed("updates", networkMode) &&
        due
      ) {
        void runCheck(automaticRequirement);
      }
    };
    const scheduleRetry = () => {
      if (retryTimer != null) clearTimeout(retryTimer);
      const retryAt = failedRetryAtRef.current;
      if (retryAt != null && retryAt > Date.now()) {
        retryTimer = setTimeout(checkIfDue, retryAt - Date.now());
      }
    };
    scheduleRetry();
    const handleVisibilityChange = () => {
      if (!document.hidden) checkIfDue();
    };
    const poll = setInterval(checkIfDue, UPDATE_POLL_MS);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", checkIfDue);

    return () => {
      cancelled = true;
      clearInterval(poll);
      if (retryTimer != null) clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", checkIfDue);
    };
  }, [autoCheck, autoInstall, networkMode, nativeCompatibilityFloor, retryNonce]);

  if (update == null && compatibility == null) return null;

  const checking = phase === "checking";
  const waiting = phase === "waiting";
  const installing = phase === "installing";
  const errored = phase === "error";
  // A determinate bar when we have a fraction; otherwise an indeterminate sweep.
  const pct =
    progress != null ? Math.round(Math.min(1, Math.max(0, progress)) * 100) : null;
  const failureMessage = (() => {
    if (compatibility == null) {
      return `Couldn't install v${update?.version}. Try again later.`;
    }
    switch (failureReason) {
      case "no-compatible-release":
        return `This app (v${compatibility.currentVersion}) is too old for your server, and v${compatibility.compatibilityFloor} or later is not out yet. Until then, open your server in a browser.`;
      case "privacy-blocked":
        return "This app is too old for your server, but Network Privacy mode blocks update checks. Allow them, then try again.";
      case "check-failed":
        return "The update could not be looked up. Check your internet connection, then try again.";
      case "install-failed":
        return `v${update?.version} could not be installed. Try again.`;
      default:
        return `This app (v${compatibility.currentVersion}) is too old for your server.`;
    }
  })();

  const banner = (
    <div
      className={`update-banner glass-raised glass-lit${compatibility != null ? " is-compatibility" : ""}`}
      role={compatibility != null ? "alertdialog" : "status"}
      aria-modal={compatibility != null ? true : undefined}
      aria-label={compatibility != null ? "Desktop update required" : undefined}
      aria-live="polite"
    >
      <div className="update-banner-icon">
        <Icon name={errored ? "info" : "sparkles"} size={18} className="t-accent" />
      </div>

      <div className="update-banner-body">
        {checking ? (
          <>
            <span className="update-banner-title">Looking for an update…</span>
            <span className="update-banner-sub t-secondary">
              This app (v{compatibility?.currentVersion}) is too old for your server.
            </span>
          </>
        ) : errored ? (
          <>
            <span className="update-banner-title">
              {compatibility != null ? "Desktop update required" : "Update failed"}
            </span>
            <span className="update-banner-sub t-secondary">
              {failureMessage}
            </span>
          </>
        ) : installing ? (
          <>
            <span className="update-banner-title">
              {pct != null ? `Installing… ${pct}%` : "Installing…"}
            </span>
            <div
              className={`update-banner-progress${pct == null ? " is-indeterminate" : ""}`}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct ?? undefined}
            >
              <div
                className="update-banner-progress-fill"
                style={pct != null ? { width: `${pct}%` } : undefined}
              />
            </div>
          </>
        ) : (
          <>
            <span className="update-banner-title">
              Update v{update?.version} available
            </span>
            <span className="update-banner-sub t-secondary">
              {waiting
                ? "It installs itself once nothing is playing, downloading or being hosted."
                : compatibility != null
                  ? `This app (v${compatibility.currentVersion}) is too old for your server. Install the update to carry on.`
                  : "A new version of YAWF Stream is ready to install."}
            </span>
          </>
        )}
      </div>

      <div className="update-banner-actions">
        {errored ? (
          <button
            type="button"
            className="btn btn-prominent update-banner-install"
            onClick={() => {
              if (failureReason === "install-failed" && update != null) {
                void beginInstall(update, compatibility, "manual");
              } else {
                // A deliberate user retry is not constrained by auto-retry backoff.
                failedRetryAtRef.current = null;
                setRetryNonce((value) => value + 1);
              }
            }}
          >
            Retry
          </button>
        ) : (
          !checking && !installing && (
            <button
              type="button"
              className="btn btn-prominent update-banner-install"
              onClick={() => {
                if (endWaitRef.current != null) endWaitRef.current("go");
                else if (update != null) void beginInstall(update, compatibility, "manual");
              }}
            >
              {waiting ? "Install now" : "Install"}
            </button>
          )
        )}

        {!checking && !installing && compatibility == null && (
          <button
            type="button"
            className="update-banner-dismiss"
            onClick={() => {
              // Remember this version so the weekly poll won't re-surface it, and
              // free the poll to look for a later one.
              dismissedVersionRef.current = update?.version ?? null;
              endWaitRef.current?.("stop");
              pendingRef.current = false;
              setUpdate(null);
            }}
            aria-label="Dismiss update notification"
            title="Dismiss"
          >
            <Icon name="xmark" size={15} />
          </button>
        )}
      </div>
    </div>
  );

  return compatibility != null ? (
    <div className="update-compatibility-backdrop">{banner}</div>
  ) : (
    banner
  );
}
