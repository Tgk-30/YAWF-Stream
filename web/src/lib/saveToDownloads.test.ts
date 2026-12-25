// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ desktop: false, kind: "mac" }));
const invoke = vi.hoisted(() => vi.fn(async (_command: string, _args: unknown) => "notes.json"));
vi.mock("./tauri", () => ({ isDesktopTauri: () => shell.desktop }));
vi.mock("./platform", () => ({ deviceKind: () => shell.kind }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { saveToDownloads } from "./saveToDownloads";

type Listener = (event: { data?: unknown }) => void;

/** The Android app's side of the bridge. */
function androidApp(answer: (requestId: string) => unknown) {
  const listeners = new Set<Listener>();
  const postMessage = vi.fn((message: string) => {
    const reply = answer(JSON.parse(message).requestId);
    if (reply !== undefined) listeners.forEach((listener) => listener({ data: reply }));
  });
  vi.stubGlobal("__YAWF_SAVE_FILE__", {
    postMessage,
    addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
  });
  return { postMessage, listeners };
}

afterEach(() => {
  Object.assign(shell, { desktop: false, kind: "mac" });
  invoke.mockClear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("saveToDownloads", () => {
  it("asks the Mac app", async () => {
    shell.desktop = true;
    await saveToDownloads("notes.json", "my data");
    expect(invoke).toHaveBeenCalledWith("save_to_downloads", { name: "notes.json", text: "my data" });
  });

  it.each([
    ["an app that is too old or was refused", { desktop: true, kind: "mac" }],
    ["a page with no app around it", { desktop: false, kind: "mac" }],
  ])("fails in %s", async (_what, state) => {
    Object.assign(shell, state);
    invoke.mockRejectedValueOnce("save_to_downloads not allowed");
    await expect(saveToDownloads("notes.json", "my data")).rejects.toBeTruthy();
    invoke.mockReset().mockResolvedValue("notes.json");
  });

  it("asks the Android app and waits for its own answer", async () => {
    const app = androidApp((requestId) => JSON.stringify({ requestId, saved: true }));
    app.listeners.add(() => {});
    await saveToDownloads("notes.json", "my data");
    const sent = JSON.parse(app.postMessage.mock.calls[0][0]);
    expect(sent).toEqual({ requestId: expect.stringMatching(/^[a-f0-9]{32}$/), name: "notes.json", text: "my data" });
    expect(app.listeners.size).toBe(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ["the app says no", (requestId: string) => JSON.stringify({ requestId, saved: false })],
    ["the app never answers", () => undefined],
    ["the answer is for another request", () => JSON.stringify({ requestId: "other", saved: true })],
    ["the answer is not readable", () => "nonsense"],
  ])("fails when %s", async (_what, answer) => {
    vi.useFakeTimers();
    const app = androidApp(answer);
    const result = saveToDownloads("notes.json", "my data").then(() => "saved", () => "failed");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await result).toBe("failed");
    expect(app.listeners.size).toBe(0);
  });
});
