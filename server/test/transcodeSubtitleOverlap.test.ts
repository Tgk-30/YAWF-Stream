import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { realTranscoder } from "../src/transcode.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

function subprocess() {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
  spawn.mockReturnValue(child);
  return child;
}

afterEach(() => {
  vi.useRealTimers();
  spawn.mockReset();
});

it("reads the first subtitle track before the seek point on the source clock", async () => {
  const child = subprocess();
  const result = realTranscoder.readSubtitleOverlap?.("https://fixture.invalid/video", 240);
  const argv = spawn.mock.calls[0]![1] as string[];
  expect(argv).toContain("-copyts");
  expect(argv.slice(argv.indexOf("-ss"), argv.indexOf("-ss") + 2)).toEqual(["-ss", "230"]);
  expect(argv.slice(argv.indexOf("-to"), argv.indexOf("-to") + 2)).toEqual(["-to", "241"]);
  expect(argv.slice(argv.indexOf("-map"), argv.indexOf("-map") + 2)).toEqual(["-map", "0:s:0"]);
  const bytes = Buffer.from("WEBVTT\n\n03:59.800 --> 04:06.000\nAprès\n\n04:00.900 --> 04:02.000\nLater\n");
  const split = bytes.indexOf(0xc3) + 1;
  child.stdout.emit("data", bytes.subarray(0, split));
  child.stdout.emit("data", bytes.subarray(split));
  child.emit("close", 0);
  await expect(result).resolves.toEqual([
    { start: 239_800, end: 246_000, block: "03:59.800 --> 04:06.000\nAprès" },
    { start: 240_900, end: 242_000, block: "04:00.900 --> 04:02.000\nLater" },
  ]);
});

it("does not scan from the start of the title", async () => {
  await expect(realTranscoder.readSubtitleOverlap?.("https://fixture.invalid/video", 0)).resolves.toEqual([]);
  expect(spawn).not.toHaveBeenCalled();
});

it.each(["timeout", "abort", "oversize", "failure"] as const)(
  "returns nothing after a %s and waits for the child to close",
  async (mode) => {
    vi.useFakeTimers();
    const child = subprocess();
    const controller = new AbortController();
    const result = realTranscoder.readSubtitleOverlap?.("https://fixture.invalid/video", 240, {
      signal: controller.signal,
    });
    const settled = vi.fn();
    void result?.then(settled);
    child.stdout.emit("data", Buffer.from("WEBVTT\n\n03:59.800 --> 04:06.000\nCue\n"));
    if (mode === "timeout") await vi.advanceTimersByTimeAsync(1_500);
    if (mode === "abort") controller.abort();
    if (mode === "oversize") child.stdout.emit("data", Buffer.alloc(256 * 1024 + 1));
    if (mode !== "failure") {
      expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).not.toHaveBeenCalled();
    }
    child.emit("close", mode === "failure" ? 1 : null);
    await expect(result).resolves.toEqual([]);
  },
);
