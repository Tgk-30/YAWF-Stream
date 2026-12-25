import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  configuredServerURL,
  configuredServerURLSource,
  appLocalModeURL,
  saveServerURL,
} from "../lib/serverMode";
import {
  clearServerSession,
  onUnauthorized,
  setCsrfToken,
} from "../lib/serverSession";
import {
  ServerSessionProvider,
  type ServerProfileSummary,
  type ServerSession,
  type ServerTranscodeCapabilities,
} from "../lib/ServerSessionContext";
import {
  needsCloudflareAccessLogin,
  openServerAccessLogin,
} from "../lib/serverAccess";
import { AmbientVideo } from "./AmbientVideo";
import { recordDiagnostic } from "../lib/diagnostics";
import { isTVMode } from "../lib/tvMode";
import "./ServerModeGate.css";

const STRUCTURED_ERROR_LIMIT = 8_192;
const STRUCTURED_ISSUE_LIMIT = 8;
const GENERIC_AUTH_ERROR = "The request could not be completed. Review the form and try again.";

function knownAuthIssue(
  issue: unknown,
  accountCreation: boolean,
): string | null {
  if (issue == null || typeof issue !== "object" || Array.isArray(issue)) return null;
  const { code, path } = issue as { code?: unknown; path?: unknown };
  if (typeof code !== "string" || !Array.isArray(path) || path.length !== 1) return null;
  const field = path[0];
  if (typeof field !== "string") return null;

  if (
    field === "username"
    && ["too_small", "too_big", "invalid_format", "invalid_string"].includes(code)
  ) {
    return "Username must be 3-64 characters using only letters, numbers, dots, hyphens, or underscores.";
  }
  if (field === "username" && code === "invalid_type") return "Enter a username.";
  // The Mac app doesn't stop an empty form the way a browser does.
  if (field === "password" && code === "too_small" && !accountCreation) return "Enter your password.";
  if (field === "password" && ["too_small", "too_big", "invalid_type"].includes(code)) {
    return accountCreation
      ? "Password must be 8-512 characters."
      : "Enter a password no longer than 512 characters.";
  }
  if (field === "displayName" && ["too_small", "too_big", "invalid_type"].includes(code)) {
    return "Display name must be 1-100 characters.";
  }
  if (field === "totpCode" && ["invalid_format", "invalid_string"].includes(code)) {
    return "Authenticator codes must contain exactly 6 digits.";
  }
  if (field === "setupToken" && ["too_small", "too_big", "invalid_type"].includes(code)) {
    return "Enter the setup token provided by the server administrator.";
  }
  if (field === "token" && ["too_small", "too_big", "invalid_type"].includes(code)) {
    return "This invite link is invalid or incomplete. Request a new invite link.";
  }
  return null;
}

function formatAuthError(error: unknown, accountCreation: boolean): string {
  const raw = error instanceof Error ? error.message : "Request failed.";
  if (raw.length > STRUCTURED_ERROR_LIMIT) return GENERIC_AUTH_ERROR;
  const firstCharacter = raw.trimStart()[0];
  const looksStructured = firstCharacter === "[" || firstCharacter === "{";
  if (!looksStructured) return raw;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return GENERIC_AUTH_ERROR;
  }
  if (
    !Array.isArray(parsed)
    || parsed.length === 0
    || parsed.length > STRUCTURED_ISSUE_LIMIT
  ) {
    return GENERIC_AUTH_ERROR;
  }

  const guidance: string[] = [];
  for (const issue of parsed) {
    const known = knownAuthIssue(issue, accountCreation);
    if (known == null) return GENERIC_AUTH_ERROR;
    if (!guidance.includes(known)) guidance.push(known);
  }
  return guidance.join(" ");
}

declare global {
  var __YAWF_SETUP_TOKEN__: string | null | undefined;
}

interface ProfileState {
  profiles: ServerProfileSummary[];
  activeProfileId: string;
}

interface BootstrapResponse {
  setupRequired: boolean;
  setupTokenRequired?: boolean;
  session: ServerSession | null;
  profiles?: ProfileState | null;
  csrfToken?: string | null;
  transcodeAvailable?: boolean;
  transcodeRetryPending?: boolean;
  transcodeCapabilities?: ServerTranscodeCapabilities;
  directTorrentAvailable?: boolean;
  omdbProxy?: boolean;
  buildProfile?: "family" | "friends" | "public";
}

interface AuthResponse {
  csrfToken?: string | null;
}

type GateState =
  | { kind: "local" }
  | { kind: "loading"; baseURL: string }
  | { kind: "ready"; baseURL: string }
  | { kind: "setup"; baseURL: string; setupTokenRequired: boolean; setupToken: string | null }
  | { kind: "invite"; baseURL: string; token: string }
  /** `ended`: this device was signed in until a moment ago. */
  | { kind: "login"; baseURL: string; ended?: boolean }
  | { kind: "cloudflare-access"; baseURL: string }
  | { kind: "error"; baseURL: string; message: string };

function setupTokenFromURL(): string | null {
  try {
    const token = new URL(window.location.href).searchParams.get("setup")?.trim();
    return token != null && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

function setupTokenFromGlobal(): string | null {
  const token = globalThis.__YAWF_SETUP_TOKEN__?.trim();
  return token != null && token.length > 0 ? token : null;
}

function clearSetupTokenFromURL(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("setup")) return;
    url.searchParams.delete("setup");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Non-fatal; the setup token is one-time useful only before owner creation.
  }
}

function inviteTokenFromURL(): string | null {
  try {
    const token = new URL(window.location.href).searchParams.get("invite")?.trim();
    return token != null && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

function clearInviteFromURL(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("invite");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Non-fatal; leaving the token in the URL does not block the session.
  }
}

const TRANSCODE_QUALITIES = new Set(["auto", "1080p", "720p", "480p", "360p"]);

function normalizedTranscodeCapabilities(
  input: ServerTranscodeCapabilities | undefined,
): ServerTranscodeCapabilities {
  const raw = input ?? {} as ServerTranscodeCapabilities;
  const qualities = Array.isArray(raw.qualities)
    ? [...new Set(raw.qualities.filter((quality): quality is ServerTranscodeCapabilities["qualities"][number] =>
        typeof quality === "string" && TRANSCODE_QUALITIES.has(quality),
      ))]
    : [];
  return {
    adaptive: raw.adaptive === true,
    qualities,
    seekOffset: raw.seekOffset === true,
    subtitleSidecar: raw.subtitleSidecar === true,
    hardwareEncoder: typeof raw.hardwareEncoder === "string" ? raw.hardwareEncoder : "libx264",
    availableVideoEncoders: Array.isArray(raw.availableVideoEncoders)
      ? raw.availableVideoEncoders.filter((encoder): encoder is string => typeof encoder === "string")
      : [],
    toneMapping: raw.toneMapping === true,
  };
}

function jsonFetch<T>(
  baseURL: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return fetch(`${baseURL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    ...(signal ? { signal, cache: "no-store" } : {}),
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (response) => {
    const text = await response.text();
    let parsed: { error?: string } = {};
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as { error?: string };
      } catch {
        // Non-JSON body (e.g. a reverse-proxy HTML error page) - fall back to a
        // status-based message instead of throwing a misleading parse error.
        parsed = {};
      }
    }
    if (!response.ok) {
      throw new Error(parsed.error ?? `Server request failed (${response.status}).`);
    }
    return parsed as T;
  });
}

export function ServerModeGate({ children }: { children: ReactNode }) {
  const baseURL = useMemo(() => configuredServerURL(), []);
  const inviteToken = useMemo(() => inviteTokenFromURL(), []);
  const setupToken = useMemo(
    () => setupTokenFromURL() ?? setupTokenFromGlobal(),
    [],
  );
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<ServerSession | null>(null);
  const [profiles, setProfiles] = useState<ServerProfileSummary[]>([]);
  const [transcodeAvailable, setTranscodeAvailable] = useState(false);
  const [transcodeRetryPending, setTranscodeRetryPending] = useState(false);
  const [directTorrentAvailable, setDirectTorrentAvailable] = useState(false);
  const [transcodeCapabilities, setTranscodeCapabilities] =
    useState<ServerTranscodeCapabilities>({
      adaptive: false,
      qualities: [],
      seekOffset: false,
      subtitleSidecar: false,
      hardwareEncoder: "libx264",
      availableVideoEncoders: [],
      toneMapping: false,
    });
  const [omdbProxy, setOmdbProxy] = useState(false);
  const [buildProfile, setBuildProfile] = useState<"family" | "friends" | "public">("public");
  const [state, setState] = useState<GateState>(() =>
    baseURL == null ? { kind: "local" } : { kind: "loading", baseURL },
  );

  // Auth forms reach "ready" without a session object in hand; fetch it once so
  // consumers (simpleMode/role + the "who's watching" picker) have the value
  // without waiting for a reload.
  async function captureSession(url: string): Promise<boolean> {
    try {
      const res = await jsonFetch<{
        session: ServerSession | null;
        profiles?: ProfileState | null;
      }>(url, "/api/auth/session");
      setSession(res.session);
      setProfiles(res.profiles?.profiles ?? []);
      // Report whether we actually have a session in hand. A null session (or a
      // failed fetch below) must NOT flip the gate to "ready", or the app would
      // mount authenticated-but-session-less (no setup wizard, no profile
      // switcher) until a manual reload.
      return res.session != null;
    } catch {
      setSession(null);
      setProfiles([]);
      return false;
    }
  }

  // If a request 401s (session expired/revoked while the app is open), return to
  // the login screen instead of leaving a half-broken authenticated shell.
  useEffect(() => {
    if (baseURL == null) return;
    return onUnauthorized(() => {
      clearServerSession();
      // Someone watching gets told why they are suddenly at the sign-in form.
      setState((current) => ({
        kind: "login",
        baseURL,
        ended:
          current.kind === "ready" || (current.kind === "login" && current.ended === true),
      }));
    });
  }, [baseURL]);

  useEffect(() => {
    if (baseURL == null) return;
    let cancelled = false;
    setState({ kind: "loading", baseURL });
    void jsonFetch<BootstrapResponse>(baseURL, "/api/bootstrap")
      .then((bootstrap) => {
        if (cancelled) return;
        // Capture the CSRF token so mutating requests work cross-origin (where
        // document.cookie can't see ds_csrf).
        setCsrfToken(bootstrap.csrfToken);
        setTranscodeAvailable(bootstrap.transcodeAvailable ?? false);
        setTranscodeRetryPending(bootstrap.transcodeRetryPending === true && bootstrap.transcodeAvailable !== true);
        setDirectTorrentAvailable(bootstrap.directTorrentAvailable ?? false);
        setTranscodeCapabilities(normalizedTranscodeCapabilities(bootstrap.transcodeCapabilities));
        setOmdbProxy(bootstrap.omdbProxy ?? false);
        setBuildProfile(bootstrap.buildProfile ?? "public");
        if (bootstrap.setupRequired) {
          setState({
            kind: "setup",
            baseURL,
            setupTokenRequired: bootstrap.setupTokenRequired ?? false,
            setupToken,
          });
        }
        else if (bootstrap.session != null) {
          setSession(bootstrap.session);
          setProfiles(bootstrap.profiles?.profiles ?? []);
          setState({ kind: "ready", baseURL });
        }
        else if (inviteToken != null) {
          setState({ kind: "invite", baseURL, token: inviteToken });
        }
        else setState({ kind: "login", baseURL });
      })
      .catch(async (error) => {
        if (cancelled) return;
        if (await needsCloudflareAccessLogin(baseURL)) {
          if (!cancelled) setState({ kind: "cloudflare-access", baseURL });
          return;
        }
        recordDiagnostic("network", "server.bootstrap_failed", "error", String(error));
        // The browser's own words for a server that is away are "Failed to fetch".
        const message =
          error instanceof Error && !(error instanceof TypeError)
            ? error.message
            : "The server could not be reached.";
        setState({ kind: "error", baseURL, message });
      });
    return () => {
      cancelled = true;
    };
  }, [baseURL, inviteToken, setupToken, attempt]);

  const serverSessionReady = state.kind === "ready";
  useEffect(() => {
    if (!serverSessionReady || !transcodeRetryPending || baseURL == null) return;
    let stopped = false;
    let next: number | undefined;
    let deadline: number | undefined;
    let request: AbortController | undefined;
    let attempts = 0;
    const schedule = () => {
      if (!stopped && attempts < 14) next = window.setTimeout(() => { void refresh(); }, 3_000);
    };
    const refresh = async () => {
      attempts++;
      const controller = new AbortController();
      request = controller;
      deadline = window.setTimeout(() => controller.abort(), 4_000);
      try {
        const bootstrap = await jsonFetch<BootstrapResponse>(baseURL, "/api/bootstrap", undefined, controller.signal);
        if (stopped) return;
        if (!controller.signal.aborted) {
          if (bootstrap.transcodeAvailable === true) {
            // Capability-only refresh. Never replace this mounted app's
            // auth/CSRF/profile state with the result of a background request.
            setTranscodeAvailable(true);
            setTranscodeCapabilities(normalizedTranscodeCapabilities(bootstrap.transcodeCapabilities));
          }
          if (typeof bootstrap.transcodeAvailable === "boolean" &&
              (bootstrap.transcodeAvailable || bootstrap.transcodeRetryPending !== true)) {
            setTranscodeRetryPending(false);
            return;
          }
        }
      } catch {
        // A transient failure here is not a sign-in failure. Leave the UI up.
      } finally {
        window.clearTimeout(deadline);
        request = undefined;
      }
      schedule();
    };
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(next);
      window.clearTimeout(deadline);
      request?.abort();
    };
  }, [baseURL, serverSessionReady, transcodeRetryPending]);

  if (state.kind === "local" || state.kind === "ready") {
    return (
      <ServerSessionProvider
        initial={session}
        initialProfiles={profiles}
        initialTranscodeAvailable={transcodeAvailable}
        initialTranscodeCapabilities={transcodeCapabilities}
        initialDirectTorrentAvailable={directTorrentAvailable}
        initialOmdbProxy={omdbProxy}
        initialBuildProfile={buildProfile}
      >
        {children}
      </ServerSessionProvider>
    );
  }
  const leaveServer = wayBackToLocalMode();
  if (state.kind === "loading") {
    return (
      <GateShell title="Connecting" copy="Checking the YAWF Stream server." baseURL={state.baseURL} themed />
    );
  }
  if (state.kind === "error") {
    const offline = navigator.onLine === false;
    return (
      <GateShell
        title={offline ? "Device offline" : "Server unavailable"}
        copy={
          offline
            ? "This device is offline. Reconnect to the internet or your home network, then retry."
            : state.message
        }
        guidance={
          offline
            ? undefined
            : "The host may be asleep, powered off, or unavailable on this network. Keep it awake for remote streaming and check Settings > Server > Remote access when it is back online."
        }
        baseURL={state.baseURL}
        actionLabel={leaveServer != null ? "Use Local Mode" : undefined}
        onAction={leaveServer != null ? async () => leaveServer() : undefined}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    );
  }
  if (state.kind === "cloudflare-access") {
    return (
      <GateShell
        title="Cloudflare Access sign-in required"
        copy="The server is online, but Cloudflare Access needs a separate desktop session. Sign in in the window that opens, close it when the server loads, then retry."
        baseURL={state.baseURL}
        actionLabel="Sign in to Cloudflare Access"
        onAction={() => openServerAccessLogin(state.baseURL)}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    );
  }
  if (state.kind === "setup") {
    return (
      <AuthForm
        title="Create owner account"
        copy="This server has not been set up yet."
        baseURL={state.baseURL}
        submitLabel="Create owner"
        includeDisplayName
        includeSetupToken={state.setupTokenRequired}
        setupToken={state.setupToken}
        onSubmit={(payload) =>
          jsonFetch<AuthResponse>(state.baseURL, "/api/auth/setup-owner", payload).then(async (res) => {
            setCsrfToken(res.csrfToken);
            const ok = await captureSession(state.baseURL);
            clearSetupTokenFromURL();
            // Only mount the app once we actually hold the session. If the
            // session fetch failed/raced, re-run bootstrap (the auth cookie is
            // now set) instead of mounting authenticated-but-session-less.
            if (ok) setState({ kind: "ready", baseURL: state.baseURL });
            else setAttempt((n) => n + 1);
          })
        }
      />
    );
  }
  if (state.kind === "invite") {
    return (
      <AuthForm
        title="Join YAWF Stream"
        copy="Create your profile from this invite link."
        baseURL={state.baseURL}
        submitLabel="Create profile"
        includeDisplayName
        onSubmit={(payload) =>
          jsonFetch<AuthResponse>(state.baseURL, "/api/auth/invite", {
            ...payload,
            token: state.token,
          }).then(async (res) => {
            setCsrfToken(res.csrfToken);
            const ok = await captureSession(state.baseURL);
            clearInviteFromURL();
            if (ok) setState({ kind: "ready", baseURL: state.baseURL });
            else setAttempt((n) => n + 1);
          })
        }
      />
    );
  }
  return (
    <AuthForm
      title="Sign in"
      copy={
        state.kind === "login" && state.ended === true
          ? "You were signed out on this device. Sign in again to carry on."
          : "Use your YAWF Stream server profile."
      }
      baseURL={state.baseURL}
      submitLabel="Sign in"
      includeTotp
      onUseLocalMode={leaveServer}
      onSubmit={(payload) =>
        jsonFetch<AuthResponse>(state.baseURL, "/api/auth/login", payload).then(async (res) => {
          setCsrfToken(res.csrfToken);
          const ok = await captureSession(state.baseURL);
          if (ok) setState({ kind: "ready", baseURL: state.baseURL });
          else setAttempt((n) => n + 1);
        })
      }
    />
  );
}

/** How this device can leave the server for Local Mode, when it can. */
function wayBackToLocalMode(): (() => void) | undefined {
  const appPages = appLocalModeURL();
  if (appPages != null) return () => window.location.assign(appPages);
  if (configuredServerURLSource() !== "saved") return undefined;
  return () => {
    saveServerURL(null);
    window.location.reload();
  };
}

function GateShell({
  title,
  copy,
  guidance,
  baseURL,
  actionLabel,
  onAction,
  onRetry,
  themed = false,
}: {
  title: string;
  copy: string;
  guidance?: string;
  baseURL: string;
  actionLabel?: string;
  onAction?: () => Promise<void>;
  onRetry?: () => void;
  /** Follow the saved theme instead of the dark sign-in look (see the CSS). */
  themed?: boolean;
}) {
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  function runAction(): void {
    if (onAction == null) return;
    setActionBusy(true);
    setActionError(null);
    void onAction()
      .catch((error) => {
        setActionError(
          error instanceof Error ? error.message : "Could not open the sign-in window.",
        );
      })
      .finally(() => setActionBusy(false));
  }

  return (
    <div className={themed ? "server-gate is-themed" : "server-gate"}>
      {!themed && <AmbientVideo name="aurora" opacity={0.32} />}
      <div className="server-gate-card">
        <h1 className="server-gate-title">{title}</h1>
        <p className="server-gate-copy">{copy}</p>
        {guidance != null && (
          <p className="server-gate-copy">{guidance}</p>
        )}
        {actionError != null && <p className="server-gate-error">{actionError}</p>}
        {(onAction != null || onRetry != null) && (
          <div className="server-gate-actions">
            {onAction != null && actionLabel != null && (
              <button
                className="server-gate-button"
                type="button"
                disabled={actionBusy}
                onClick={runAction}
              >
                {actionBusy ? "Opening sign-in" : actionLabel}
              </button>
            )}
            {onRetry != null && (
              <button
                className="server-gate-button server-gate-button-secondary"
                type="button"
                onClick={onRetry}
              >
                Retry
              </button>
            )}
          </div>
        )}
        <div className="server-gate-meta">{baseURL || window.location.origin}</div>
      </div>
    </div>
  );
}

function AuthForm({
  title,
  copy,
  baseURL,
  submitLabel,
  includeDisplayName = false,
  includeSetupToken = false,
  includeTotp = false,
  setupToken: initialSetupToken = null,
  onUseLocalMode,
  onSubmit,
}: {
  title: string;
  copy: string;
  baseURL: string;
  submitLabel: string;
  includeDisplayName?: boolean;
  includeSetupToken?: boolean;
  includeTotp?: boolean;
  setupToken?: string | null;
  onUseLocalMode?: () => void;
  onSubmit: (payload: {
    username: string;
    password: string;
    displayName?: string;
    setupToken?: string;
    totpCode?: string;
  }) => Promise<unknown>;
}) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [setupToken, setSetupToken] = useState(initialSetupToken ?? "");
  const [totpCode, setTotpCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    void onSubmit({
      username: username.trim(),
      password,
      displayName: includeDisplayName ? displayName.trim() || username.trim() : undefined,
      ...(includeSetupToken || setupToken.trim().length > 0
        ? { setupToken: setupToken.trim() }
        : {}),
      ...(includeTotp && totpCode.trim().length > 0
        ? { totpCode: totpCode.trim() }
        : {}),
    })
      .catch((err) => {
        setError(formatAuthError(err, includeDisplayName));
      })
      .finally(() => setBusy(false));
  }

  return (
    <div className="server-gate">
      <AmbientVideo name={includeSetupToken ? "secure" : "aurora"} opacity={0.3} />
      <div className="server-gate-card">
        <h1 className="server-gate-title">{title}</h1>
        <p className="server-gate-copy">{copy}</p>
        <form className="server-gate-form" onSubmit={submit}>
          <label className="server-gate-field">
            Username
            <input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              // After signing out, a remote would otherwise have nothing to start from.
              autoFocus={isTVMode()}
              required
              minLength={3}
            />
          </label>
          {includeDisplayName && (
            <label className="server-gate-field">
              Display name
              <input
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                autoComplete="name"
              />
            </label>
          )}
          <label className="server-gate-field">
            Password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={includeDisplayName ? "new-password" : "current-password"}
              // Few accounts have a code; without this the key only moves there.
              enterKeyHint={includeDisplayName ? undefined : "go"}
              required
              minLength={includeDisplayName ? 8 : 1}
            />
          </label>
          {includeSetupToken && initialSetupToken == null && (
            <label className="server-gate-field">
              Setup token
              <input
                type="password"
                value={setupToken}
                onChange={(event) => setSetupToken(event.target.value)}
                autoComplete="one-time-code"
                required
              />
            </label>
          )}
          {includeTotp && (
            <label className="server-gate-field">
              Authenticator code (if enabled)
              <input
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={totpCode}
                onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, ""))}
                autoComplete="one-time-code"
                placeholder="6-digit code"
              />
            </label>
          )}
          {error != null && <p className="server-gate-error" role="alert">{error}</p>}
          <button className="server-gate-button" type="submit" disabled={busy}>
            {busy ? "Please wait" : submitLabel}
          </button>
          {onUseLocalMode != null && (
            <button
              className="server-gate-button server-gate-button-secondary"
              type="button"
              onClick={onUseLocalMode}
            >
              Use Local Mode
            </button>
          )}
        </form>
        <div className="server-gate-meta">{baseURL || window.location.origin}</div>
      </div>
    </div>
  );
}
