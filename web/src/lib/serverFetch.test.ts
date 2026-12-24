// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_REQUEST_FAILED_EVENT, serverFetch } from "./serverFetch";

describe("serverFetch", () => {
  const failed = vi.fn();
  afterEach(() => {
    window.removeEventListener(SERVER_REQUEST_FAILED_EVENT, failed);
    failed.mockReset();
    vi.restoreAllMocks();
  });

  it("says a server that is away in plain words and reports it", async () => {
    window.addEventListener(SERVER_REQUEST_FAILED_EVENT, failed);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(serverFetch("https://server.example/api/x", {})).rejects.toThrow(
      "The server could not be reached.",
    );
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("reports a proxy that has no server behind it, and still returns the answer", async () => {
    window.addEventListener(SERVER_REQUEST_FAILED_EVENT, failed);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 502 }));
    expect((await serverFetch("https://server.example/api/x", {})).status).toBe(502);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("leaves a cancelled request and an ordinary refusal alone", async () => {
    window.addEventListener(SERVER_REQUEST_FAILED_EVENT, failed);
    const aborted = new DOMException("aborted", "AbortError");
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(aborted)
      .mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(serverFetch("https://server.example/api/x", {})).rejects.toBe(aborted);
    expect((await serverFetch("https://server.example/api/x", {})).status).toBe(404);
    expect(failed).not.toHaveBeenCalled();
  });
});
