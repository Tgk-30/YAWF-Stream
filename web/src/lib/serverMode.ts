import {
  readStoredItem,
  SERVER_FOLLOW_STORAGE_KEY,
  SERVER_URL_STORAGE_KEY,
  writeStoredItem,
} from "./storageKeys";

const LOCAL_MODE_FOLLOW_VALUE = "local";
const LOCAL_ENTRY_HASH = "#yawf-local-mode";
let localEntryForCurrentDocument = false;

function bundledAndroidDocument(): URL | null {
  if (typeof window === "undefined") return null;
  const runtime = window as unknown as Record<string, unknown>;
  if (runtime.__YAWF_TAURI_ANDROID__ !== true || runtime.__TAURI_INTERNALS__ == null) return null;
  try {
    const page = new URL(window.location.href);
    return page.protocol === "http:" && page.hostname === "tauri.localhost" &&
      page.port === "" && page.username === "" && page.password === "" ? page : null;
  } catch {
    return null;
  }
}

/** True on the Android app's own pages, false once it has opened a server. */
export function isBundledAndroidApp(): boolean {
  return bundledAndroidDocument() != null;
}

/** Whether these are the pages that came with the app, on a phone or a computer. */
export function isBundledApp(): boolean {
  return bundledAppDocument() != null;
}

/** The app's own pages, on Android or a computer. */
function bundledAppDocument(): URL | null {
  const android = bundledAndroidDocument();
  if (android != null || !isDesktopApp()) return android;
  const page = new URL(window.location.href);
  return ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
    .includes(`${page.protocol}//${page.host}`) ? page : null;
}

function isDesktopApp(): boolean {
  if (typeof window === "undefined") return false;
  const runtime = window as unknown as Record<string, unknown>;
  return runtime.__TAURI_INTERNALS__ != null && runtime.__YAWF_TAURI_ANDROID__ !== true &&
    runtime.__YAWF_TAURI_MOBILE__ !== true && !/Android|iPhone|iPad/.test(navigator.userAgent);
}

/** The Android phone app, which adds this getter to every page it shows. The TV
 * app doesn't, and has no pages of its own to go back to. */
function isAndroidPhoneApp(): boolean {
  if (typeof window === "undefined") return false;
  const { __YAWF_NATIVE_SAFE_AREA__: insets } = window as { __YAWF_NATIVE_SAFE_AREA__?: { getInsets?: unknown } };
  return typeof insets?.getInsets === "function";
}

/** Where the app's own pages are, while it shows a server's pages. Null in a
 * browser, on the TV and on the app's own pages. */
export function appLocalModeURL(): string | null {
  if (bundledAppDocument() != null) return null;
  if (isAndroidPhoneApp()) return `http://tauri.localhost/${LOCAL_ENTRY_HASH}`;
  if (!isDesktopApp()) return null;
  const origin = /Windows/.test(navigator.userAgent) ? "http://tauri.localhost" : "tauri://localhost";
  return `${origin}/${LOCAL_ENTRY_HASH}`;
}

function savedLocalModeOverride(): boolean {
  if (bundledAppDocument() == null) return false;
  if (localEntryForCurrentDocument) return true;
  try {
    return readStoredItem(SERVER_FOLLOW_STORAGE_KEY) === LOCAL_MODE_FOLLOW_VALUE;
  } catch {
    return false;
  }
}

/** Consume only the app's fixed Local Mode destination, before boot follows a
 * saved server. The URL bookmark and all profile/credential data stay
 * untouched; the existing follow preference records the explicit Local choice. */
export function consumeLocalModeEntry(): boolean {
  const page = bundledAppDocument();
  if (page == null || page.pathname !== "/" || page.search !== "" || page.hash !== LOCAL_ENTRY_HASH) return false;
  localEntryForCurrentDocument = true;
  try {
    writeStoredItem(SERVER_FOLLOW_STORAGE_KEY, LOCAL_MODE_FOLLOW_VALUE);
  } catch {
    // Keep this document local even when persistence is unavailable.
  }
  try {
    window.history.replaceState(window.history.state, "", page.pathname);
  } catch {
    // Re-consuming the same fixed marker is safe if history cannot be updated.
  }
  return true;
}

declare global {
  var __YAWF_SERVER_URL__: string | null | undefined;
  var __YAWF_SERVER_MODE_ENV__: Record<string, string> | undefined;
}

function envValue(key: string): string {
  const env =
    (globalThis as { __YAWF_SERVER_MODE_ENV__?: Record<string, string> }).__YAWF_SERVER_MODE_ENV__ ??
    (import.meta as ImportMeta & { env?: Record<string, string> }).env;
  return env?.[key]?.trim() ?? "";
}

// Build-time server pin. VITE_YAWF_SERVER_URL is the documented name; the
// older VITE_DEBRIDSTREAMER_SERVER_URL is still read so existing builds keep
// working.
const SERVER_URL_ENV_KEYS = ["VITE_YAWF_SERVER_URL", "VITE_DEBRIDSTREAMER_SERVER_URL"] as const;

function explicitServerURL(): string {
  for (const key of SERVER_URL_ENV_KEYS) {
    const value = envValue(key);
    if (value.length > 0) return value;
  }
  return "";
}

function normalizeBaseURL(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === "/") return "";
  return trimmed.replace(/\/+$/, "");
}

export function configuredServerURL(): string | null {
  const explicit = explicitServerURL();
  if (explicit.length > 0) return normalizeBaseURL(explicit);

  const injected = globalThis.__YAWF_SERVER_URL__?.trim();
  if (injected != null && injected.length > 0) return normalizeBaseURL(injected);

  if (savedLocalModeOverride()) return null;

  try {
    const stored = readStoredItem(SERVER_URL_STORAGE_KEY);
    if (stored != null && stored.trim().length > 0) {
      return normalizeBaseURL(stored);
    }
  } catch {
    // Ignore private-mode/localStorage failures and stay in Local Mode.
  }

  return null;
}

export function configuredServerURLSource(): "env" | "same-origin" | "saved" | null {
  const explicit = explicitServerURL();
  if (explicit.length > 0) return "env";

  const injected = globalThis.__YAWF_SERVER_URL__?.trim();
  if (injected != null && injected.length > 0) return "same-origin";

  if (savedLocalModeOverride()) return null;

  try {
    const stored = readStoredItem(SERVER_URL_STORAGE_KEY);
    if (stored != null && stored.trim().length > 0) return "saved";
  } catch {
    // Ignore private-mode/localStorage failures and report Local Mode.
  }

  return null;
}

export function isServerMode(): boolean {
  return configuredServerURL() != null;
}

export function saveServerURL(url: string | null, options?: { follow?: boolean }): void {
  try {
    if (url == null || url.trim().length === 0) {
      writeStoredItem(SERVER_URL_STORAGE_KEY, null);
      writeStoredItem(SERVER_FOLLOW_STORAGE_KEY, null);
    } else {
      const leavingLocalMode = savedLocalModeOverride();
      writeStoredItem(SERVER_URL_STORAGE_KEY, normalizeBaseURL(url));
      if (options?.follow === true) {
        writeStoredItem(SERVER_FOLLOW_STORAGE_KEY, "1");
      } else if (options?.follow === false || leavingLocalMode) {
        writeStoredItem(SERVER_FOLLOW_STORAGE_KEY, null);
      }
    }
    localEntryForCurrentDocument = false;
  } catch {
    // Non-fatal; callers can still use the current in-memory session.
  }
}

/** The URL a first-run "Connect to a server" handed the window to, when the
 * user chose that flow. Boot follows it once so the app reopens ON the server
 * instead of asking for the address again. Distinct from the Settings API-mode
 * connection, which must stay on the current origin. */
export function followServerURL(): string | null {
  if (savedLocalModeOverride()) return null;
  try {
    if (readStoredItem(SERVER_FOLLOW_STORAGE_KEY) !== "1") {
      return null;
    }
    const stored = readStoredItem(SERVER_URL_STORAGE_KEY);
    if (stored != null && stored.trim().length > 0) {
      return normalizeBaseURL(stored);
    }
  } catch {
    // Ignore private-mode/localStorage failures and boot normally.
  }
  return null;
}
