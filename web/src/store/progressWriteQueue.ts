import type { MediaPreview } from "../models/media";
import { hasResumePoint, type PlaybackPrefs, type WatchHistoryRecord } from "../storage/models";
import type { WatchHistoryUpsert } from "../storage/types";
import { SERVER_RETURNED_EVENT } from "../lib/serverFetch";

/** Serial, coalescing, best-effort persistence for frequently sampled progress. */
export interface ProgressWriteJob {
  store: object;
  generation: number;
  mediaId: string;
  episodeId: string | null;
  snapshot?: unknown;
  mergeSnapshot?: (previous: unknown, next: unknown) => unknown;
  write: (signal: AbortSignal, snapshot?: unknown) => Promise<unknown>;
  /** Whether what is stored by now counts more. Asked before a late send only.
   * `storedBefore`: a place of this title was stored earlier on. */
  superseded?: (
    signal: AbortSignal,
    snapshot: unknown,
    storedBefore: boolean,
  ) => Promise<boolean>;
  late?: boolean;
}

const MAX_PENDING_PROGRESS_WRITES = 64;
const PROFILE_PROGRESS_DRAIN_TIMEOUT_MS = 12_000;
const PROGRESS_HISTORY_TIMEOUT_MS = 10_000;

/** Timeout/abort wrapper kept in the lazily loaded progress-only chunk. */
async function withProgressWriteTimeout<T>(
  signal: AbortSignal,
  write: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (signal.aborted) {
    throw new DOMException("Progress write cancelled", "AbortError");
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let rejectCancelled: ((reason: Error) => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancelled = reject;
  });
  const onAbort = () => rejectCancelled?.(
    new DOMException("Progress write cancelled", "AbortError"),
  );
  signal.addEventListener("abort", onAbort, { once: true });
  const expired = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error("Progress write timed out."));
    }, PROGRESS_HISTORY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([write(controller.signal), expired, cancelled]);
  } finally {
    if (timeout != null) clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    signal.removeEventListener("abort", onAbort);
  }
}

export class ProgressWriteQueue {
  private readonly storeIds = new WeakMap<object, number>();
  private nextStoreId = 1;
  private readonly pending = new Map<string, ProgressWriteJob>();
  /** The newest place per title that could not be stored. Sent once more when
   * the server is back, so a film closed while it was away opens where it was. */
  private readonly unsaved = new Map<string, ProgressWriteJob>();
  /** The titles a place was stored of. */
  private readonly stored = new Map<string, true>();
  private active: { job: ProgressWriteJob; controller: AbortController } | null = null;
  private draining: Promise<void> | null = null;

  /** `onSavedLate` runs once places are stored that had to wait for the server. */
  constructor(private readonly onSavedLate?: () => void) {}

  recordResume(
    store: {
      recordHistory(entry: WatchHistoryUpsert, signal?: AbortSignal): Promise<unknown>;
      getResume?(mediaId: string, episodeId?: string | null): Promise<WatchHistoryRecord | null>;
    },
    generation: number,
    remote: boolean,
    item: MediaPreview,
    progressSeconds: number,
    durationSeconds: number | null,
    episodeId?: string | null,
    prefs?: PlaybackPrefs,
  ): void {
    const completed =
      durationSeconds != null &&
      durationSeconds > 0 &&
      progressSeconds / durationSeconds >= 0.95;
    // `recordHistory()` is intentionally convenient for interactive history
    // mutations because it reads the refreshed list back. Playback progress
    // is different: doing that every five seconds deserializes all history
    // rows and changes the provider context for the entire app. The storage
    // upsert already preserves omitted player prefs, so persist directly and
    // refresh once at the playback-session boundary or when History opens.
    const entry = {
      mediaId: item.id,
      episodeId: episodeId ?? null,
      progressSeconds,
      durationSeconds,
      completed,
      // When this place was reached, which can be long before it is stored.
      lastWatched: new Date().toISOString(),
      preview: item,
      preferredAudioId: prefs?.preferredAudioId,
      preferredAudioLang: prefs?.preferredAudioLang,
      preferredSubId: prefs?.preferredSubId,
      playbackSpeed: prefs?.playbackSpeed,
      subtitleDelay: prefs?.subtitleDelay,
      subtitlePosition: prefs?.subtitlePosition,
    };
    const mergePendingEntries = (previous: unknown, next: unknown) => {
      const older = previous as typeof entry;
      const newer = next as typeof entry;
      return {
        ...older,
        ...newer,
        preferredAudioId: newer.preferredAudioId === undefined
          ? older.preferredAudioId : newer.preferredAudioId,
        preferredAudioLang: newer.preferredAudioLang === undefined
          ? older.preferredAudioLang : newer.preferredAudioLang,
        preferredSubId: newer.preferredSubId === undefined
          ? older.preferredSubId : newer.preferredSubId,
        playbackSpeed: newer.playbackSpeed === undefined
          ? older.playbackSpeed : newer.playbackSpeed,
        subtitleDelay: newer.subtitleDelay === undefined
          ? older.subtitleDelay : newer.subtitleDelay,
        subtitlePosition: newer.subtitlePosition === undefined
          ? older.subtitlePosition : newer.subtitlePosition,
      };
    };
    this.enqueue({
      store,
      generation,
      mediaId: item.id,
      episodeId: episodeId ?? null,
      snapshot: entry,
      mergeSnapshot: mergePendingEntries,
      write: (signal, snapshot) => remote
        ? withProgressWriteTimeout(signal, (writeSignal) =>
            store.recordHistory(snapshot as typeof entry, writeSignal),
          )
        : store.recordHistory(snapshot as typeof entry),
      superseded: (signal, snapshot, storedBefore) => withProgressWriteTimeout(signal, async () => {
        const late = snapshot as typeof entry;
        const stored = await store.getResume?.(late.mediaId, late.episodeId);
        if (stored === undefined) return false;
        // It was there and is gone: someone took the title out of the history.
        if (stored === null) return storedBefore;
        if (Date.parse(stored.lastWatched) > Date.parse(late.lastWatched)) return true;
        // "Mark watched" keeps the time and the place, so only the flag tells.
        return stored.completed && !late.completed && hasResumePoint(stored);
      }),
    });
  }

  enqueue(job: ProgressWriteJob): void {
    const storeId = this.storeId(job.store);
    const key = JSON.stringify([storeId, job.generation, job.mediaId, job.episodeId]);
    // Moving an overwritten key to the end preserves the ordering of the
    // latest snapshots while ensuring only one pending snapshot per identity.
    const previous = this.pending.get(key) ?? this.unsaved.get(key);
    this.unsaved.delete(key);
    const nextJob = previous != null && job.mergeSnapshot != null
      ? {
          ...job,
          snapshot: job.mergeSnapshot(previous.snapshot, job.snapshot),
        }
      : job;
    this.pending.delete(key);
    this.pending.set(key, nextJob);
    this.trim(this.pending);
    this.kick();
  }

  private trim(jobs: Map<string, unknown>): void {
    while (jobs.size > MAX_PENDING_PROGRESS_WRITES) {
      const oldest = jobs.keys().next().value as string | undefined;
      if (oldest == null) break;
      jobs.delete(oldest);
    }
  }

  private keepUnsaved(key: string, job: ProgressWriteJob): void {
    const newer = this.pending.get(key);
    if (newer != null) {
      if (newer.mergeSnapshot != null) {
        newer.snapshot = newer.mergeSnapshot(job.snapshot, newer.snapshot);
      }
      return;
    }
    if (this.unsaved.size === 0 && typeof window !== "undefined") {
      window.addEventListener(SERVER_RETURNED_EVENT, this.sendUnsaved, { once: true });
    }
    this.unsaved.set(key, job);
    this.trim(this.unsaved);
  }

  private readonly sendUnsaved = (): void => {
    const jobs = [...this.unsaved];
    this.unsaved.clear();
    if (jobs.length === 0) return;
    // Another device, or "Mark watched" on this one, may have been here since.
    for (const [key, job] of jobs) this.pending.set(key, { ...job, late: true });
    this.kick();
    void this.flush().then(() => this.onSavedLate?.());
  };

  cancelGeneration(generation: number): void {
    for (const [key, job] of this.pending) {
      if (job.generation === generation) this.pending.delete(key);
    }
    for (const [key, job] of this.unsaved) {
      if (job.generation === generation) this.unsaved.delete(key);
    }
    if (this.active?.job.generation === generation) this.active.controller.abort();
  }

  async flush(): Promise<void> {
    while (this.draining != null || this.pending.size > 0) {
      this.kick();
      const current = this.draining;
      if (current != null) await current;
    }
  }

  /** The profile owner must block admissions before awaiting this barrier. */
  async drainGeneration(generation: number): Promise<void> {
    if (await this.flushWithin() === false) {
      // A stuck old-profile request must not hold account switching forever or
      // dispatch its pending closure after the cookie changes. Remote progress
      // writes have their own shorter aborting deadline.
      this.cancelGeneration(generation);
      await this.flush();
    }
  }

  /** Bound the wait only; drainGeneration owns cancellation and final settlement. */
  async flushWithin(): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.flush().then(() => true),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), PROFILE_PROGRESS_DRAIN_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timeout != null) clearTimeout(timeout);
    }
  }

  private storeId(store: object): number {
    let id = this.storeIds.get(store);
    if (id == null) {
      id = this.nextStoreId++;
      this.storeIds.set(store, id);
    }
    return id;
  }

  private kick(): void {
    if (this.draining != null || this.pending.size === 0) return;
    const task = this.drain();
    this.draining = task;
    void task.finally(() => {
      if (this.draining === task) this.draining = null;
      if (this.pending.size > 0) this.kick();
    });
  }

  private async drain(): Promise<void> {
    while (this.pending.size > 0) {
      const first = this.pending.entries().next().value as [string, ProgressWriteJob] | undefined;
      if (first == null) return;
      const [key, job] = first;
      this.pending.delete(key);
      const controller = new AbortController();
      this.active = { job, controller };
      try {
        if (
          job.late &&
          await job.superseded?.(controller.signal, job.snapshot, this.stored.has(key))
        ) continue;
        await job.write(controller.signal, job.snapshot);
        this.stored.delete(key);
        this.stored.set(key, true);
        this.trim(this.stored);
      } catch {
        // Best-effort: later snapshots continue through the queue, and the
        // newest one of a title waits for the server unless it was cancelled.
        if (!controller.signal.aborted) this.keepUnsaved(key, job);
      } finally {
        if (this.active?.job === job) this.active = null;
      }
    }
  }
}

/** Passed by the lazy player screen; each provider creates its own queue. */
export function createProgressWriteQueue(onSavedLate?: () => void): ProgressWriteQueue {
  return new ProgressWriteQueue(onSavedLate);
}
