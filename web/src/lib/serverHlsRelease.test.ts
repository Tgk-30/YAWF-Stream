// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeServerHlsWithPage } from "./serverHlsRelease";

const target = `${window.location.origin}/api/stream/film1/480p.m3u8?generation=transcode-a1`;
const release = `${window.location.origin}/api/stream/film1/transcode/release`;

describe("closeServerHlsWithPage", () => {
  const fetcher = vi.fn(async () => new Response('{"ok":true}'));
  const post = vi.fn();
  const worker = (controller: unknown) =>
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller } });

  beforeEach(() => {
    vi.stubGlobal("fetch", fetcher);
    document.cookie = "ds_csrf=token-1";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    Reflect.deleteProperty(navigator, "serviceWorker");
    document.cookie = "ds_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
  });

  it("hands the request to the offline worker, which outlives the page", () => {
    worker({ postMessage: post });
    closeServerHlsWithPage(target);
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "yawf:stop-converting", url: release, generation: "transcode-a1", csrf: "token-1",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends it from the page when no worker is in charge, as over plain http", () => {
    worker(null);
    closeServerHlsWithPage(target);
    expect(post).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(release, expect.objectContaining({ method: "POST", keepalive: true }));
  });

  it("asks nobody about an address that isn't this server's stream", () => {
    worker({ postMessage: post });
    closeServerHlsWithPage("https://elsewhere.example/api/stream/film1/480p.m3u8?generation=transcode-a1");
    expect(post).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
