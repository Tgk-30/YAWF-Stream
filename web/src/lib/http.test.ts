// Unit tests for the cross-environment HTTP wrapper (`appFetch`).
//
// `appFetch` has three runtime paths plus a module-level cache:
//   1. NOT under Tauri  → uses the global `fetch` directly.
//   2. Under Tauri      → dynamically imports `@tauri-apps/plugin-http` and calls
//      its `fetch` (the native, CORS-free proxy). The imported fn is cached.
//   3. Under Tauri but the dynamic import throws → degrades to the global `fetch`.
//
// We mock `./tauri` (`isTauri`) and `@tauri-apps/plugin-http` (the plugin fetch).
// Because the success-path caches the imported plugin fetch in module-level state
// (`cachedTauriFetch`), several tests use `vi.resetModules()` + a fresh dynamic
// `import("./http")` so each scenario starts with a clean cache.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---- Module mocks ---------------------------------------------------------
const isTauri = vi.fn<() => boolean>();
vi.mock("./tauri", () => ({
  isTauri: () => isTauri(),
}));

const configuredServerURL = vi.fn<() => string | null>(() => null);
vi.mock("./serverMode", () => ({
  configuredServerURL: () => configuredServerURL(),
}));

// The Tauri plugin's `fetch`. Mocked so the dynamic `import(...)` resolves to it.
const pluginFetch = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: (...args: unknown[]) => pluginFetch(...args),
}));

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

/** Build a minimal Response-like object that satisfies `{ status, text() }`. */
function fakeResponse(status: number, body: string) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

let globalFetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  globalFetch = vi.fn();
  vi.stubGlobal("fetch", globalFetch);
  // Default: not under Tauri (the plain-browser path).
  isTauri.mockReturnValue(false);
  configuredServerURL.mockReturnValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Re-import the module fresh so module-level cache state (`cachedTauriFetch`)
 * does not leak between tests. */
async function loadHttp() {
  return await import("./http");
}

describe("appFetch - non-Tauri (browser) path", () => {
  it("blocks disallowed hosts in Offline mode before fetch", async () => {
    const { appFetch } = await loadHttp();
    const { NetworkBlockedError, setNetworkMode } = await import("./networkPolicy");
    setNetworkMode("offline");

    await expect(appFetch("https://api.themoviedb.org/3/movie/1")).rejects.toBeInstanceOf(
      NetworkBlockedError,
    );
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("allows permitted metadata hosts in Full Local mode", async () => {
    globalFetch.mockResolvedValue(fakeResponse(200, "ok"));
    const { appFetch } = await loadHttp();
    const { setNetworkMode } = await import("./networkPolicy");
    setNetworkMode("fullLocal");

    await expect(appFetch("https://api.themoviedb.org/3/movie/1")).resolves.toMatchObject({
      status: 200,
    });
  });

  it("always allows the configured server and loopback URLs", async () => {
    configuredServerURL.mockReturnValue("http://192.168.1.9:3000");
    globalFetch.mockResolvedValue(fakeResponse(200, "ok"));
    const { appFetch } = await loadHttp();
    const { setNetworkMode } = await import("./networkPolicy");
    setNetworkMode("offline");

    await appFetch("http://192.168.1.9:3000/api/me");
    await appFetch("http://localhost:3000/api/me");
    expect(globalFetch).toHaveBeenCalledTimes(2);
  });

  it("delegates to the global fetch and returns its Response", async () => {
    const res = fakeResponse(200, "ok");
    globalFetch.mockResolvedValue(res);
    const { appFetch } = await loadHttp();

    const out = await appFetch("https://api.example.com/data");

    expect(isTauri).toHaveBeenCalledTimes(1);
    expect(globalFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch).toHaveBeenCalledWith("https://api.example.com/data", undefined);
    expect(pluginFetch).not.toHaveBeenCalled();
    expect(out).toBe(res);
    expect(out.status).toBe(200);
    await expect(out.text()).resolves.toBe("ok");
  });

  it("passes the init object (method/headers/body) straight through to fetch", async () => {
    globalFetch.mockResolvedValue(fakeResponse(201, "created"));
    const { appFetch } = await loadHttp();

    const init = {
      method: "POST",
      headers: { Authorization: "Bearer t", "Content-Type": "application/json" },
      body: JSON.stringify({ a: 1 }),
    };
    await appFetch("https://api.example.com/create", init);

    expect(globalFetch).toHaveBeenCalledWith("https://api.example.com/create", init);
  });

  it("surfaces a non-2xx Response without throwing (caller inspects status)", async () => {
    const res = fakeResponse(404, "not found");
    globalFetch.mockResolvedValue(res);
    const { appFetch } = await loadHttp();

    const out = await appFetch("https://api.example.com/missing");

    expect(out.status).toBe(404);
    await expect(out.text()).resolves.toBe("not found");
  });

  it("surfaces a 500 Response as-is", async () => {
    globalFetch.mockResolvedValue(fakeResponse(500, "boom"));
    const { appFetch } = await loadHttp();
    const out = await appFetch("https://api.example.com/err");
    expect(out.status).toBe(500);
  });

  it("supports JSON body round-trip via the returned Response shape", async () => {
    globalFetch.mockResolvedValue(fakeResponse(200, JSON.stringify({ hello: "world" })));
    const { appFetch } = await loadHttp();
    const out = await appFetch("https://api.example.com/json");
    const parsed = JSON.parse(await out.text());
    expect(parsed).toEqual({ hello: "world" });
  });

  it("says which service did not answer, not the browser's own words", async () => {
    globalFetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const { appFetch } = await loadHttp();
    const failure = appFetch("https://down.example.com/user?apikey=secret");
    await expect(failure).rejects.toThrow("down.example.com could not be reached. Check your connection.");
    await expect(failure).rejects.toBeInstanceOf(TypeError);
  });

  it("propagates an abort/timeout rejection from the global fetch", async () => {
    const abortErr = new DOMException("The operation was aborted.", "AbortError");
    globalFetch.mockRejectedValue(abortErr);
    const { appFetch } = await loadHttp();
    await expect(appFetch("https://slow.example.com")).rejects.toBe(abortErr);
  });
});

describe("appFetch - Tauri path", () => {
  it("routes through the plugin fetch (not the global) when under Tauri", async () => {
    isTauri.mockReturnValue(true);
    const res = fakeResponse(200, "native");
    pluginFetch.mockResolvedValue(res);
    const { appFetch } = await loadHttp();

    const out = await appFetch("https://indexer.example.com/api", { method: "GET" });

    expect(pluginFetch).toHaveBeenCalledTimes(1);
    expect(pluginFetch).toHaveBeenCalledWith("https://indexer.example.com/api", { method: "GET" });
    expect(globalFetch).not.toHaveBeenCalled();
    expect(out).toBe(res);
    await expect(out.text()).resolves.toBe("native");
  });

  it("caches the imported plugin fetch across calls (imports once)", async () => {
    isTauri.mockReturnValue(true);
    pluginFetch.mockResolvedValue(fakeResponse(200, "x"));
    const { appFetch } = await loadHttp();

    await appFetch("https://a.example.com");
    await appFetch("https://b.example.com");
    await appFetch("https://c.example.com");

    // All three calls reuse the cached plugin fetch.
    expect(pluginFetch).toHaveBeenCalledTimes(3);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("passes undefined init through to the plugin fetch when no init given", async () => {
    isTauri.mockReturnValue(true);
    pluginFetch.mockResolvedValue(fakeResponse(204, ""));
    const { appFetch } = await loadHttp();

    await appFetch("https://nobody.example.com");

    expect(pluginFetch).toHaveBeenCalledWith("https://nobody.example.com", undefined);
  });

  it("does not replay a rejected native request through global fetch", async () => {
    isTauri.mockReturnValue(true);
    // The apps' own words carry the whole address, with the key in it.
    pluginFetch.mockRejectedValue("error sending request for url (https://flaky.example.com/user?apikey=secret)");
    const { appFetch } = await loadHttp();

    const failure = await appFetch("https://flaky.example.com/user?apikey=secret").catch((error: Error) => error);
    expect((failure as Error).message).toBe("flaky.example.com could not be reached. Check your connection.");

    expect(pluginFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("has words for something that is no address", async () => {
    isTauri.mockReturnValue(true);
    const { appFetch } = await loadHttp();
    pluginFetch.mockRejectedValue("invalid url");
    await expect(appFetch("my jackett")).rejects.toThrow("The address could not be reached. Check your connection.");
  });

  it("says when the app may not open an address, and leaves a stopped request alone", async () => {
    isTauri.mockReturnValue(true);
    const { appFetch } = await loadHttp();
    pluginFetch.mockRejectedValue("url not allowed on the configured scope: http://127.0.0.1:9117/api");
    await expect(appFetch("http://127.0.0.1:9117/api")).rejects.toThrow(
      "This app is not allowed to open 127.0.0.1:9117.",
    );
    const stopped = new Error("Request cancelled");
    pluginFetch.mockRejectedValue(stopped);
    await expect(appFetch("https://slow.example.com")).rejects.toBe(stopped);
  });

  it("asks the app to open a source on its own port, once and before the request", async () => {
    isTauri.mockReturnValue(true);
    const order: string[] = [];
    invoke.mockImplementation(async () => { order.push("allow"); });
    pluginFetch.mockImplementation(async () => { order.push("request"); return fakeResponse(200, "ok"); });
    const { appFetch, rememberOwnAddress } = await loadHttp();
    rememberOwnAddress(" http://127.0.0.1:9117/jackett ");
    rememberOwnAddress("https://torrentio.strem.fun");
    rememberOwnAddress("half typed");

    await appFetch("https://torrentio.strem.fun/manifest.json");
    await Promise.all([appFetch("http://127.0.0.1:9117/api"), appFetch("http://127.0.0.1:9117/dl")]);
    // Nobody entered this one, so nothing is asked for.
    await appFetch("http://127.0.0.1:9696/api");

    expect(invoke.mock.calls).toEqual([["allow_own_address", { address: "http://127.0.0.1:9117" }]]);
    expect(order).toEqual(["request", "allow", "request", "request", "request"]);
  });

  it("asks again after a refusal and leaves browsers alone", async () => {
    isTauri.mockReturnValue(true);
    invoke.mockRejectedValue(new Error("not allowed"));
    pluginFetch.mockResolvedValue(fakeResponse(200, "ok"));
    const { appFetch, rememberOwnAddress } = await loadHttp();
    rememberOwnAddress("http://nas.local:11434");
    await appFetch("http://nas.local:11434/api/tags");
    await appFetch("http://nas.local:11434/api/tags");
    expect(invoke).toHaveBeenCalledTimes(2);

    isTauri.mockReturnValue(false);
    globalFetch.mockResolvedValue(fakeResponse(200, "ok"));
    await appFetch("http://nas.local:11434/api/tags");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("falls back to global fetch only when the native transport import fails", async () => {
    isTauri.mockReturnValue(true);
    globalFetch.mockResolvedValue(fakeResponse(200, "browser fallback"));
    vi.doMock("@tauri-apps/plugin-http", () => {
      throw new Error("plugin module unavailable");
    });
    try {
      const { appFetch } = await loadHttp();
      const response = await appFetch("https://fallback.example.com");

      expect(pluginFetch).not.toHaveBeenCalled();
      expect(globalFetch).toHaveBeenCalledTimes(1);
      await expect(response.text()).resolves.toBe("browser fallback");
    } finally {
      vi.doMock("@tauri-apps/plugin-http", () => ({
        fetch: (...args: unknown[]) => pluginFetch(...args),
      }));
    }
  });
});

describe("appFetch - isTauri gating", () => {
  it("evaluates isTauri() on every call (re-checks environment)", async () => {
    globalFetch.mockResolvedValue(fakeResponse(200, "a"));
    const { appFetch } = await loadHttp();

    await appFetch("https://1.example.com");
    await appFetch("https://2.example.com");

    expect(isTauri).toHaveBeenCalledTimes(2);
  });

  it("can switch from browser path to Tauri path between calls", async () => {
    pluginFetch.mockResolvedValue(fakeResponse(200, "native"));
    globalFetch.mockResolvedValue(fakeResponse(200, "browser"));
    const { appFetch } = await loadHttp();

    isTauri.mockReturnValue(false);
    const first = await appFetch("https://x.example.com");
    expect(await first.text()).toBe("browser");

    isTauri.mockReturnValue(true);
    const second = await appFetch("https://y.example.com");
    expect(await second.text()).toBe("native");

    expect(globalFetch).toHaveBeenCalledTimes(1);
    expect(pluginFetch).toHaveBeenCalledTimes(1);
  });
});
