import { afterEach, describe, expect, it, vi } from "vitest";
import { startAppWorker } from "./appWorker";

function workers() {
  const unregister = vi.fn(async () => true);
  return {
    unregister,
    register: vi.fn(async () => ({}) as ServiceWorkerRegistration),
    getRegistrations: vi.fn(async () => [{ unregister } as unknown as ServiceWorkerRegistration]),
  };
}

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Edg/159.0.0.0";

function openPage(href: string, runtime: Record<string, unknown>, userAgent = WINDOWS) {
  vi.stubGlobal("window", { ...runtime, location: new URL(href) });
  vi.stubGlobal("navigator", { userAgent });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startAppWorker", () => {
  it("leaves the desktop app's own pages without a worker, and removes an earlier one", async () => {
    openPage("http://tauri.localhost/", { __TAURI_INTERNALS__: {} });
    const container = workers();
    await startAppWorker(container);
    expect(container.register).not.toHaveBeenCalled();
    expect(container.unregister).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a browser", "https://films.example/", {}, WINDOWS],
    ["a server opened in the desktop app", "https://films.example/", { __TAURI_INTERNALS__: {} }, WINDOWS],
    [
      "the Android app",
      "http://tauri.localhost/",
      { __TAURI_INTERNALS__: {}, __YAWF_TAURI_ANDROID__: true, __YAWF_TAURI_MOBILE__: true },
      "Mozilla/5.0 (Linux; Android 16; wv) Chrome/159.0.0.0 Mobile",
    ],
  ])("keeps the app shell offline in %s", async (_name, href, runtime, userAgent) => {
    openPage(href, runtime, userAgent);
    const container = workers();
    await startAppWorker(container);
    expect(container.register).toHaveBeenCalledWith("/sw.js");
    expect(container.unregister).not.toHaveBeenCalled();
  });
});
