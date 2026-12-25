import { themeById } from "../theme/themes";

// The Android app draws under the status and navigation bars, whose icons it
// can show in white or black. Only the page knows how bright it is behind
// them, so it tells the app. Other platforms never see this bridge.

const BRIDGE_NAME = "__YAWF_SYSTEM_BARS__";
const CHECK_DELAY_MS = 80;

/** Full-screen covers that stay dark in every theme. */
export const DARK_COVERS = [
  ".player-backdrop",
  ".server-gate",
  ".first-run",
  ".profile-picker",
  ".tier-onboarding",
  ".welcome-scrim",
  ".tour",
  ".nav-rail-more-scrim",
  ".cmdk-scrim",
  ".fs-scrim.is-open",
  ".trailer-backdrop",
  ".cast-picker-scrim",
  ".confirm-backdrop",
  ".wli-backdrop",
  ".hl-backdrop",
  ".ksh-backdrop",
  ".trakt-connect-backdrop",
  ".settings-reset-backdrop",
  ".update-compatibility-backdrop",
] as const;

type PageBrightness = "light" | "dark";

interface SystemBarsBridge {
  postMessage(message: PageBrightness): void;
}

function systemBarsBridge(): SystemBarsBridge | null {
  const candidate = (globalThis as Record<string, unknown>)[BRIDGE_NAME] as
    Partial<SystemBarsBridge> | null | undefined;
  return typeof candidate?.postMessage === "function" ? candidate as SystemBarsBridge : null;
}

function pageBrightness(): PageBrightness {
  if (!themeById(document.documentElement.dataset.theme).light) return "dark";
  return document.querySelector(DARK_COVERS.join(",")) == null ? "light" : "dark";
}

/** Keep the Android system bar icons readable as the theme and full-screen
 * covers change. Returns a cleanup that puts the white icons back. */
export function installAndroidSystemBars(): () => void {
  const bridge = systemBarsBridge();
  if (bridge == null) return () => {};
  const root = document.documentElement;
  let sent: PageBrightness | null = null;
  let timer: number | null = null;

  const send = (next: PageBrightness) => {
    if (next === sent) return;
    sent = next;
    try {
      bridge.postMessage(next);
    } catch {
      // The WebView may already be going away.
    }
  };
  const check = () => {
    timer = null;
    send(pageBrightness());
  };
  // Covers can mount anywhere in the page, so watch all of it, but only while
  // a light theme makes them matter.
  const covers = new MutationObserver(() => {
    timer ??= window.setTimeout(check, CHECK_DELAY_MS);
  });
  const followTheme = () => {
    covers.disconnect();
    if (themeById(root.dataset.theme).light) {
      covers.observe(root, {
        attributes: true,
        attributeFilter: ["class"],
        childList: true,
        subtree: true,
      });
    }
    check();
  };
  const theme = new MutationObserver(followTheme);
  theme.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  // The next page may be an older one that never reports its brightness.
  const leave = () => send("dark");
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", check);
  followTheme();

  return () => {
    theme.disconnect();
    covers.disconnect();
    if (timer != null) window.clearTimeout(timer);
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", check);
    leave();
  };
}
