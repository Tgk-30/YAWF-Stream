// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectToServer } from "./connectServer";

const saveServerURL = vi.fn();
let bundledAndroid = false;
let bundledApp = false;
vi.mock("./serverMode", () => ({
  isBundledAndroidApp: () => bundledAndroid,
  isBundledApp: () => bundledAndroid || bundledApp,
  saveServerURL: (...args: unknown[]) => saveServerURL(...args),
}));

const server = "https://stream.example.com/yawf";
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const health = (body: unknown, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
/** A running server that has not been told to trust this app's address. */
const refusesReadableReplies = async (_url: string, init: RequestInit) => {
  if (init.mode === "no-cors") return Response.error();
  throw new TypeError("Failed to fetch");
};
const unreachable = async () => { throw new TypeError("Failed to fetch"); };

describe("connecting to a server from Settings", () => {
  const assign = vi.fn();

  beforeEach(() => {
    bundledAndroid = false;
    bundledApp = false;
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(window, "location", { configurable: true, value: { assign } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("opens the server itself in the Android app, which could never read its reply", async () => {
    bundledAndroid = true;
    fetchMock.mockImplementation(refusesReadableReplies);

    await expect(connectToServer(server)).resolves.toBe("opening");
    // Kept with its path and followed at the next launch, like first run.
    expect(saveServerURL).toHaveBeenCalledExactlyOnceWith(server, { follow: true });
    expect(assign).toHaveBeenCalledExactlyOnceWith(server);
  });

  it("does not leave the Android app for an address that does not answer", async () => {
    bundledAndroid = true;
    fetchMock.mockImplementation(unreachable);

    await expect(connectToServer(server)).rejects.toThrow("could not reach that server");
    expect(saveServerURL).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("opens a server that does not trust the desktop app, as the first-run choice does", async () => {
    bundledApp = true;
    fetchMock.mockImplementation(refusesReadableReplies);

    await expect(connectToServer(server)).resolves.toBe("opening");
    expect(saveServerURL).toHaveBeenCalledExactlyOnceWith(server, { follow: true });
    expect(assign).toHaveBeenCalledExactlyOnceWith(server);
  });

  it.each([
    [{ ok: true, setupRequired: false }, "sign-in"],
    [{ ok: true, setupRequired: true }, "setup"],
  ] as const)("stays on its own page elsewhere: %o", async (body, next) => {
    fetchMock.mockResolvedValue(health(body));

    await expect(connectToServer(server)).resolves.toBe(next);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${server}/api/health`);
    expect(saveServerURL).toHaveBeenCalledExactlyOnceWith(server);
    expect(assign).not.toHaveBeenCalled();
  });

  it.each([
    ["a server that does not trust this app", refusesReadableReplies, "does not let this app connect"],
    ["nothing there", unreachable, "could not reach that server"],
    ["another website", async () => health("<html>", 200), "did not answer like a YAWF Stream server"],
    ["a failing server", async () => health({ ok: false }, 503), "(503)"],
  ])("explains %s without the browser's own error", async (_case, reply, message) => {
    fetchMock.mockImplementation(reply);

    const error = await connectToServer(server).catch((reason: unknown) => reason as Error);
    expect((error as Error).message).toContain(message);
    expect((error as Error).message).not.toMatch(/Failed to fetch|Unexpected token/);
    expect(saveServerURL).not.toHaveBeenCalled();
  });
});
