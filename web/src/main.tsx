import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { FirstRunHost } from "./App";
import { startAppWorker } from "./lib/appWorker";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ServerModeGate } from "./components/ServerModeGate";
import { AppStoreProvider } from "./store/AppStore";
import { installSuspendOnHidden } from "./lib/suspendOnHidden";
import { installAttentionGate } from "./lib/attention";
import { initInstallPromptCapture } from "./lib/installPrompt";
import { installExternalLinkHandler } from "./lib/externalLinks";
import { installMobileSafeAreaInsets } from "./lib/mobileSafeArea";
import { fitPhoneMenuToSystemText } from "./lib/systemTextSize";
import { installSoftKeyboardWatch } from "./lib/softKeyboard";
import { consumeLocalModeEntry, followServerURL } from "./lib/serverMode";
import { deviceKind } from "./lib/platform";
import { isPhoneRemoteRoute, isTVMode } from "./lib/tvMode";
import { Spinner } from "./components/Spinner";
import { installStaleAssetFailureCapture } from "./lib/staleAssetRecovery";

// Only a phone that is used as the TV's remote opens this page.
const PhoneRemote = lazy(() =>
  import("./components/PhoneRemote").then((module) => ({ default: module.PhoneRemote })),
);

// Vite reports missing hashed CSS or code before the lazy import rejects.
// Tag that exact failure for the nearest ErrorBoundary without suppressing it.
installStaleAssetFailureCapture();

// A first-run "Connect to a server" hands the whole window to the server
// origin. Follow that choice across launches: when the app boots back on its
// own origin (tauri://localhost, dev server, the local install), go straight to
// the remembered server instead of asking for the address every launch.
consumeLocalModeEntry();
try {
  const follow = followServerURL();
  if (follow != null && new URL(follow).origin !== window.location.origin) {
    window.location.replace(follow);
  }
} catch {
  // A malformed stored URL must never block the normal boot.
}

if (isTVMode()) {
  document.documentElement.dataset.tvMode = "true";
  // TV-only styles and D-pad navigation load here, outside the startup
  // download every other platform shares.
  void import("./components/TVMode.css");
  void import("./lib/tvSpatialNavigation").then(({ installTVSpatialNavigation }) => installTVSpatialNavigation());
}

const failureLog: string[] = [];
const MAX_FAILURE_LOG = 50;

function reportBackgroundFailure(kind: "error" | "unhandledrejection", value: unknown): void {
  const message = value instanceof Error ? value.message : String(value);
  failureLog.push(`${new Date().toISOString()} ${kind}: ${message}`);
  if (failureLog.length > MAX_FAILURE_LOG) failureLog.splice(0, failureLog.length - MAX_FAILURE_LOG);
  // Keep the last-resort failure visible in production diagnostics without
  // interrupting the current task. React ErrorBoundary cannot observe async
  // promise rejections.
  console.error(`[YAWF Stream ${kind}]`, value);
}

window.addEventListener("unhandledrejection", (event) => {
  reportBackgroundFailure("unhandledrejection", event.reason);
});
window.addEventListener("error", (event) => {
  reportBackgroundFailure("error", event.error ?? event.message);
});

// Park all CSS animations whenever the window is hidden/minimized/covered.
installSuspendOnHidden();

// Park unattended CSS and JavaScript work when this visible window is not attended.
installAttentionGate();

// Android WebView does not map native WindowInsets to CSS safe-area env values.
// Start mirroring before React mounts; the first native result arrives
// asynchronously, then refreshes are serialized across rotations and resizes.
installMobileSafeAreaInsets();
installSoftKeyboardWatch();
fitPhoneMenuToSystemText();

// Newer Android app versions let the page keep the status bar readable on a
// light theme. Nothing loads where the app does not offer it.
if ("__YAWF_SYSTEM_BARS__" in window) {
  void import("./lib/androidSystemBars").then(({ installAndroidSystemBars }) => installAndroidSystemBars());
}

// iPhone and iPad only let a film start by itself on an element that a tap
// unlocked. Keep a few ready, because a source can take longer than Safari waits.
if (deviceKind() === "ios") {
  void import("./lib/tapPreparedVideo").then(({ prepareVideosOnTap }) => prepareVideosOnTap());
  void import("./lib/safariEdges").then(({ installSafariEdges }) => installSafariEdges());
}

// Capture beforeinstallprompt before React mounts - Chromium can fire it
// before the first component effect runs.
initInstallPromptCapture();

// Route external http(s) links through the OS browser under Tauri (a plain
// <a target="_blank"> is otherwise swallowed by the desktop webview).
installExternalLinkHandler();

// Apply the persisted collapsed-nav state BEFORE first paint so a collapsed rail
// doesn't render expanded and snap shut once React mounts. NavRail keeps it in
// sync afterward via its own layout effect.
try {
  if (localStorage.getItem("ds_nav_collapsed") === "true") {
    document.documentElement.dataset.navCollapsed = "true";
  }
} catch {
  /* no localStorage (SSR/private mode) - NavRail's effect still applies it */
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Top-level safety net: any uncaught render crash (store, providers, or a
        screen) shows a reload card instead of a blank white screen. */}
    <ErrorBoundary label="root">
      <ServerModeGate>
        <AppStoreProvider>
          {isPhoneRemoteRoute() ? (
            <Suspense fallback={<Spinner variant="overlay" />}>
              <PhoneRemote />
            </Suspense>
          ) : (
            <FirstRunHost />
          )}
        </AppStoreProvider>
      </ServerModeGate>
    </ErrorBoundary>
  </StrictMode>,
);

if ("serviceWorker" in navigator && !import.meta.env.DEV) {
  window.addEventListener("load", () => {
    startAppWorker(navigator.serviceWorker).catch(() => {
      // Installability should never block the app itself.
    });
  });
}
