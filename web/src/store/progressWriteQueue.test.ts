// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { SERVER_RETURNED_EVENT } from "../lib/serverFetch";
import { ProgressWriteQueue } from "./progressWriteQueue";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("ProgressWriteQueue", () => {
  it("serializes writes and coalesces hundreds of ticks to the newest snapshot", async () => {
    const queue = new ProgressWriteQueue();
    const store = {};
    const first = deferred();
    const persisted: number[] = [];
    const write = (progress: number) => queue.enqueue({
      store,
      generation: 1,
      mediaId: "movie",
      episodeId: null,
      write: async () => {
        if (progress === 1) await first.promise;
        persisted.push(progress);
      },
    });

    write(1);
    for (let progress = 2; progress <= 500; progress += 1) write(progress);
    const flush = queue.flush();
    expect(persisted).toEqual([]);
    first.resolve();
    await flush;
    expect(persisted).toEqual([1, 500]);
  });

  it("isolates store/profile/media/episode keys and cancels old-profile work", async () => {
    const queue = new ProgressWriteQueue();
    const oldStore = {};
    const newStore = {};
    const oldDone = deferred();
    const oldSignal = vi.fn();
    const writes: string[] = [];
    queue.enqueue({
      store: oldStore, generation: 7, mediaId: "same", episodeId: "e1",
      write: (signal) => {
        signal.addEventListener("abort", oldSignal);
        return oldDone.promise;
      },
    });
    queue.enqueue({
      store: oldStore, generation: 7, mediaId: "same", episodeId: "e2",
      write: async () => { writes.push("old-pending"); },
    });
    queue.cancelGeneration(7);
    queue.enqueue({
      store: newStore, generation: 8, mediaId: "same", episodeId: "e1",
      write: async () => { writes.push("new"); },
    });
    expect(oldSignal).toHaveBeenCalledTimes(1);
    oldDone.resolve();
    await queue.flush();
    expect(writes).toEqual(["new"]);
  });

  it("continues after best-effort write rejection", async () => {
    const queue = new ProgressWriteQueue();
    const store = {};
    const writes: number[] = [];
    for (const progress of [1, 2]) {
      queue.enqueue({
        store, generation: 1, mediaId: "movie", episodeId: null,
        write: async () => {
          writes.push(progress);
          if (progress === 1) throw new Error("offline");
        },
      });
    }
    await queue.flush();
    expect(writes).toEqual([1, 2]);
  });

  it("stores the newest place once the server is back", async () => {
    const savedLate = vi.fn();
    const queue = new ProgressWriteQueue(savedLate);
    let away = true;
    const stored: unknown[] = [];
    const store = {
      recordHistory: async (entry: { mediaId: string; episodeId: string | null; progressSeconds: number }) => {
        if (away) throw new Error("The server could not be reached.");
        stored.push([entry.mediaId, entry.episodeId, entry.progressSeconds]);
      },
    };
    const report = (id: string, at: number, episode: string | null = null, generation = 1) =>
      queue.recordResume(store as never, generation, true, { id } as never, at, 300, episode);
    report("film", 18); await queue.flush();
    report("film", 75); await queue.flush();
    report("show", 12, "e2"); await queue.flush();
    report("someone-else", 40, null, 2); await queue.flush();
    queue.cancelGeneration(2);

    away = false;
    window.dispatchEvent(new Event(SERVER_RETURNED_EVENT));
    await vi.waitFor(() => expect(savedLate).toHaveBeenCalledTimes(1));
    expect(stored).toEqual([["film", null, 75], ["show", "e2", 12]]);

    window.dispatchEvent(new Event(SERVER_RETURNED_EVENT));
    await queue.flush();
    expect(stored).toHaveLength(2);
  });

  it("does not send a late place over something newer", async () => {
    const queue = new ProgressWriteQueue();
    let away = true;
    const stored: string[] = [];
    const rows: Record<string, string> = {};
    const store = {
      recordHistory: async (entry: { mediaId: string }) => {
        if (away) throw new Error("The server could not be reached.");
        stored.push(entry.mediaId);
      },
      getResume: async (id: string, episode: string | null) =>
        rows[`${id}/${episode ?? ""}`] == null ? null : { lastWatched: rows[`${id}/${episode ?? ""}`]! },
    };
    const report = (id: string, episode: string | null = null) =>
      queue.recordResume(store as never, 1, true, { id } as never, 1200, 6000, episode);
    report("finished-on-the-tv"); report("untouched"); report("older-elsewhere"); report("show", "e2");
    await queue.flush();
    rows["finished-on-the-tv/"] = new Date(Date.now() + 60_000).toISOString();
    rows["older-elsewhere/"] = new Date(Date.now() - 60_000).toISOString();
    rows["show/e1"] = new Date(Date.now() + 60_000).toISOString();
    away = false;
    window.dispatchEvent(new Event(SERVER_RETURNED_EVENT));
    await vi.waitFor(() => expect(stored).toHaveLength(3));
    await queue.flush();
    expect(stored).toEqual(["untouched", "older-elsewhere", "show"]);
  });

  it("does not undo a mark, or bring back a title that was taken out", async () => {
    const queue = new ProgressWriteQueue();
    let away = false;
    const stored: string[] = [];
    const rows: Record<string, object | null> = {};
    const store = {
      recordHistory: async (entry: { mediaId: string }) => {
        if (away) throw new Error("The server could not be reached.");
        stored.push(entry.mediaId);
      },
      getResume: async (id: string) => rows[id] ?? null,
    };
    const report = (id: string) =>
      queue.recordResume(store as never, 1, true, { id } as never, 1200, 6000);
    report("taken-out"); await queue.flush();
    away = true;
    for (const id of ["marked-watched", "taken-out", "seen-again", "first-time"]) report(id);
    await queue.flush();
    // "Mark watched" keeps the time and the place of the row it marks.
    const before = new Date(Date.now() - 60_000).toISOString();
    rows["marked-watched"] = { lastWatched: before, completed: true, progressSeconds: 900, durationSeconds: 6000 };
    rows["seen-again"] = { lastWatched: before, completed: true, progressSeconds: 5900, durationSeconds: 6000 };
    away = false;
    window.dispatchEvent(new Event(SERVER_RETURNED_EVENT));
    await vi.waitFor(() => expect(stored).toHaveLength(3));
    await queue.flush();
    expect(stored).toEqual(["taken-out", "seen-again", "first-time"]);
  });

  it("lets a later place win over one that was not stored", async () => {
    const queue = new ProgressWriteQueue();
    let away = true;
    const stored: number[] = [];
    const store = {
      recordHistory: async (entry: { progressSeconds: number }) => {
        if (away) throw new Error("The server could not be reached.");
        stored.push(entry.progressSeconds);
      },
    };
    const report = (at: number) =>
      queue.recordResume(store as never, 1, true, { id: "film" } as never, at, 300);
    report(75); await queue.flush();
    away = false;
    report(80); await queue.flush();
    window.dispatchEvent(new Event(SERVER_RETURNED_EVENT));
    await queue.flush();
    expect(stored).toEqual([80]);
  });

  it("clears the profile drain timer when all writes settle before the deadline", async () => {
    vi.useFakeTimers();
    try {
      const queue = new ProgressWriteQueue();
      const active = deferred();
      queue.enqueue({
        store: {}, generation: 1, mediaId: "movie", episodeId: null,
        write: () => active.promise,
      });
      const drain = queue.flushWithin();
      expect(vi.getTimerCount()).toBe(1);
      active.resolve();
      await expect(drain).resolves.toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the profile drain at 12 seconds without taking cancellation ownership", async () => {
    vi.useFakeTimers();
    try {
      const queue = new ProgressWriteQueue();
      const active = deferred();
      let signal!: AbortSignal;
      const pendingWrite = vi.fn(async () => {});
      queue.enqueue({
        store: {}, generation: 1, mediaId: "active", episodeId: null,
        write: (writeSignal) => {
          signal = writeSignal;
          return active.promise;
        },
      });
      queue.enqueue({
        store: {}, generation: 1, mediaId: "pending", episodeId: null,
        write: pendingWrite,
      });
      const settled = vi.fn();
      const drain = queue.flushWithin();
      void drain.then(settled);
      await vi.advanceTimersByTimeAsync(11_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(drain).resolves.toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(signal.aborted).toBe(false);
      expect(pendingWrite).not.toHaveBeenCalled();

      queue.cancelGeneration(1);
      expect(signal.aborted).toBe(true);
      active.resolve();
      await queue.flush();
      expect(pendingWrite).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drains the admitted generation without cancellation when writes settle in time", async () => {
    vi.useFakeTimers();
    try {
      const queue = new ProgressWriteQueue();
      const active = deferred();
      let signal!: AbortSignal;
      const pendingWrite = vi.fn(async () => {});
      queue.enqueue({
        store: {}, generation: 1, mediaId: "active", episodeId: null,
        write: (writeSignal) => {
          signal = writeSignal;
          return active.promise;
        },
      });
      queue.enqueue({
        store: {}, generation: 1, mediaId: "pending", episodeId: null,
        write: pendingWrite,
      });
      const settled = vi.fn();
      const drain = queue.drainGeneration(1);
      void drain.then(settled);
      await Promise.resolve();
      expect(settled).not.toHaveBeenCalled();
      expect(pendingWrite).not.toHaveBeenCalled();
      active.resolve();
      await drain;
      expect(signal.aborted).toBe(false);
      expect(pendingWrite).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels at the profile deadline but awaits active settlement before releasing the barrier", async () => {
    vi.useFakeTimers();
    try {
      const queue = new ProgressWriteQueue();
      const active = deferred();
      let signal!: AbortSignal;
      const pendingWrite = vi.fn(async () => {});
      queue.enqueue({
        store: {}, generation: 1, mediaId: "active", episodeId: null,
        write: (writeSignal) => {
          signal = writeSignal;
          return active.promise;
        },
      });
      queue.enqueue({
        store: {}, generation: 1, mediaId: "pending", episodeId: null,
        write: pendingWrite,
      });
      const settled = vi.fn();
      const drain = queue.drainGeneration(1);
      void drain.then(settled);
      await vi.advanceTimersByTimeAsync(11_999);
      expect(signal.aborted).toBe(false);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      expect(settled).not.toHaveBeenCalled();
      expect(pendingWrite).not.toHaveBeenCalled();

      active.resolve();
      await drain;
      expect(settled).toHaveBeenCalledTimes(1);
      expect(pendingWrite).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds both pending distinct identities and concurrent writes", async () => {
    const queue = new ProgressWriteQueue();
    const store = {};
    const first = deferred();
    let active = 0;
    let maxActive = 0;
    const written: string[] = [];
    for (let index = 0; index < 500; index += 1) {
      queue.enqueue({
        store, generation: 1, mediaId: `movie-${index}`, episodeId: null,
        write: async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          if (index === 0) await first.promise;
          written.push(`movie-${index}`);
          active -= 1;
        },
      });
    }
    const flush = queue.flush();
    first.resolve();
    await flush;
    expect(maxActive).toBe(1);
    expect(written.length).toBeLessThanOrEqual(65);
    expect(written.at(-1)).toBe("movie-499");
  });
});
