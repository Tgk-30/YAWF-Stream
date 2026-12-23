// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const shell = vi.hoisted(() => ({ tauri: false, kind: "mac", android: false }));
vi.mock("../lib/tauri", () => ({ isTauri: () => shell.tauri }));
vi.mock("../lib/platform", () => ({ deviceKind: () => shell.kind }));
vi.mock("../lib/androidExternalPlayer", () => ({ isAndroidAppUiContext: () => shell.android }));
const saveToDownloads = vi.hoisted(() => vi.fn<(name: string, text: string) => Promise<void>>());
vi.mock("../lib/saveToDownloads", () => ({ saveToDownloads }));

import { useSaveFile, type SaveResult } from "./useSaveFile";

function Page({ onResult }: { onResult: (result: SaveResult) => void }) {
  const [save, dialog] = useSaveFile();
  return (
    <>
      <button onClick={() => void save("my data", "notes.json", "application/json").then(onResult)}>
        Export
      </button>
      {dialog}
    </>
  );
}

function open() {
  const onResult = vi.fn();
  render(<Page onResult={onResult} />);
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  return onResult;
}

beforeEach(() => {
  saveToDownloads.mockReset().mockRejectedValue(new Error("This app can't save files."));
});

afterEach(() => {
  Object.assign(shell, { tauri: false, kind: "mac", android: false });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useSaveFile", () => {
  it.each([
    ["a browser on a Mac", { tauri: false, kind: "mac" }],
    ["the Windows app", { tauri: true, kind: "windows" }],
  ])("downloads the file in %s", async (_name, state) => {
    Object.assign(shell, state);
    URL.createObjectURL = vi.fn(() => "blob:notes");
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });

    const onResult = open();
    await waitFor(() => expect(onResult).toHaveBeenCalledWith("saved"));
    expect(names).toEqual(["notes.json"]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:notes");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(saveToDownloads).not.toHaveBeenCalled();
  });

  it.each([
    ["the Mac app", { tauri: true, kind: "mac" }],
    ["the Android app", { tauri: false, kind: "android", android: true }],
  ])("has %s put the file in Downloads", async (_name, state) => {
    Object.assign(shell, state);
    saveToDownloads.mockResolvedValue();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    const onResult = open();
    await waitFor(() => expect(onResult).toHaveBeenCalledWith("in Downloads"));
    expect(saveToDownloads).toHaveBeenCalledWith("notes.json", "my data");
    expect(click).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // Both drop downloads silently, so claiming one happened loses the data.
  it.each([
    ["the Mac app", { tauri: true, kind: "mac" }],
    ["the Android app", { tauri: false, kind: "android", android: true }],
  ])("offers the text to copy when %s can't save it", async (_name, state) => {
    Object.assign(shell, state);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));

    const onResult = open();
    expect(await screen.findByLabelText("Text to copy")).toHaveValue("my data");
    expect(screen.getByText("notes.json")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith("copied"));
    expect(writeText).toHaveBeenCalledWith("my data");
    expect(click).not.toHaveBeenCalled();
  });

  it("says nothing was kept when the window is closed, and stays open when copying fails", async () => {
    Object.assign(shell, { tauri: true });
    const writeText = vi.fn(async () => {
      throw new Error("refused");
    });
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));

    const onResult = open();
    fireEvent.click(await screen.findByRole("button", { name: "Copy text" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("copy it by hand");
    expect(onResult).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(onResult).toHaveBeenCalledWith("none"));
  });
});
