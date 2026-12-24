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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startAppWorker", () => {
  it("keeps the app shell offline in a browser", async () => {
    vi.stubGlobal("window", {});
    const container = workers();
    await startAppWorker(container);
    expect(container.register).toHaveBeenCalledWith("/sw.js");
    expect(container.unregister).not.toHaveBeenCalled();
  });

  it("leaves a packaged app without a worker, and removes an earlier one", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const container = workers();
    await startAppWorker(container);
    expect(container.register).not.toHaveBeenCalled();
    expect(container.unregister).toHaveBeenCalledTimes(1);
  });
});
