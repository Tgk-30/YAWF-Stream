// @vitest-environment jsdom
//
// Component coverage for the Local-Mode persona first-run wizard. Verifies the
// chooser gates local hosting by native desktop capability, each path routes correctly (device =
// forced catalog→streaming key steps, advanced = finish + navigate to settings,
// connect/host = sub steps), skip requires a confirm step, the connect-step
// validation/direct-navigation flow, and the supported desktop host handoff.

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// --- mocks for every external dependency the component imports ---------------

const openSettingsSection = vi.fn();
const updateSettings = vi.fn();
const navigate = vi.fn();
const settings = {
  simpleMode: false,
  theme: "dark",
  tmdbKey: "",
  omdbKey: "",
  debridTokens: [] as { service: string; apiToken: string }[],
  aiProvider: "anthropic" as string,
  aiApiKey: "",
  ollamaEndpoint: "http://localhost:11434",
};
let tmdbService: unknown = null;

vi.mock("../store/AppStore", () => ({
  useAppStore: () => ({ settings, services: { tmdb: tmdbService }, updateSettings, navigate, openSettingsSection }),
}));

const markOnboardingComplete = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
const markQuickSetupAcknowledged = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
vi.mock("../lib/firstRun", () => ({
  markOnboardingComplete: () => markOnboardingComplete(),
  markQuickSetupAcknowledged: () => markQuickSetupAcknowledged(),
}));

let followedServerURL: string | null = null;
const saveServerURL = vi.fn(
  (url: string | null, options?: { follow?: boolean }) => {
    if (url == null || options?.follow === false) {
      followedServerURL = null;
    } else if (options?.follow === true) {
      followedServerURL = url;
    }
  },
);
const followServerURL = vi.fn(() => followedServerURL);
vi.mock("../lib/serverMode", () => ({
  saveServerURL: (url: string | null, options?: { follow?: boolean }) =>
    saveServerURL(url, options),
  followServerURL: () => followServerURL(),
}));

// Exercise the actual shared native-desktop capability, not a mocked UA gate.
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15";
function configureRuntime({
  native = false,
  userAgent = MAC_UA,
  platform = "MacIntel",
  maxTouchPoints = 0,
  standalone = false,
  mobileMarker = false,
}: {
  native?: boolean;
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  mobileMarker?: boolean;
} = {}) {
  vi.stubGlobal("navigator", { userAgent, platform, maxTouchPoints, standalone });
  const runtime = window as unknown as Record<string, unknown>;
  delete runtime.__TAURI_INTERNALS__;
  delete runtime.__TAURI__;
  delete runtime.__YAWF_TAURI_MOBILE__;
  if (native) runtime.__TAURI_INTERNALS__ = {};
  if (mobileMarker) runtime.__YAWF_TAURI_MOBILE__ = true;
}
beforeEach(() => {
  configureRuntime();
  markOnboardingComplete.mockResolvedValue(undefined);
  markQuickSetupAcknowledged.mockResolvedValue(undefined);
  ensureDefaultProfile.mockResolvedValue({ id: "default" });
  updateSettings.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  const runtime = window as unknown as Record<string, unknown>;
  delete runtime.__TAURI_INTERNALS__;
  delete runtime.__TAURI__;
  delete runtime.__YAWF_TAURI_MOBILE__;
});

vi.mock("../lib/onboardingValidation", () => ({
  testTmdbKey: vi.fn(),
  testOmdbKey: vi.fn(),
  testDebridToken: vi.fn(),
}));
vi.mock("../lib/passwordHash", () => ({
  hashPassword: () => Promise.resolve("pbkdf2:v1:test"),
}));
const ensureDefaultProfile = vi.fn().mockResolvedValue({ id: "default" });
vi.mock("../storage/ProfileRegistry", () => ({
  ensureDefaultProfile: (input: unknown) => ensureDefaultProfile(input),
  updateProfileRecord: () => Promise.resolve(),
  setMultiUserEnabled: () => Promise.resolve(),
}));

import { testDebridToken, testOmdbKey, testTmdbKey } from "../lib/onboardingValidation";
import { FirstRunWizard } from "./FirstRunWizard";

const testTmdbKeyMock = vi.mocked(testTmdbKey);
const testOmdbKeyMock = vi.mocked(testOmdbKey);
const testDebridTokenMock = vi.mocked(testDebridToken);

/** After the streaming step completes, the optional AI step appears. Dismiss
 *  it so the wizard finishes directly without blocking first play on profiles. */
async function skipAi(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("heading", { name: "Add AI recommendations" });
  await user.click(screen.getByRole("button", { name: /Skip - add AI later/ }));
}

/** Click through choose → catalog with a validated key, landing on streaming. */
async function reachStreamingStep(user: ReturnType<typeof userEvent.setup>) {
  testTmdbKeyMock.mockResolvedValue("ok");
  await user.click(screen.getByText("Just watch on this device"));
  await user.type(screen.getByLabelText("TMDB API key"), "tmdb-key-1");
  await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
  await screen.findByRole("heading", { name: "Connect your debrid service" });
}

describe("FirstRunWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    followedServerURL = null;
    settings.tmdbKey = "";
    settings.omdbKey = "";
    settings.debridTokens = [];
    tmdbService = null;
  });

  it("renders all five personas and a skip button on a supported desktop", () => {
    configureRuntime({ native: true });
    render(<FirstRunWizard onDone={() => {}} />);
    expect(
      screen.getByText("How do you want to use YAWF Stream?"),
    ).toBeInTheDocument();
    expect(screen.getByText("Just watch on this device")).toBeInTheDocument();
    expect(screen.getByText("Quick setup")).toBeInTheDocument();
    expect(screen.getByText("Connect to a server")).toBeInTheDocument();
    expect(screen.getByText("Host for my family")).toBeInTheDocument();
    expect(screen.getByText("Advanced setup")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip for now" })).toBeInTheDocument();
    expect(screen.getByText("Just watch on this device").closest("button")).toHaveClass("is-recommended");
    expect(screen.getByText("Quick setup").closest("button")).not.toHaveClass("is-recommended");
    // The warning badge used the same accent as "Recommended".
    expect(screen.getByText("Not recommended")).toHaveClass("is-caution");
    expect(screen.getByText("Recommended")).not.toHaveClass("is-caution");
  });

  it.each([
    { name: "iPad Safari desktop-shaped UA", maxTouchPoints: 5 },
    { name: "iPad installed PWA", maxTouchPoints: 5, standalone: true },
    { name: "iPad native desktop-shaped UA", maxTouchPoints: 5, native: true },
    { name: "Android browser", userAgent: "Mozilla/5.0 (Linux; Android 16)", platform: "Linux armv8l", maxTouchPoints: 5 },
    { name: "Android native", userAgent: "Mozilla/5.0 (Linux; Android 16)", platform: "Linux armv8l", maxTouchPoints: 5, native: true, mobileMarker: true },
    { name: "legacy Android native", userAgent: "Mozilla/5.0 (Linux; Android 16)", platform: "Linux armv8l", maxTouchPoints: 5, native: true },
    { name: "native mobile marker with desktop-shaped UA", native: true, mobileMarker: true },
    { name: "desktop browser" },
  ])("offers Connect without on-device hosting on $name", async (runtime) => {
    configureRuntime(runtime);
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard forced onDone={onDone} />);
    expect(screen.queryByRole("button", { name: /Host for my family/ })).toBeNull();
    expect(screen.queryByText(/Run the server on this computer/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Connect to a server/ })).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /Connect to a server/ }));
    expect(screen.getByRole("heading", { name: "Connect to a server" })).toBeInTheDocument();
    expect(screen.getByLabelText("Server address")).toBeEnabled();
    expect(onDone).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it.each([
    { name: "macOS native", platform: "MacIntel" },
    { name: "Windows native", platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    { name: "Linux native", platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" },
  ])("preserves the desktop hosting handoff on $name", async (runtime) => {
    configureRuntime({ ...runtime, native: true });
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    expect(screen.getByRole("button", { name: /Connect to a server/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Host for my family/ })).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /Host for my family/ }));
    expect(screen.getByText(/This computer can serve YAWF Stream/)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(openSettingsSection).toHaveBeenCalledWith("install");
  });

  it("leaves a stale hosting step when the desktop capability is no longer available", async () => {
    configureRuntime({ native: true });
    const user = userEvent.setup();
    const onDone = vi.fn();
    const { rerender } = render(<FirstRunWizard onDone={onDone} />);
    await user.click(screen.getByRole("button", { name: /Host for my family/ }));
    configureRuntime({ maxTouchPoints: 5 });
    rerender(<FirstRunWizard onDone={onDone} />);
    expect(screen.queryByRole("heading", { name: "Host for your household" })).toBeNull();
    expect(screen.getByRole("button", { name: /Connect to a server/ })).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("Quick setup requires acknowledgement, performs no validation, and persists the deliberate route", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard forced onDone={onDone} />);
    await user.click(screen.getByText("Quick setup"));
    expect(screen.getByText(/Only the bundled sample catalog is available/)).toBeInTheDocument();
    expect(screen.getByText(/Public source services can see your device or server IP/)).toBeInTheDocument();
    expect(screen.getByText(/not a safety check or a guarantee/)).toBeInTheDocument();
    expect(screen.getByText(/playback still needs a debrid service/i)).toBeInTheDocument();
    const continueButton = screen.getByRole("button", { name: "Continue with Quick setup" });
    expect(continueButton).toBeDisabled();
    await user.click(screen.getByRole("checkbox"));
    await user.click(continueButton);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(testTmdbKeyMock).not.toHaveBeenCalled();
    expect(testOmdbKeyMock).not.toHaveBeenCalled();
    expect(testDebridTokenMock).not.toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      simpleMode: true,
      builtInIndexersEnabled: true,
    }));
    expect(markQuickSetupAcknowledged).toHaveBeenCalledTimes(1);
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
  });

  it("retries only unfinished Quick setup persistence after the completion marker fails", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    markOnboardingComplete
      .mockRejectedValueOnce(new Error("quota exceeded"))
      .mockResolvedValue(undefined);
    render(<FirstRunWizard forced onDone={onDone} />);
    await user.click(screen.getByText("Quick setup"));
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Continue with Quick setup" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't record that setup is complete/i,
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(ensureDefaultProfile).toHaveBeenCalledTimes(1);
    expect(markQuickSetupAcknowledged).toHaveBeenCalledTimes(1);
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Retry saving setup" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(ensureDefaultProfile).toHaveBeenCalledTimes(1);
    expect(markQuickSetupAcknowledged).toHaveBeenCalledTimes(1);
    expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
    expect(testTmdbKeyMock).not.toHaveBeenCalled();
    expect(testOmdbKeyMock).not.toHaveBeenCalled();
    expect(testDebridTokenMock).not.toHaveBeenCalled();
  });

  it("Quick setup reports an existing catalog credential truthfully", async () => {
    tmdbService = {};
    const user = userEvent.setup();
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Quick setup"));
    expect(screen.getByText(/A catalog credential is already available/)).toBeInTheDocument();
    expect(screen.queryByText(/Only the bundled sample catalog is available/)).toBeNull();
  });

  it("Skip requires a confirm step; Go back returns, Skip anyway completes", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    // Not skipped yet - an honest warning stands in the way.
    expect(screen.getByText("Skip setup?")).toBeInTheDocument();
    expect(screen.getByText(/nothing will play/)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    // Go back returns to the persona chooser.
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(
      screen.getByText("How do you want to use YAWF Stream?"),
    ).toBeInTheDocument();
    // Skip anyway completes in Simple mode without adding another setup screen.
    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    await user.click(screen.getByRole("button", { name: "Skip anyway" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ simpleMode: true }),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it("'device' persona opens the catalog key step instead of finishing", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await user.click(screen.getByText("Just watch on this device"));
    expect(
      screen.getByRole("heading", { name: "Connect your catalog" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("TMDB API key")).toBeInTheDocument();
    // Nothing is finalized by merely choosing the persona.
    expect(updateSettings).not.toHaveBeenCalled();
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("catalog step rejects an empty key locally without validating", async () => {
    const user = userEvent.setup();
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Just watch on this device"));
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    expect(
      screen.getByText(
        "Add a catalog key to continue - TMDB (free) powers browsing, artwork & banners; OMDb adds richer ratings. Either one unlocks the app.",
      ),
    ).toBeInTheDocument();
    expect(testTmdbKeyMock).not.toHaveBeenCalled();
  });

  it("catalog step shows the rejected-key error on unauthorized", async () => {
    const user = userEvent.setup();
    testTmdbKeyMock.mockResolvedValue("unauthorized");
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Just watch on this device"));
    await user.type(screen.getByLabelText("TMDB API key"), "bad-key");
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    expect(
      await screen.findByText(
        "TMDB rejected that key - double-check it (use the v3 API key).",
      ),
    ).toBeInTheDocument();
    // Still on the catalog step, button usable again.
    expect(
      screen.getByRole("button", { name: "Test keys & continue" }),
    ).toBeEnabled();
  });

  it("catalog step advances to streaming when the key validates", async () => {
    const user = userEvent.setup();
    render(<FirstRunWizard onDone={() => {}} />);
    await reachStreamingStep(user);
    expect(testTmdbKeyMock).toHaveBeenCalledWith("tmdb-key-1");
  });

  it("catalog escape advances without validating", async () => {
    const user = userEvent.setup();
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Just watch on this device"));
    await user.click(
      screen.getByRole("button", { name: /Continue with the built-in catalog/ }),
    );
    expect(
      screen.getByRole("heading", { name: "Connect your debrid service" }),
    ).toBeInTheDocument();
    expect(testTmdbKeyMock).not.toHaveBeenCalled();
  });

  it("streaming step saves key + verified token in a single settings update", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    testDebridTokenMock.mockResolvedValue(true);
    render(<FirstRunWizard onDone={onDone} />);
    await reachStreamingStep(user);
    await user.type(screen.getByLabelText("API token"), "rd-token-1");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    await skipAi(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(testDebridTokenMock).toHaveBeenCalledWith({
      service: "real_debrid",
      apiToken: "rd-token-1",
    });
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        simpleMode: true,
        tmdbKey: "tmdb-key-1",
        debridTokens: [{ service: "real_debrid", apiToken: "rd-token-1" }],
      }),
    );
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
  });

  it("retries only the completion marker without repeating saved choices or validation", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    testDebridTokenMock.mockResolvedValue(true);
    markOnboardingComplete
      .mockRejectedValueOnce(new Error("write failed"))
      .mockResolvedValue(undefined);
    render(<FirstRunWizard onDone={onDone} />);
    await reachStreamingStep(user);
    await user.type(screen.getByLabelText("API token"), "rd-token-1");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    await skipAi(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't record that setup is complete/i,
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        tmdbKey: "tmdb-key-1",
        debridTokens: [{ service: "real_debrid", apiToken: "rd-token-1" }],
      }),
    );
    expect(ensureDefaultProfile).toHaveBeenCalledTimes(1);
    expect(testTmdbKeyMock).toHaveBeenCalledTimes(1);
    expect(testDebridTokenMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Retry saving setup" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(ensureDefaultProfile).toHaveBeenCalledTimes(1);
    expect(testTmdbKeyMock).toHaveBeenCalledTimes(1);
    expect(testDebridTokenMock).toHaveBeenCalledTimes(1);
    expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
  });

  it("streaming step replaces an existing token for the same service", async () => {
    const user = userEvent.setup();
    settings.debridTokens = [
      { service: "real_debrid", apiToken: "old-token" },
      { service: "torbox", apiToken: "tb-token" },
    ];
    testDebridTokenMock.mockResolvedValue(true);
    render(<FirstRunWizard onDone={() => {}} />);
    await reachStreamingStep(user);
    const tokenInput = screen.getByLabelText("API token");
    await user.clear(tokenInput);
    await user.type(tokenInput, "new-token");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    await skipAi(user);
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        debridTokens: [
          { service: "real_debrid", apiToken: "new-token" },
          { service: "torbox", apiToken: "tb-token" },
        ],
      }),
    );
  });

  it("streaming 'Add later' escape never clobbers existing tokens or key", async () => {
    const user = userEvent.setup();
    settings.tmdbKey = "existing-key";
    settings.debridTokens = [{ service: "premiumize", apiToken: "pm-token" }];
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    // Take the no-key escape through catalog too - worst case for clobbering.
    await user.click(screen.getByText("Just watch on this device"));
    await user.click(
      screen.getByRole("button", { name: /Continue with the built-in catalog/ }),
    );
    await user.click(screen.getByRole("button", { name: /Add later/ }));
    await skipAi(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(testDebridTokenMock).not.toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        tmdbKey: "existing-key",
        debridTokens: [{ service: "premiumize", apiToken: "pm-token" }],
      }),
    );
  });

  it("editing the token or switching service hides save-without-testing until retested", async () => {
    const user = userEvent.setup();
    settings.debridTokens = [{ service: "torbox", apiToken: "tb-token" }];
    testDebridTokenMock.mockResolvedValue(false);
    render(<FirstRunWizard onDone={() => {}} />);
    await reachStreamingStep(user);
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    expect(
      await screen.findByRole("button", { name: /Save without testing/ }),
    ).toBeInTheDocument();
    // Switching provider invalidates the failed check - the hatch must hide - 
    // and swaps the token field to that service's stored token (or empty).
    await user.selectOptions(screen.getByLabelText("Provider"), "real_debrid");
    expect(
      screen.queryByRole("button", { name: /Save without testing/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("API token")).toHaveValue("");
    await user.selectOptions(screen.getByLabelText("Provider"), "torbox");
    expect(screen.getByLabelText("API token")).toHaveValue("tb-token");
    // Same for editing the token itself after a failed check.
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    expect(
      await screen.findByRole("button", { name: /Save without testing/ }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("API token"), "x");
    expect(
      screen.queryByRole("button", { name: /Save without testing/ }),
    ).not.toBeInTheDocument();
  });

  it("validated TMDB key persists when the user picks Add later for debrid", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await reachStreamingStep(user);
    await user.click(screen.getByRole("button", { name: /Add later/ }));
    await skipAi(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ tmdbKey: "tmdb-key-1", debridTokens: [] }),
    );
  });

  it("streaming step hedges on a failed check and offers save-without-testing", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    testDebridTokenMock.mockResolvedValue(false);
    render(<FirstRunWizard onDone={onDone} />);
    await reachStreamingStep(user);
    await user.type(screen.getByLabelText("API token"), "maybe-token");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    expect(
      await screen.findByText(
        "Couldn't verify that token - it may be mistyped, or your browser may be blocked from reaching the provider.",
      ),
    ).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    // The escape hatch appears only after a failed check.
    await user.click(screen.getByRole("button", { name: /Save without testing/ }));
    await skipAi(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        debridTokens: [{ service: "real_debrid", apiToken: "maybe-token" }],
      }),
    );
  });

  it("'advanced' persona finishes in full mode and navigates to settings", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await user.click(screen.getByText("Advanced setup"));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ simpleMode: false }),
    );
    expect(navigate).toHaveBeenCalledWith("settings");
  });

  it("'connect' persona shows the connect step and Back returns to choose", async () => {
    const user = userEvent.setup();
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    expect(
      screen.getByRole("heading", { name: "Connect to a server" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Server address")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByText("How do you want to use YAWF Stream?"),
    ).toBeInTheDocument();
  });

  it("connect step validates an empty address before navigating", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.click(screen.getByRole("button", { name: "Open server" }));
    expect(screen.getByText("Enter your server address.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(saveServerURL).not.toHaveBeenCalled();
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("connect step normalizes a bare host, navigates, and remembers the server", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(
      screen.getByLabelText("Server address"),
      "stream.example.com",
    );
    await user.click(screen.getByRole("button", { name: "Open server" }));

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://stream.example.com"),
    );
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
    expect(markOnboardingComplete.mock.invocationCallOrder[0]).toBeLessThan(
      assign.mock.invocationCallOrder[0]!,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(saveServerURL).toHaveBeenCalledWith("https://stream.example.com", {
      follow: true,
    });
    expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();
    vi.unstubAllGlobals();
  });

  it.each([
    ["192.168.1.5:43110", "http://192.168.1.5:43110"],
    ["10.0.0.4", "http://10.0.0.4"],
    ["172.20.1.1:43110/invite", "http://172.20.1.1:43110/invite"],
    ["100.101.102.103:43110", "http://100.101.102.103:43110"],
    ["localhost:43110", "http://localhost:43110"],
    ["nas:43110", "http://nas:43110"],
    ["films.local", "http://films.local"],
    ["[fd00::5]:43110", "http://[fd00::5]:43110"],
    ["https://192.168.1.5", "https://192.168.1.5"],
    ["8.8.8.8:43110", "https://8.8.8.8:43110"],
    ["172.32.0.1", "https://172.32.0.1"],
    ["stream.example.com:8443", "https://stream.example.com:8443"],
    ["10.example.com", "https://10.example.com"],
  ])("opens %s as %s", async (typed, opened) => {
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    render(<FirstRunWizard onDone={() => {}} />);
    fireEvent.click(screen.getByText("Connect to a server"));
    fireEvent.change(screen.getByLabelText("Server address"), { target: { value: typed } });
    fireEvent.click(screen.getByRole("button", { name: "Open server" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(opened));
    vi.unstubAllGlobals();
  });

  it("says so when the server never answers, and lets the address be corrected", async () => {
    vi.useFakeTimers();
    const assign = vi.fn();
    const stop = vi.spyOn(window, "stop").mockImplementation(() => {});
    vi.stubGlobal("location", { assign });
    try {
      render(<FirstRunWizard onDone={() => {}} />);
      fireEvent.click(screen.getByText("Connect to a server"));
      const address = screen.getByLabelText("Server address");
      fireEvent.change(address, { target: { value: "192.168.1.5:9" } });
      fireEvent.click(screen.getByRole("button", { name: "Open server" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(7_900); });
      expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(screen.getByText(/That server didn't answer/)).toBeInTheDocument();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(address).toHaveValue("192.168.1.5:9");
      expect(saveServerURL).toHaveBeenLastCalledWith("http://192.168.1.5:9", { follow: false });
      fireEvent.change(address, { target: { value: "192.168.1.5:43110" } });
      fireEvent.click(screen.getByRole("button", { name: "Open server" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(assign).toHaveBeenLastCalledWith("http://192.168.1.5:43110");
      expect(screen.queryByText(/That server didn't answer/)).toBeNull();
    } finally {
      stop.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("recovers a started Connect navigation after Safari restores the page from bfcache", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), "not-a-valid-server");
    await user.click(screen.getByRole("button", { name: "Open server" }));

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("http://not-a-valid-server"),
    );
    expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();

    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", { value: true });
    fireEvent(window, restored);

    expect(screen.getByLabelText("Server address")).toHaveValue(
      "not-a-valid-server",
    );
    expect(screen.getByRole("button", { name: "Open server" })).toBeEnabled();
    expect(saveServerURL).toHaveBeenLastCalledWith(
      "http://not-a-valid-server",
      { follow: false },
    );
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Open server" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("recovers Connect without changing a newer followed server bookmark", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), "old.example.com");
    await user.click(screen.getByRole("button", { name: "Open server" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));

    followedServerURL = "https://new.example.com";
    saveServerURL.mockClear();
    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", { value: true });
    fireEvent(window, restored);

    expect(screen.getByRole("button", { name: "Open server" })).toBeEnabled();
    expect(screen.getByLabelText("Server address")).toHaveValue("old.example.com");
    expect(followedServerURL).toBe("https://new.example.com");
    expect(saveServerURL).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("ignores an ordinary pageshow until a started Connect navigation is restored", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), "stream.example.com");
    await user.click(screen.getByRole("button", { name: "Open server" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));

    fireEvent(window, new Event("pageshow"));
    expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();
    expect(followedServerURL).toBe("https://stream.example.com");

    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", { value: true });
    fireEvent(window, restored);
    expect(screen.getByRole("button", { name: "Open server" })).toBeEnabled();
    vi.unstubAllGlobals();
  });

  it("does not recover Connect while completion is pending before navigation", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    let resolveCompletion!: () => void;
    markOnboardingComplete.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCompletion = resolve;
        }),
    );

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), "stream.example.com");
    await user.click(screen.getByRole("button", { name: "Open server" }));

    const prematureRestore = new Event("pageshow");
    Object.defineProperty(prematureRestore, "persisted", { value: true });
    fireEvent(window, prematureRestore);
    expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();
    expect(saveServerURL).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();

    await act(async () => resolveCompletion());
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Opening…" })).toBeDisabled();

    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", { value: true });
    fireEvent(window, restored);
    expect(screen.getByRole("button", { name: "Open server" })).toBeEnabled();
    vi.unstubAllGlobals();
  });

  it("removes the Connect bfcache recovery listener on unmount", async () => {
    const user = userEvent.setup();
    const addEventListener = vi.spyOn(window, "addEventListener");
    const removeEventListener = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    const pageshowRegistration = addEventListener.mock.calls.find(
      ([type]) => type === "pageshow",
    );

    expect(pageshowRegistration).toBeDefined();
    unmount();
    expect(removeEventListener).toHaveBeenCalledWith(
      "pageshow",
      pageshowRegistration?.[1],
    );
  });

  it("connect step preserves the full invite path, query, and fragment", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    const inviteURL =
      "https://stream.example.com/invite/accept?token=abc%2Fdef&profile=kids#join";

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), inviteURL);
    await user.click(screen.getByRole("button", { name: "Open server" }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(inviteURL));
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    // The follow bookmark is the ORIGIN, not the single-use invite URL.
    expect(saveServerURL).toHaveBeenCalledWith("https://stream.example.com", {
      follow: true,
    });
    vi.unstubAllGlobals();
  });

  it("does not save or navigate to a server until failed completion persistence is retried", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    markOnboardingComplete
      .mockRejectedValueOnce(new Error("write failed"))
      .mockResolvedValue(undefined);

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), "stream.example.com");
    await user.click(screen.getByRole("button", { name: "Open server" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't record that setup is complete/i,
    );
    expect(saveServerURL).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Retry saving setup" }));
    await waitFor(() =>
      expect(saveServerURL).toHaveBeenCalledWith("https://stream.example.com", {
        follow: true,
      }),
    );
    expect(assign).toHaveBeenCalledWith("https://stream.example.com");
    expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
    expect(updateSettings).not.toHaveBeenCalled();
    expect(ensureDefaultProfile).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("keeps the Connect address and navigation error after completion retry succeeds", async () => {
    const user = userEvent.setup();
    const assign = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("navigation blocked");
      })
      .mockImplementation(() => undefined);
    vi.stubGlobal("location", { assign });
    markOnboardingComplete
      .mockRejectedValueOnce(new Error("write failed"))
      .mockResolvedValue(undefined);

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), "stream.example.com");
    await user.click(screen.getByRole("button", { name: "Open server" }));
    await user.click(
      await screen.findByRole("button", { name: "Retry saving setup" }),
    );

    expect(
      await screen.findByText(
        "Couldn't open that server. Check the address and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Server address")).toHaveValue(
      "stream.example.com",
    );
    expect(screen.getByRole("button", { name: "Open server" })).toBeEnabled();
    expect(markOnboardingComplete).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Open server" }));
    await waitFor(() =>
      expect(assign).toHaveBeenLastCalledWith("https://stream.example.com"),
    );
    expect(assign).toHaveBeenCalledTimes(2);
    expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("connect step rejects non-HTTP schemes without completing onboarding", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(
      screen.getByLabelText("Server address"),
      "ftp://stream.example.com/invite?token=abc",
    );
    await user.click(screen.getByRole("button", { name: "Open server" }));

    expect(
      screen.getByText(
        "Enter a valid server address or invite link. Only HTTP and HTTPS are supported.",
      ),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(saveServerURL).not.toHaveBeenCalled();
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("connect step reports a navigation error and re-enables the button", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const assign = vi.fn(() => {
      throw new Error("navigation blocked");
    });
    vi.stubGlobal("location", { assign });

    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByText("Connect to a server"));
    await user.type(screen.getByLabelText("Server address"), "stream.example.com");
    await user.click(screen.getByRole("button", { name: "Open server" }));

    expect(
      await screen.findByText(
        "Couldn't open that server. Check the address and try again.",
      ),
    ).toBeInTheDocument();
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("https://stream.example.com");
    expect(fetchMock).not.toHaveBeenCalled();
    // The address validated, so it is still remembered for the next launch.
    expect(saveServerURL).toHaveBeenCalledWith("https://stream.example.com", {
      follow: true,
    });
    expect(screen.getByRole("button", { name: "Open server" })).toBeEnabled();
    vi.unstubAllGlobals();
  });

  it("does not offer local hosting in a plain browser and keeps server connection available", async () => {
    const user = userEvent.setup();
    render(<FirstRunWizard onDone={() => {}} />);
    expect(screen.queryByRole("button", { name: /Host for my family/i })).toBeNull();
    expect(screen.queryByText(/Run the server on this computer/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Connect to a server/ })).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /Connect to a server/ }));
    expect(screen.getByLabelText("Server address")).toBeInTheDocument();
  });

  it("'host' persona shows the desktop copy under Tauri", async () => {
    const user = userEvent.setup();
    configureRuntime({ native: true });
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByRole("button", { name: /Host for my family/i }));
    expect(
      screen.getByText(/This computer can serve YAWF Stream/),
    ).toBeInTheDocument();
  });

  it("'host' persona enters host mode without finishing onboarding", async () => {
    configureRuntime({ native: true });
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await user.click(screen.getByRole("button", { name: /Host for my family/i }));

    expect(screen.getByRole("button", { name: "Open Settings" })).toBeInTheDocument();
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("host step Continue finishes simple + opens the hosting settings", async () => {
    configureRuntime({ native: true });
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await user.click(screen.getByRole("button", { name: /Host for my family/i }));
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ simpleMode: true }),
    );
    expect(openSettingsSection).toHaveBeenCalledWith("install");
  });

  it("host step Back returns to the choose screen", async () => {
    configureRuntime({ native: true });
    const user = userEvent.setup();
    render(<FirstRunWizard onDone={() => {}} />);
    await user.click(screen.getByRole("button", { name: /Host for my family/i }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByText("How do you want to use YAWF Stream?"),
    ).toBeInTheDocument();
  });
});

describe("FirstRunWizard - opened over the running app", () => {
  it("is a dialog that keeps Tab inside and leaves a step at a time", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onDone = vi.fn();
    render(
      <>
        <button type="button">Behind it</button>
        <FirstRunWizard onDone={onDone} onClose={onClose} />
      </>,
    );
    const dialog = screen.getByRole("dialog", { name: "Set up YAWF Stream" });
    expect(dialog).toHaveFocus();
    const controls = dialog.querySelectorAll("button").length;
    for (let i = 0; i <= controls; i++) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.click(screen.getByRole("button", { name: /Just watch on this device/ }));
    expect(screen.getByText("Connect your catalog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByText("How do you want to use YAWF Stream?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("has nothing to close on a genuine first launch", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard("{Escape}");
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("FirstRunWizard - forced key gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settings.tmdbKey = "";
    settings.omdbKey = "";
    settings.debridTokens = [];
  });

  it("hides Skip on the chooser and states why setup is required", () => {
    render(<FirstRunWizard forced onDone={() => {}} />);
    expect(
      screen.queryByRole("button", { name: "Skip for now" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/needs its keys before it can search or stream/),
    ).toBeInTheDocument();
  });

  it("hides the keyless catalog escape but shows TMDB + optional OMDb fields", async () => {
    const user = userEvent.setup();
    render(<FirstRunWizard forced onDone={() => {}} />);
    await user.click(screen.getByText("Just watch on this device"));
    expect(
      screen.queryByRole("button", { name: /Continue with the built-in catalog/ }),
    ).not.toBeInTheDocument();
    // Both catalog fields are present at once - OMDb is optional, not a toggle.
    expect(screen.getByLabelText("TMDB API key")).toBeInTheDocument();
    expect(screen.getByLabelText(/OMDb API key/)).toBeInTheDocument();
    expect(screen.getByText("Optional")).toBeInTheDocument();
  });

  it("hides Add later on the streaming step", async () => {
    const user = userEvent.setup();
    testTmdbKeyMock.mockResolvedValue("ok");
    render(<FirstRunWizard forced onDone={() => {}} />);
    await user.click(screen.getByText("Just watch on this device"));
    await user.type(screen.getByLabelText("TMDB API key"), "tmdb-key-1");
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    await screen.findByRole("heading", { name: "Connect your debrid service" });
    expect(
      screen.queryByRole("button", { name: /Add later/ }),
    ).not.toBeInTheDocument();
    // The CORS-honest save-without-testing path must survive forced mode.
    testDebridTokenMock.mockResolvedValue(false);
    await user.type(screen.getByLabelText("API token"), "rd-token");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    expect(
      await screen.findByRole("button", { name: /Save without testing/ }),
    ).toBeInTheDocument();
  });

  it("accepts an OMDb-only catalog key (no TMDB) and saves it", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    testOmdbKeyMock.mockResolvedValue("ok");
    testDebridTokenMock.mockResolvedValue(true);
    render(<FirstRunWizard forced onDone={onDone} />);
    await user.click(screen.getByText("Just watch on this device"));
    // Fill only the optional OMDb field, leaving TMDB empty.
    await user.type(screen.getByLabelText(/OMDb API key/), "omdb-key-1");
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    await screen.findByRole("heading", { name: "Connect your debrid service" });
    expect(testOmdbKeyMock).toHaveBeenCalledWith("omdb-key-1");
    expect(testTmdbKeyMock).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("API token"), "rd-token-1");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    await skipAi(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    // OMDb saved, and the blank TMDB field is left as-is (not fabricated).
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        omdbKey: "omdb-key-1",
        tmdbKey: "",
        debridTokens: [{ service: "real_debrid", apiToken: "rd-token-1" }],
      }),
    );
  });

  it("validates and saves BOTH keys when both are provided", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    testTmdbKeyMock.mockResolvedValue("ok");
    testOmdbKeyMock.mockResolvedValue("ok");
    testDebridTokenMock.mockResolvedValue(true);
    render(<FirstRunWizard forced onDone={onDone} />);
    await user.click(screen.getByText("Just watch on this device"));
    await user.type(screen.getByLabelText("TMDB API key"), "tmdb-key-1");
    await user.type(screen.getByLabelText(/OMDb API key/), "omdb-key-1");
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    await screen.findByRole("heading", { name: "Connect your debrid service" });
    expect(testTmdbKeyMock).toHaveBeenCalledWith("tmdb-key-1");
    expect(testOmdbKeyMock).toHaveBeenCalledWith("omdb-key-1");
    await user.type(screen.getByLabelText("API token"), "rd-token-1");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    await skipAi(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ tmdbKey: "tmdb-key-1", omdbKey: "omdb-key-1" }),
    );
  });

  it("a bad OMDb key blocks continuing even when TMDB is valid", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    testTmdbKeyMock.mockResolvedValue("ok");
    testOmdbKeyMock.mockResolvedValue("unauthorized");
    render(<FirstRunWizard forced onDone={onDone} />);
    await user.click(screen.getByText("Just watch on this device"));
    await user.type(screen.getByLabelText("TMDB API key"), "tmdb-key-1");
    await user.type(screen.getByLabelText(/OMDb API key/), "bad-omdb");
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    expect(await screen.findByText(/OMDb rejected that key/)).toBeInTheDocument();
    // Still on the catalog step; nothing saved.
    expect(
      screen.getByRole("heading", { name: "Connect your catalog" }),
    ).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
  });
});

describe("FirstRunWizard - forced advanced/host route through keys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settings.tmdbKey = "";
    settings.omdbKey = "";
    settings.debridTokens = [];
  });

  async function completeKeySteps(user: ReturnType<typeof userEvent.setup>) {
    testTmdbKeyMock.mockResolvedValue("ok");
    testDebridTokenMock.mockResolvedValue(true);
    await user.type(screen.getByLabelText("TMDB API key"), "tmdb-key-1");
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    await screen.findByRole("heading", { name: "Connect your debrid service" });
    await user.type(screen.getByLabelText("API token"), "rd-token-1");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    await skipAi(user);
  }

  it("forced Advanced collects keys first, then lands in full-mode Settings", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard forced onDone={onDone} />);
    await user.click(screen.getByText("Advanced setup"));
    // No keyless finish: the catalog step opens instead of settings.
    expect(
      screen.getByRole("heading", { name: "Connect your catalog" }),
    ).toBeInTheDocument();
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    await completeKeySteps(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ simpleMode: false, tmdbKey: "tmdb-key-1" }),
    );
    expect(navigate).toHaveBeenCalledWith("settings");
  });

  it("forced Host explains hosting, then collects keys before Settings", async () => {
    configureRuntime({ native: true });
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard forced onDone={onDone} />);
    await user.click(screen.getByText("Host for my family"));
    // The button says what comes next, which isn't Settings yet.
    expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull();
    expect(screen.getByText(/First add this computer's own keys/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    // Still inside the wizard - keys come first.
    expect(
      screen.getByRole("heading", { name: "Connect your catalog" }),
    ).toBeInTheDocument();
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    await completeKeySteps(user);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ simpleMode: true, tmdbKey: "tmdb-key-1" }),
    );
    expect(openSettingsSection).toHaveBeenCalledWith("install");
  });
});

describe("FirstRunWizard - optional AI step", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settings.tmdbKey = "";
    settings.omdbKey = "";
    settings.debridTokens = [];
    settings.aiProvider = "anthropic";
    settings.aiApiKey = "";
    settings.ollamaEndpoint = "http://localhost:11434";
  });

  async function reachAiStep(user: ReturnType<typeof userEvent.setup>) {
    testTmdbKeyMock.mockResolvedValue("ok");
    testDebridTokenMock.mockResolvedValue(true);
    await user.click(screen.getByText("Just watch on this device"));
    await user.type(screen.getByLabelText("TMDB API key"), "tmdb-key-1");
    await user.click(screen.getByRole("button", { name: "Test keys & continue" }));
    await user.type(screen.getByLabelText("API token"), "rd-token-1");
    await user.click(screen.getByRole("button", { name: "Test token & finish" }));
    await screen.findByRole("heading", { name: "Add AI recommendations" });
  }

  it("is optional - Skip finishes without writing AI settings", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await reachAiStep(user);
    await user.click(screen.getByRole("button", { name: /Skip - add AI later/ }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    // AI key left untouched (empty), and Save & finish was disabled while empty.
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ aiApiKey: "" }),
    );
  });

  it("saves a cloud provider key on Save & finish", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await reachAiStep(user);
    await user.type(screen.getByLabelText("API key"), "sk-ant-123");
    await user.click(screen.getByRole("button", { name: "Save & finish" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ aiProvider: "anthropic", aiApiKey: "sk-ant-123" }),
    );
  });

  it("switches to a local endpoint field for Ollama and saves it", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<FirstRunWizard onDone={onDone} />);
    await reachAiStep(user);
    await user.selectOptions(screen.getByLabelText("Provider"), "ollama");
    // The API key field is replaced by the endpoint field.
    expect(screen.queryByLabelText("API key")).not.toBeInTheDocument();
    const endpoint = screen.getByLabelText("Ollama endpoint");
    await user.clear(endpoint);
    await user.type(endpoint, "http://localhost:1234");
    await user.click(screen.getByRole("button", { name: "Save & finish" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        aiProvider: "ollama",
        ollamaEndpoint: "http://localhost:1234",
      }),
    );
  });
});
