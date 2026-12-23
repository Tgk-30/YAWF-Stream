// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  readStoredItem,
  SERVER_FOLLOW_STORAGE_KEY,
  SERVER_URL_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  writeStoredItem,
} from "./storageKeys";

const PRE_RENAME = {
  settings: "debridstreamer.settings.v1",
  url: "debridstreamer.server.url",
  follow: "debridstreamer.server.follow",
};

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("storageKeys", () => {
  it("uses YAWF Stream key names", () => {
    expect(SETTINGS_STORAGE_KEY).toBe("yawf-stream.settings.v1");
    expect(SERVER_URL_STORAGE_KEY).toBe("yawf-stream.server.url");
    expect(SERVER_FOLLOW_STORAGE_KEY).toBe("yawf-stream.server.follow");
  });

  it("moves a value saved before the rename to the current key on first read", () => {
    localStorage.setItem(PRE_RENAME.settings, '{"theme":"light"}');

    expect(readStoredItem(SETTINGS_STORAGE_KEY)).toBe('{"theme":"light"}');
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBe('{"theme":"light"}');
    expect(localStorage.getItem(PRE_RENAME.settings)).toBeNull();
    expect(readStoredItem(SETTINGS_STORAGE_KEY)).toBe('{"theme":"light"}');
  });

  it("prefers the current key over a stale pre-rename copy", () => {
    localStorage.setItem(SERVER_URL_STORAGE_KEY, "https://new.example");
    localStorage.setItem(PRE_RENAME.url, "https://old.example");

    expect(readStoredItem(SERVER_URL_STORAGE_KEY)).toBe("https://new.example");
  });

  it("returns null when neither key holds a value", () => {
    expect(readStoredItem(SERVER_FOLLOW_STORAGE_KEY)).toBeNull();
  });

  it("still returns the old value when the store refuses the copy", () => {
    localStorage.setItem(PRE_RENAME.follow, "1");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    expect(readStoredItem(SERVER_FOLLOW_STORAGE_KEY)).toBe("1");
    expect(localStorage.getItem(PRE_RENAME.follow)).toBe("1");
  });

  it("writes the current key and drops the pre-rename copy", () => {
    localStorage.setItem(PRE_RENAME.url, "https://old.example");

    writeStoredItem(SERVER_URL_STORAGE_KEY, "https://new.example");

    expect(localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBe("https://new.example");
    expect(localStorage.getItem(PRE_RENAME.url)).toBeNull();
  });

  it("removes both keys so a cleared value cannot come back", () => {
    localStorage.setItem(SERVER_URL_STORAGE_KEY, "https://new.example");
    localStorage.setItem(PRE_RENAME.url, "https://old.example");

    writeStoredItem(SERVER_URL_STORAGE_KEY, null);

    expect(readStoredItem(SERVER_URL_STORAGE_KEY)).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});
