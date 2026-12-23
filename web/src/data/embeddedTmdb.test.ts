import { afterEach, describe, expect, it } from "vitest";
import { embeddedTmdbKey } from "./embeddedTmdb";

// Mirror the build-time obfuscation in vite.config.ts so the test can stand in
// for the Vite `define` (which isn't applied under vitest).
const PAD = "ds-tmdb-embed-v1";
function obfuscate(plain: string): string {
  const bytes = Array.from(plain).map(
    (ch, i) => ch.charCodeAt(0) ^ PAD.charCodeAt(i % PAD.length),
  );
  return Buffer.from(bytes).toString("base64");
}

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.__TMDB_EMBED__;
});

describe("embeddedTmdbKey", () => {
  it("returns '' when no key is embedded", () => {
    expect(embeddedTmdbKey()).toBe("");
  });

  it("deobfuscates a build-time embedded key (roundtrip)", () => {
    g.__TMDB_EMBED__ = obfuscate("abc123-XYZ_key");
    expect(embeddedTmdbKey()).toBe("abc123-XYZ_key");
  });
});
