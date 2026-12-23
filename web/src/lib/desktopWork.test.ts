import { beforeEach, describe, expect, it, vi } from "vitest";

const status = vi.fn();
const listDownloads = vi.fn();
let serverMode = false;
vi.mock("./tauri", () => ({ desktopServerStatus: () => status() }));
vi.mock("./serverMode", () => ({ isServerMode: () => serverMode }));
vi.mock("../storage", () => ({ getStore: () => ({ listDownloads }) }));

import { isDesktopWorking } from "./desktopWork";

beforeEach(() => {
  serverMode = false;
  status.mockReset().mockResolvedValue({ running: false });
  listDownloads.mockReset().mockResolvedValue([{ status: "completed" }, { status: "paused" }]);
});

describe("isDesktopWorking", () => {
  it("is quiet with nothing hosted and nothing being saved", async () => {
    await expect(isDesktopWorking()).resolves.toBe(false);
  });

  it("counts hosting, also while it is still starting", async () => {
    status.mockResolvedValue({ running: true });
    await expect(isDesktopWorking()).resolves.toBe(true);
    status.mockResolvedValue({ running: false, starting: true });
    await expect(isDesktopWorking()).resolves.toBe(true);
  });

  it("counts a film that is being downloaded or converted", async () => {
    listDownloads.mockResolvedValue([{ status: "completed" }, { status: "optimizing" }]);
    await expect(isDesktopWorking()).resolves.toBe(true);
  });

  it("does not block updates for good when it cannot tell", async () => {
    status.mockRejectedValue(new Error("no"));
    listDownloads.mockRejectedValue(new Error("no"));
    await expect(isDesktopWorking()).resolves.toBe(false);
  });
});
