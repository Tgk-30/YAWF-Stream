import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { installGracefulShutdown } from "../src/shutdown.js";

function fixture(close = vi.fn(async () => {})) {
  const runtime = new EventEmitter() as EventEmitter & { exitCode?: number };
  const log = {
    info: vi.fn(),
    error: vi.fn(),
  };
  const remove = installGracefulShutdown(
    { close, log } as never,
    runtime,
  );
  return { close, log, remove, runtime };
}

describe("graceful server shutdown", () => {
  it("closes Fastify exactly once when a container stop sends SIGTERM", async () => {
    const subject = fixture();
    subject.runtime.emit("SIGTERM");
    subject.runtime.emit("SIGTERM");
    subject.runtime.emit("SIGINT");
    await vi.waitFor(() => expect(subject.close).toHaveBeenCalledTimes(1));
    expect(subject.log.info).toHaveBeenCalledWith(
      { signal: "SIGTERM" },
      "Graceful server shutdown started.",
    );
    subject.remove();
  });

  it("follows the app that hosts it once that app has gone, however it went", async () => {
    vi.useFakeTimers();
    try {
      const pipe = Object.assign(new EventEmitter(), { resume: vi.fn(), unref: vi.fn() });
      const close = vi.fn(async () => {});
      const forceExit = vi.fn();
      const log = { info: vi.fn(), error: vi.fn() };
      installGracefulShutdown({ close, log } as never, new EventEmitter() as never, pipe, forceExit);
      expect(pipe.resume, "an unread pipe never reports its end").toHaveBeenCalledTimes(1);
      expect(close).not.toHaveBeenCalled();
      pipe.emit("end");
      pipe.emit("close");
      await vi.advanceTimersByTimeAsync(0);
      expect(close).toHaveBeenCalledTimes(1);
      expect(forceExit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(forceExit, "a stalled close must not leave it running").toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sets a failing exit code when Fastify cannot close", async () => {
    const failure = new Error("close failed");
    const subject = fixture(vi.fn(async () => { throw failure; }));
    subject.runtime.emit("SIGINT");
    await vi.waitFor(() => expect(subject.runtime.exitCode).toBe(1));
    expect(subject.log.error).toHaveBeenCalledWith(
      { err: failure, signal: "SIGINT" },
      "Graceful server shutdown failed.",
    );
    subject.remove();
  });
});
