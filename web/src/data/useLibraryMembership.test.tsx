// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { MediaPreview } from "../models/media";

const store = vi.hoisted(() => ({
  listLibrary: vi.fn(),
  addToLibrary: vi.fn(),
  removeFromLibrary: vi.fn(),
}));
vi.mock("../storage", () => ({ getStore: () => store }));

import { useLibraryMembership } from "./useLibraryMembership";

const film: MediaPreview = { id: "m1", type: "movie", title: "Quiet Harbor", year: 2024 };
const show: MediaPreview = { id: "s1", type: "series", title: "Signal Lines", year: 2025 };

function entry(id: string, mediaId: string, folderId: string) {
  return { id, mediaId, folderId, listType: "favorites" };
}

let saved: ReturnType<typeof entry>[] = [];

beforeEach(() => {
  saved = [];
  store.listLibrary.mockReset().mockImplementation(async () => [...saved]);
  store.addToLibrary.mockReset().mockImplementation(async (upsert) => {
    const row = entry(`entry-${saved.length + 1}`, upsert.mediaId, "system-favorites");
    saved.push(row);
    return row;
  });
  store.removeFromLibrary.mockReset().mockImplementation(async (id) => {
    saved = saved.filter((row) => row.id !== id);
  });
});

describe("useLibraryMembership", () => {
  it("saves a title to Library's top level, then shows it saved", async () => {
    const { result } = renderHook(() => useLibraryMembership(film));
    expect(result.current.inLibrary).toBeNull();
    await waitFor(() => expect(result.current.inLibrary).toBe(false));
    act(() => result.current.toggle());
    await waitFor(() => expect(result.current.inLibrary).toBe(true));
    expect(store.addToLibrary).toHaveBeenCalledExactlyOnceWith({
      mediaId: "m1",
      listType: "favorites",
      folderId: null,
      preview: film,
    });
    expect(store.listLibrary).toHaveBeenCalledWith("favorites");
  });

  it("removes every saved copy, including ones in folders", async () => {
    saved = [entry("a", "m1", "system-favorites"), entry("b", "m1", "folder-1"), entry("c", "x", "folder-1")];
    const { result } = renderHook(() => useLibraryMembership(film));
    await waitFor(() => expect(result.current.inLibrary).toBe(true));
    act(() => result.current.toggle());
    await waitFor(() => expect(result.current.inLibrary).toBe(false));
    expect(store.removeFromLibrary.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    expect(saved.map((row) => row.id)).toEqual(["c"]);
  });

  it("does nothing before it knows, and ignores a second tap while saving", async () => {
    let release: () => void = () => {};
    store.listLibrary.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve([]);
    }));
    const { result } = renderHook(() => useLibraryMembership(film));
    act(() => result.current.toggle());
    expect(store.addToLibrary).not.toHaveBeenCalled();
    await waitFor(() => expect(store.listLibrary).toHaveBeenCalled());
    release();
    await waitFor(() => expect(result.current.inLibrary).toBe(false));
    act(() => {
      result.current.toggle();
      result.current.toggle();
    });
    expect(result.current.pending).toBe(true);
    await waitFor(() => expect(result.current.inLibrary).toBe(true));
    expect(store.addToLibrary).toHaveBeenCalledTimes(1);
  });

  it("does not show one title's state on another", async () => {
    saved = [entry("a", "m1", "system-favorites")];
    const { result, rerender } = renderHook(({ item }) => useLibraryMembership(item), {
      initialProps: { item: film },
    });
    await waitFor(() => expect(result.current.inLibrary).toBe(true));
    // Opening another title: unknown until its own saved state loads.
    rerender({ item: show });
    expect(result.current.inLibrary).toBeNull();
    await waitFor(() => expect(result.current.inLibrary).toBe(false));
  });

  it("ignores a saved list that arrives after the title changed", async () => {
    saved = [entry("a", "m1", "system-favorites")];
    let releaseFilm: (rows: unknown[]) => void = () => {};
    store.listLibrary.mockImplementationOnce(() => new Promise((resolve) => {
      releaseFilm = resolve;
    }));
    const { result, rerender } = renderHook(({ item }) => useLibraryMembership(item), {
      initialProps: { item: film },
    });
    await waitFor(() => expect(store.listLibrary).toHaveBeenCalled());
    rerender({ item: show });
    await waitFor(() => expect(result.current.inLibrary).toBe(false));
    releaseFilm([...saved]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result.current.inLibrary).toBe(false);
  });

  it("stays unknown when the saved list cannot load", async () => {
    store.listLibrary.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useLibraryMembership(film));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result.current.inLibrary).toBeNull();

    store.listLibrary.mockResolvedValue([]);
    act(() => void window.dispatchEvent(new Event("yawf:server-returned")));
    await waitFor(() => expect(result.current.inLibrary).toBe(false));
  });
});
