import { SERVER_VERSION } from "../src/version.js";
import { createServer, type Server } from "node:http";
import { Readable } from "node:stream";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.js";
import { AppDatabase } from "../src/db.js";
import { TranscodeRegistry } from "../src/transcodeSession.js";
import type { Transcoder, TranscoderStreamProbeOptions } from "../src/transcode.js";
import type { DirectTorrentAdapter } from "../src/directTorrent.js";

// A fake ffmpeg surface so transcode tests run without a real binary: detect()
// returns the configured availability, and spawnHls synchronously writes a stub
// HLS manifest + one segment into the dir encoded in the argv, then returns a
// fake child that "dies" cleanly when killed.
const FAKE_MANIFEST = [
  "#EXTM3U",
  "#EXT-X-VERSION:3",
  "#EXT-X-TARGETDURATION:6",
  "#EXT-X-PLAYLIST-TYPE:VOD",
  "#EXTINF:6.0,",
  "seg_00000.ts",
  "#EXT-X-ENDLIST",
  "",
].join("\n");

function fakeMpegTsPacket(streamId: number, timestamp: number, pid: number): Buffer {
  const packet = Buffer.alloc(188, 0xff);
  packet.set([0x47, 0x40 | ((pid >>> 8) & 0x1f), pid & 0xff, 0x10], 0);
  packet.set([
    0, 0, 1, streamId, 0, 0, 0x80, 0x80, 5,
    0x20 | ((Math.floor(timestamp / 2 ** 30) & 0x07) << 1) | 1,
    Math.floor(timestamp / 2 ** 22) & 0xff,
    ((Math.floor(timestamp / 2 ** 15) & 0x7f) << 1) | 1,
    Math.floor(timestamp / 2 ** 7) & 0xff,
    ((timestamp & 0x7f) << 1) | 1,
  ], 4);
  return packet;
}

function fakeMpegTsSegment(videoTimestamp: number): Buffer {
  return Buffer.concat([
    fakeMpegTsPacket(0xe0, videoTimestamp, 0x100),
    fakeMpegTsPacket(0xc0, (videoTimestamp - 1920 + 2 ** 33) % 2 ** 33, 0x101),
  ]);
}

function makeFakeTranscoder(opts: { detect?: boolean; writeOutput?: boolean; sourceVideoOrigin?: number } = {}): Transcoder {
  return {
    async detect() {
      return opts.detect ?? true;
    },
    spawnHls(args: string[]) {
      const outputPath = args[args.length - 1] as string;
      const dir = dirname(outputPath);
      const seekIndex = args.indexOf("-ss");
      const sourceStart = (opts.sourceVideoOrigin ?? 0) +
        (seekIndex >= 0 ? Number(args[seekIndex + 1]) : 0);
      // writeOutput:false simulates an ffmpeg that never produces a manifest (so
      // ensureJob's start-timeout → 504 can be exercised).
      if (opts.writeOutput !== false) {
        const streamMap = args[args.indexOf("-var_stream_map") + 1] ?? "";
        const includesSubtitle = streamMap.includes("s:0");
        const renditions = [...streamMap.matchAll(/name:(1080p|720p|480p|360p)/g)]
          .map((match) => match[1]!);
        if (renditions.length > 0) {
          const subtitlePlaylist = `${renditions[0]}_subtitles.m3u8`;
          const metadata: Record<string, [number, string]> = {
            "1080p": [8000000, "1920x1080"],
            "720p": [4500000, "1280x720"],
            "480p": [1800000, "854x480"],
            "360p": [700000, "640x360"],
          };
          writeFileSync(
            join(dir, "stream.m3u8"),
            [
              "#EXTM3U",
              ...(includesSubtitle
                ? [`#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="subtitle_0",DEFAULT=YES,URI="${subtitlePlaylist}"`]
                : []),
              ...renditions.flatMap((rendition) => [
                `#EXT-X-STREAM-INF:BANDWIDTH=${metadata[rendition]![0]},RESOLUTION=${metadata[rendition]![1]}${includesSubtitle ? ',SUBTITLES="subs"' : ""}`,
                `${rendition}.m3u8`,
              ]),
              "",
            ].join("\n"),
          );
          for (const rendition of renditions) {
            writeFileSync(
              join(dir, `${rendition}.m3u8`),
              FAKE_MANIFEST.replace("#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:EVENT")
                .replaceAll("seg_00000.ts", `${rendition}_seg_00000.ts`),
            );
            writeFileSync(join(dir, `${rendition}_seg_00000.ts`), fakeMpegTsSegment(sourceStart * 90_000));
          }
          if (includesSubtitle) {
            const firstRendition = renditions[0]!;
            const sourceCueStart = sourceStart + 1;
            const vttTime = (seconds: number) => {
              const hours = Math.floor(seconds / 3600);
              const minutes = Math.floor((seconds % 3600) / 60);
              const remainder = seconds % 60;
              const minuteSecond =
                `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}.000`;
              return hours > 0
                ? `${String(hours).padStart(2, "0")}:${minuteSecond}`
                : minuteSecond;
            };
            writeFileSync(
              join(dir, subtitlePlaylist),
              [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                "#EXT-X-TARGETDURATION:6",
                "#EXT-X-MEDIA-SEQUENCE:0",
                "#EXTINF:6.000000,",
                `${firstRendition}0.vtt`,
                "",
              ].join("\n"),
            );
            writeFileSync(
              join(dir, `${firstRendition}0.vtt`),
              `WEBVTT\n\n${vttTime(sourceCueStart)} --> ${vttTime(sourceCueStart + 1)}\nHello\n`,
            );
          }
        } else {
          writeFileSync(join(dir, "stream.m3u8"), FAKE_MANIFEST);
          writeFileSync(join(dir, "seg_00000.ts"), fakeMpegTsSegment(sourceStart * 90_000));
        }
      }
      const child = new EventEmitter() as EventEmitter & {
        kill: (signal?: string) => boolean;
        stderr: null;
      };
      child.kill = () => {
        setImmediate(() => child.emit("close", 0));
        return true;
      };
      child.stderr = null;
      return child as unknown as ReturnType<Transcoder["spawnHls"]>;
    },
  };
}

interface TestClient {
  app: FastifyInstance;
  cookies: Map<string, string>;
}

function rememberCookies(client: TestClient, response: LightMyRequestResponse): void {
  const raw = response.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const line of cookies) {
    const first = line.split(";", 1)[0] ?? "";
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const name = first.slice(0, eq);
    const value = first.slice(eq + 1);
    if (value.length === 0) client.cookies.delete(name);
    else client.cookies.set(name, value);
  }
}

function cookieHeader(client: TestClient): string {
  return [...client.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function request(
  client: TestClient,
  opts: {
    method: string;
    url: string;
    payload?: unknown;
    csrf?: boolean;
    headers?: Record<string, string>;
  },
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const cookie = cookieHeader(client);
  if (cookie.length > 0) headers.cookie = cookie;
  if (opts.csrf) {
    const token = client.cookies.get("ds_csrf");
    if (token) headers["x-csrf-token"] = token;
  }
  const response = await client.app.inject({
    method: opts.method,
    url: opts.url,
    payload: opts.payload,
    headers,
  });
  rememberCookies(client, response);
  return response;
}

function json<T = unknown>(response: LightMyRequestResponse): T {
  return JSON.parse(response.body) as T;
}

function decodeBase32(value: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let buffer = 0;
  const output: number[] = [];
  for (const char of value) {
    buffer = (buffer << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      output.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

function currentTotp(secret: string): string {
  const counter = Math.floor(Date.now() / 30_000);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", decodeBase32(secret)).update(message).digest();
  const offset = digest.at(-1)! & 0x0f;
  const value =
    (((digest[offset]! & 0x7f) << 24) |
      (digest[offset + 1]! << 16) |
      (digest[offset + 2]! << 8) |
      digest[offset + 3]!) % 1_000_000;
  return String(value).padStart(6, "0");
}

async function setupOwner(app: FastifyInstance): Promise<TestClient> {
  const client: TestClient = { app, cookies: new Map() };
  const response = await request(client, {
    method: "POST",
    url: "/api/auth/setup-owner",
    payload: {
      username: "owner",
      password: "owner-password",
      displayName: "Owner",
    },
  });
  expect(response.statusCode).toBe(200);
  expect(client.cookies.get("ds_session")).toBeTruthy();
  expect(client.cookies.get("ds_csrf")).toBeTruthy();
  return client;
}

async function protectedTestApp(setupToken: string): Promise<FastifyInstance> {
  return buildApp({
    config: {
      databasePath: ":memory:",
      dataDir: ".test-data",
      secretKey: randomBytes(32),
      setupToken,
      cookieSecure: false,
      logger: false,
      allowRawStreamUrls: true,
    },
  });
}

async function createProfile(
  owner: TestClient,
  username: string,
  password: string,
  role: "admin" | "member" | "restricted" = "member",
): Promise<string> {
  const response = await request(owner, {
    method: "POST",
    url: "/api/profiles",
    csrf: true,
    payload: {
      username,
      password,
      displayName: username,
      role,
    },
  });
  expect(response.statusCode).toBe(200);
  return json<{ profile: { id: string } }>(response).profile.id;
}

async function login(
  app: FastifyInstance,
  username: string,
  password: string,
): Promise<TestClient> {
  const client: TestClient = { app, cookies: new Map() };
  const response = await request(client, {
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
  });
  expect(response.statusCode).toBe(200);
  return client;
}

describe("YAWF Stream server", () => {
  let app: FastifyInstance;
  let upstream: Server | null = null;
  let upstreamUrl = "";

  beforeEach(async () => {
    app = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        cookieSecure: false,
        logger: false,
        allowRawStreamUrls: true,
        streamUpstreamResponseTimeoutMs: 100,
        streamUpstreamIdleTimeoutMs: 100,
      },
    });
  });

  afterEach(async () => {
    if (upstream != null) {
      await new Promise<void>((resolve) => upstream?.close(() => resolve()));
      upstream = null;
    }
    await app.close();
  });

  it("compresses large JSON responses when the client accepts gzip", async () => {
    app.get("/test/compression", async () => ({
      items: Array.from({ length: 300 }, (_, index) => ({
        id: index,
        title: `Playback source ${index}`,
      })),
    }));
    const response = await app.inject({
      method: "GET",
      url: "/test/compression",
      headers: { "accept-encoding": "gzip" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(response.rawPayload.byteLength).toBeLessThan(2_000);
  });

  it("pairs a phone remote without exposing playback or session credentials", async () => {
    const viewer = await setupOwner(app);
    const created = await request(viewer, {
      method: "POST",
      url: "/api/remote/sessions",
      csrf: true,
    });
    expect(created.statusCode).toBe(200);
    const viewerSession = json<{
      session: { id: string; pairingCode: string };
    }>(created).session;
    expect(viewerSession.pairingCode).toMatch(/^\d{6}$/);

    const controller = await request(viewer, {
      method: "POST",
      url: "/api/remote/pair",
      csrf: true,
      payload: {
        code: viewerSession.pairingCode,
        controllerName: "Phone",
      },
    });
    expect(controller.statusCode).toBe(200);
    const paired = json<{
      session: { id: string; controllerToken: string };
    }>(controller).session;
    expect(paired.id).toBe(viewerSession.id);

    const queued = await request(viewer, {
      method: "POST",
      url: `/api/remote/sessions/${viewerSession.id}/commands`,
      csrf: true,
      headers: { "x-yawf-remote-token": paired.controllerToken },
      payload: { type: "seek-relative", value: 10 },
    });
    expect(queued.statusCode).toBe(200);

    const snapshot = await request(viewer, {
      method: "GET",
      url: `/api/remote/sessions/${viewerSession.id}?after=0`,
    });
    expect(snapshot.statusCode).toBe(200);
    const body = json<{
      session: {
        paired: boolean;
        commands: Array<{ type: string; value: number }>;
        controllerToken?: string;
      };
    }>(snapshot).session;
    expect(body.paired).toBe(true);
    expect(body.commands).toEqual([
      expect.objectContaining({ type: "seek-relative", value: 10 }),
    ]);
    expect(body).not.toHaveProperty("controllerToken");

    const rejected = await request(viewer, {
      method: "POST",
      url: `/api/remote/sessions/${viewerSession.id}/commands`,
      csrf: true,
      headers: { "x-yawf-remote-token": "wrong" },
      payload: { type: "play" },
    });
    expect(rejected.statusCode).toBe(404);
  });

  it("exports a secret-free profile bundle and imports it into another profile", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/settings/profile",
      csrf: true,
      payload: { key: "ui_theme", value: "midnight" },
    });
    await request(owner, {
      method: "PUT",
      url: "/api/settings/profile",
      csrf: true,
      payload: { key: "tmdb_api_key", value: "must-not-export" },
    });
    await request(owner, {
      method: "PUT",
      url: "/api/library/watchlist/tt-portable",
      csrf: true,
      payload: { preview: { id: "tt-portable", title: "Portable title" } },
    });
    await request(owner, {
      method: "PUT",
      url: "/api/history/tt-portable",
      csrf: true,
      payload: {
        progressSeconds: 42,
        durationSeconds: 100,
        completed: false,
        lastWatched: "2026-07-24T10:00:00.000Z",
        preview: { id: "tt-portable", title: "Portable title" },
      },
    });
    const folderResponse = await request(owner, {
      method: "POST",
      url: "/api/library/folders",
      csrf: true,
      payload: { name: "Portable folder", listType: "favorites" },
    });
    expect(folderResponse.statusCode).toBe(200);
    const folderId = json<{ folder: { id: string } }>(folderResponse).folder.id;
    await request(owner, {
      method: "PUT",
      url: "/api/library/tt-portable",
      csrf: true,
      payload: {
        listType: "favorites",
        folderId,
        preview: { id: "tt-portable", title: "Portable title" },
      },
    });

    const exported = await request(owner, {
      method: "GET",
      url: "/api/portability/export",
    });
    expect(exported.statusCode).toBe(200);
    const bundle = json<{
      bundle: {
        settings: Array<{ key: string; value: string }>;
        watchlist: Array<{ mediaId: string }>;
        history: Array<{ mediaId: string; progressSeconds: number }>;
        folders: Array<{ id: string; name: string }>;
        library: Array<{ mediaId: string; folderId: string | null }>;
      };
    }>(exported).bundle;
    expect(bundle.settings).toContainEqual({ key: "ui_theme", value: "midnight" });
    expect(bundle.settings.some((setting) => setting.key === "tmdb_api_key")).toBe(false);
    expect(bundle.watchlist).toContainEqual(
      expect.objectContaining({ mediaId: "tt-portable" }),
    );
    expect(bundle.history).toContainEqual(
      expect.objectContaining({
        mediaId: "tt-portable",
        progressSeconds: 42,
      }),
    );

    await createProfile(owner, "portable-member", "member-password");
    const member = await login(app, "portable-member", "member-password");
    const imported = await request(member, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: { mode: "merge", bundle },
    });
    expect(imported.statusCode, imported.body).toBe(200);
    expect(
      json<{
        counts: {
          settings: number;
          watchlist: number;
          history: number;
          folders: number;
          library: number;
        };
      }>(imported).counts,
    ).toMatchObject({
      settings: 1,
      watchlist: 1,
      history: 1,
      folders: 1,
      library: 1,
    });

    const roundTrip = json<{
      bundle: {
        settings: Array<{ key: string; value: string }>;
        watchlist: Array<{ mediaId: string }>;
        history: Array<{ mediaId: string; progressSeconds: number }>;
        folders: Array<{ name: string }>;
        library: Array<{ mediaId: string }>;
      };
    }>(
      await request(member, {
        method: "GET",
        url: "/api/portability/export",
      }),
    ).bundle;
    expect(roundTrip.settings).toContainEqual({ key: "ui_theme", value: "midnight" });
    expect(roundTrip.watchlist).toContainEqual(
      expect.objectContaining({ mediaId: "tt-portable" }),
    );
    expect(roundTrip.history).toContainEqual(
      expect.objectContaining({
        mediaId: "tt-portable",
        progressSeconds: 42,
      }),
    );
    expect(roundTrip.folders).toContainEqual(
      expect.objectContaining({ name: "Portable folder" }),
    );
    expect(roundTrip.library).toContainEqual(
      expect.objectContaining({ mediaId: "tt-portable" }),
    );
  });

  it("restores child-first folder trees and safely breaks imported cycles", async () => {
    const owner = await setupOwner(app);
    const now = new Date().toISOString();
    const folder = (
      id: string,
      name: string,
      parentId: string | null,
    ) => ({
      id,
      name,
      parentId,
      listType: "favorites" as const,
      folderKind: "manual" as const,
      isSystem: false,
      createdAt: now,
      updatedAt: now,
    });
    const bundle = {
      product: "YAWF Stream" as const,
      format: "yawf-profile-portable" as const,
      version: 1 as const,
      createdAt: now,
      settings: [],
      watchlist: [],
      history: [],
      folders: [
        folder("child", "Child", "parent"),
        folder("parent", "Parent", null),
        folder("cycle-a", "Cycle A", "cycle-b"),
        folder("cycle-b", "Cycle B", "cycle-a"),
      ],
      library: [
        {
          mediaId: "tt-nested",
          folderId: "child",
          listType: "favorites" as const,
          addedAt: now,
          customListName: null,
          releaseDateHint: null,
          renewalStatus: null,
          preview: { id: "tt-nested", title: "Nested title" },
        },
      ],
    };

    const imported = await request(owner, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: { mode: "merge", bundle },
    });
    expect(imported.statusCode, imported.body).toBe(200);
    expect(
      json<{ counts: { folders: number; library: number } }>(imported).counts,
    ).toMatchObject({
      folders: 4,
      library: 1,
    });

    const exported = json<{
      bundle: {
        folders: Array<{
          id: string;
          name: string;
          parentId: string | null;
        }>;
        library: Array<{ mediaId: string; folderId: string | null }>;
      };
    }>(
      await request(owner, {
        method: "GET",
        url: "/api/portability/export",
      }),
    ).bundle;
    const byName = new Map(exported.folders.map((entry) => [entry.name, entry]));
    expect(byName.get("Child")?.parentId).toBe(byName.get("Parent")?.id);
    expect(byName.get("Cycle A")?.parentId).not.toBe(byName.get("Cycle B")?.id);
    expect(byName.get("Cycle B")?.parentId).toBe(byName.get("Cycle A")?.id);
    expect(exported.library).toContainEqual(
      expect.objectContaining({
        mediaId: "tt-nested",
        folderId: byName.get("Child")?.id,
      }),
    );

    const duplicateFolders = await request(owner, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: {
        mode: "merge",
        bundle: {
          ...bundle,
          library: [],
          folders: [
            folder("duplicate", "First", null),
            folder("duplicate", "Second", null),
          ],
        },
      },
    });
    expect(duplicateFolders.statusCode).toBe(400);
  });

  it("reissues an invite with the same policy and revokes the old token", async () => {
    const owner = await setupOwner(app);
    const created = await request(owner, {
      method: "POST",
      url: "/api/admin/invites",
      csrf: true,
      payload: {
        label: "Living room",
        role: "restricted",
        simpleMode: true,
        maxUses: 3,
        expiresInSeconds: 86_400,
      },
    });
    expect(created.statusCode).toBe(200);
    const first = json<{
      invite: { id: string; expiresAt: string };
      token: string;
    }>(created);

    const reissued = await request(owner, {
      method: "POST",
      url: `/api/admin/invites/${first.invite.id}/reissue`,
      csrf: true,
    });
    expect(reissued.statusCode).toBe(200);
    const replacement = json<{
      invite: {
        id: string;
        label: string;
        role: string;
        simpleMode: boolean;
        maxUses: number;
        usedCount: number;
        active: boolean;
        expiresAt: string;
      };
      token: string;
    }>(reissued);
    expect(replacement.invite).toMatchObject({
      label: "Living room",
      role: "restricted",
      simpleMode: true,
      maxUses: 3,
      usedCount: 0,
      active: true,
    });
    expect(replacement.invite.id).not.toBe(first.invite.id);
    expect(replacement.token).not.toBe(first.token);
    expect(
      new Date(replacement.invite.expiresAt).getTime() - Date.now(),
    ).toBeGreaterThan(23 * 60 * 60 * 1000);

    const oldToken = await request(
      { app, cookies: new Map() },
      {
        method: "POST",
        url: "/api/auth/invite",
        payload: {
          token: first.token,
          username: "old-link",
          password: "strong-password",
        },
      },
    );
    expect(oldToken.statusCode).toBe(410);

    const newToken = await request(
      { app, cookies: new Map() },
      {
        method: "POST",
        url: "/api/auth/invite",
        payload: {
          token: replacement.token,
          username: "new-link",
          password: "strong-password",
        },
      },
    );
    expect(newToken.statusCode).toBe(200);
  });

  it("completes a progressive stream search when no indexer is configured", async () => {
    const owner = await setupOwner(app);
    const response = await request(owner, {
      method: "GET",
      url: "/api/streams/tt1234567?type=movie&progressive=1",
    });
    expect(response.statusCode).toBe(200);
    const phases = response.body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { phase: string; rows: unknown[] });
    expect(phases).toEqual([
      expect.objectContaining({ phase: "sources", rows: [] }),
      expect.objectContaining({ phase: "ready", rows: [] }),
    ]);
  });

  it("requires the current episode guide marker only for ambiguous Bleach searches", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/settings/profile",
      csrf: true,
      payload: {
        key: "server_indexer_configs",
        value: JSON.stringify([{
          id: "stremio",
          type: "stremio_addon",
          baseURL: "https://stremio.test",
          isActive: true,
        }]),
      },
    });
    const originalFetch = globalThis.fetch;
    const stremioURLs: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.startsWith("https://stremio.test/stream/")) {
        stremioURLs.push(url);
        return new Response(JSON.stringify({ streams: [] }), { status: 200 });
      }
      return originalFetch(input);
    }) as typeof fetch;
    try {
      const stale = await request(owner, {
        method: "GET",
        url: "/api/streams/tt0434665?type=series&season=2&episode=7",
      });
      expect(stale.statusCode).toBe(409);
      expect(json<{ error: string }>(stale).error).toContain("Reload");
      expect(stremioURLs).toEqual([]);

      const current = await request(owner, {
        method: "GET",
        url: "/api/streams/tt0434665?type=series&episodeGuide=2&season=17&episode=1&title=Bleach",
      });
      expect(current.statusCode).toBe(200);
      expect(stremioURLs).toContain(
        "https://stremio.test/stream/series/tt14986406%3A1%3A1.json",
      );

      const ordinary = await request(owner, {
        method: "GET",
        url: "/api/streams/tt0903747?type=series&season=2&episode=7",
      });
      expect(ordinary.statusCode).toBe(200);
      expect(stremioURLs).toContain(
        "https://stremio.test/stream/series/tt0903747%3A2%3A7.json",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("creates the first owner, starts a session, and rejects unsafe writes without CSRF", async () => {
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(json<{ setupRequired: boolean; ready: boolean; version: string }>(health)).toMatchObject({
      setupRequired: true,
      ready: false,
      version: SERVER_VERSION,
    });

    const owner = await setupOwner(app);
    const session = await request(owner, { method: "GET", url: "/api/auth/session" });
    expect(session.statusCode).toBe(200);
    expect(json<{ session: { username: string; role: string } }>(session).session).toMatchObject({
      username: "owner",
      role: "owner",
    });

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/auth/setup-owner",
      payload: {
        username: "owner2",
        password: "owner-password",
        displayName: "Owner 2",
      },
    });
    expect(duplicate.statusCode).toBe(409);

    const noCsrf = await request(owner, {
      method: "PUT",
      url: "/api/library/watchlist/tt001",
      payload: { preview: { id: "tt001", title: "No CSRF" } },
    });
    expect(noCsrf.statusCode).toBe(403);

    const setting = await request(owner, {
      method: "PUT",
      url: "/api/settings/profile",
      csrf: true,
      payload: { key: "ui_theme", value: "midnight" },
    });
    expect(setting.statusCode).toBe(200);

    const settings = await request(owner, {
      method: "GET",
      url: "/api/settings/profile",
    });
    expect(settings.statusCode).toBe(200);
    expect(json<{ settings: Record<string, string> }>(settings).settings).toMatchObject({
      ui_theme: "midnight",
    });

    const logoutWithoutCsrf = await request(owner, {
      method: "POST",
      url: "/api/auth/logout",
    });
    expect(logoutWithoutCsrf.statusCode).toBe(403);

    const logout = await request(owner, {
      method: "POST",
      url: "/api/auth/logout",
      csrf: true,
    });
    expect(logout.statusCode).toBe(200);

    const revoked = await request(owner, {
      method: "GET",
      url: "/api/auth/session",
    });
    expect(revoked.statusCode).toBe(401);
  });

  it("serves only hashed assets immutably and returns real missing-resource 404s", async () => {
    const root = mkdtempSync(join(tmpdir(), "yawf-static-contract-"));
    const assets = join(root, "assets");
    const icons = join(root, "icons");
    mkdirSync(assets);
    mkdirSync(icons);
    writeFileSync(
      join(root, "index.html"),
      '<!doctype html><script src="/assets/index-AbCdEf12.js"></script><link rel="manifest" href="/manifest.webmanifest">',
    );
    writeFileSync(join(assets, "index-AbCdEf12.js"), "console.log('built');");
    writeFileSync(join(root, "sw.js"), "self.addEventListener('fetch', () => {});");
    writeFileSync(join(root, "manifest.webmanifest"), "{}");
    writeFileSync(join(icons, "icon-192.png"), Buffer.from([1, 2, 3]));

    const staticApp = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, updateCheck: false, webDistPath: root,
      },
    });
    try {
      const index = await staticApp.inject({ method: "GET", url: "/" });
      expect(index.statusCode).toBe(200);
      expect(index.headers["content-type"]).toContain("text/html");
      expect(index.headers["cache-control"]).toBe("no-store");

      const hashed = await staticApp.inject({ method: "GET", url: "/assets/index-AbCdEf12.js" });
      expect(hashed.statusCode).toBe(200);
      expect(hashed.headers["cache-control"]).toBe("public, max-age=31536000, immutable");

      for (const stablePath of ["/sw.js", "/manifest.webmanifest", "/icons/icon-192.png"]) {
        const stable = await staticApp.inject({ method: "GET", url: stablePath });
        expect(stable.statusCode).toBe(200);
        expect(stable.headers["cache-control"]).toBe("no-cache");
      }

      const route = await staticApp.inject({ method: "GET", url: "/discover" });
      expect(route.statusCode).toBe(200);
      expect(route.headers["content-type"]).toContain("text/html");
      expect(route.headers["cache-control"]).toBe("no-store");

      for (const missingPath of ["/assets/missing.js", "/icons/missing.png", "/missing.webmanifest"]) {
        const missing = await staticApp.inject({ method: "GET", url: missingPath });
        expect(missing.statusCode).toBe(404);
        expect(missing.headers["cache-control"]).toBe("no-store");
        expect(missing.headers["content-type"]).not.toContain("text/html");
      }
    } finally {
      await staticApp.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sends its background videos in parts, which Safari needs to play them", async () => {
    const root = mkdtempSync(join(tmpdir(), "yawf-static-video-"));
    mkdirSync(join(root, "videos"));
    writeFileSync(join(root, "index.html"), "<!doctype html><title>YAWF Stream</title>");
    writeFileSync(join(root, "videos", "aurora.mp4"), "0123456789");
    const staticApp = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, updateCheck: false, webDistPath: root,
      },
    });
    const ask = (range?: string) =>
      staticApp.inject({
        method: "GET", url: "/videos/aurora.mp4", headers: range == null ? {} : { range },
      });
    try {
      const whole = await ask();
      expect([whole.statusCode, whole.body]).toEqual([200, "0123456789"]);
      expect(whole.headers).toMatchObject({
        "accept-ranges": "bytes", "content-length": "10", "content-type": "video/mp4",
      });

      const probe = await ask("bytes=0-1");
      expect([probe.statusCode, probe.body]).toEqual([206, "01"]);
      expect(probe.headers).toMatchObject({
        "content-range": "bytes 0-1/10", "content-length": "2",
      });

      const rest = await ask("bytes=4-");
      expect([rest.statusCode, rest.body]).toEqual([206, "456789"]);

      const outside = await ask("bytes=10-");
      expect(outside.statusCode).toBe(416);
      expect(outside.headers["content-range"]).toBe("bytes */10");
    } finally {
      await staticApp.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("allows exactly the inline scripts of the served page in its CSP", async () => {
    const root = mkdtempSync(join(tmpdir(), "yawf-static-csp-"));
    const themeScript = "\n      document.documentElement.setAttribute('data-theme', 'light');\n    ";
    writeFileSync(
      join(root, "index.html"),
      `<!doctype html><script src="/server-mode.js"></script><script>${themeScript}</script><script type="module" src="/assets/index-AbCdEf12.js"></script>`,
    );
    const expected = `'sha256-${createHash("sha256").update(themeScript, "utf8").digest("base64")}'`;
    const staticApp = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, updateCheck: false, webDistPath: root,
      },
    });
    try {
      for (const url of ["/", "/discover"]) {
        const page = await staticApp.inject({ method: "GET", url });
        const csp = String(page.headers["content-security-policy"]);
        expect(csp).toContain(`script-src 'self' ${expected};`);
        expect(csp.match(/script-src [^;]*/)?.[0]).not.toContain("unsafe-inline");
        expect(csp.match(/'sha256-/g)).toHaveLength(1);
        expect(page.body).toContain(themeScript);
      }
      const api = await staticApp.inject({ method: "GET", url: "/api/health" });
      expect(String(api.headers["content-security-policy"])).toContain("script-src 'self';");
    } finally {
      await staticApp.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports hosted PWA readiness only for a usable web distribution", async () => {
    const root = mkdtempSync(join(tmpdir(), "yawf-static-readiness-"));
    const readinessApp = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, updateCheck: false, webDistPath: root,
      },
    });
    try {
      const owner = await setupOwner(readinessApp);
      const missingIndex = await request(owner, { method: "GET", url: "/api/admin/health" });
      expect(missingIndex.statusCode).toBe(200);
      expect(json<{ config: { webDistConfigured: boolean }; warnings: string[] }>(missingIndex)).toMatchObject({
        config: { webDistConfigured: false },
        warnings: expect.arrayContaining([expect.stringContaining("Hosted PWA assets are not ready")]),
      });

      writeFileSync(join(root, "index.html"), "<!doctype html><title>ready</title>");
      const ready = await request(owner, { method: "GET", url: "/api/admin/health" });
      expect(ready.statusCode).toBe(200);
      expect(json<{ config: { webDistConfigured: boolean }; warnings: string[] }>(ready)).toMatchObject({
        config: { webDistConfigured: true },
      });
      expect(json<{ warnings: string[] }>(ready).warnings).not.toContain(
        expect.stringContaining("Hosted PWA assets are not ready"),
      );
    } finally {
      await readinessApp.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sets hardened session cookies while keeping only the CSRF token readable", async () => {
    const hardened = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        cookieSecure: true,
        cookieSameSite: "strict",
        logger: false,
      },
    });
    try {
      const response = await hardened.inject({
        method: "POST",
        url: "/api/auth/setup-owner",
        payload: {
          username: "secure-owner",
          password: "secure-owner-password",
          displayName: "Secure Owner",
        },
      });
      expect(response.statusCode).toBe(200);
      const raw = response.headers["set-cookie"];
      const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const session = cookies.find((line) => line.startsWith("ds_session="));
      const csrf = cookies.find((line) => line.startsWith("ds_csrf="));
      expect(session).toMatch(/; HttpOnly/i);
      expect(session).toMatch(/; Secure/i);
      expect(session).toMatch(/; SameSite=Strict/i);
      expect(csrf).not.toMatch(/; HttpOnly/i);
      expect(csrf).toMatch(/; Secure/i);
      expect(csrf).toMatch(/; SameSite=Strict/i);
    } finally {
      await hardened.close();
    }
  });

  it("requires a configured setup token before creating the first owner", async () => {
    const protectedApp = await protectedTestApp("setup-token-for-tests");
    try {
      const health = await protectedApp.inject({ method: "GET", url: "/api/health" });
      expect(json<{ setupRequired: boolean; setupTokenRequired: boolean }>(health)).toMatchObject({
        setupRequired: true,
        setupTokenRequired: true,
      });

      const missing = await protectedApp.inject({
        method: "POST",
        url: "/api/auth/setup-owner",
        payload: {
          username: "owner",
          password: "owner-password",
          displayName: "Owner",
        },
      });
      expect(missing.statusCode).toBe(403);

      const wrong = await protectedApp.inject({
        method: "POST",
        url: "/api/auth/setup-owner",
        payload: {
          username: "owner",
          password: "owner-password",
          displayName: "Owner",
          setupToken: "wrong-token",
        },
      });
      expect(wrong.statusCode).toBe(403);

      const client: TestClient = { app: protectedApp, cookies: new Map() };
      const created = await request(client, {
        method: "POST",
        url: "/api/auth/setup-owner",
        payload: {
          username: "owner",
          password: "owner-password",
          displayName: "Owner",
          setupToken: "setup-token-for-tests",
        },
      });
      expect(created.statusCode).toBe(200);
      expect(client.cookies.get("ds_session")).toBeTruthy();
    } finally {
      await protectedApp.close();
    }
  });

  it("adds browser security headers and HSTS on trusted HTTPS requests", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["strict-transport-security"]).toBeUndefined();

    const secureApp = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        cookieSecure: true,
        trustProxy: true,
        logger: false,
        updateCheck: false,
      },
    });
    try {
      const secure = await secureApp.inject({
        method: "GET",
        url: "/api/health",
        headers: { "x-forwarded-proto": "https" },
      });
      expect(secure.headers["strict-transport-security"]).toBe(
        "max-age=31536000; includeSubDomains",
      );
    } finally {
      await secureApp.close();
    }
  });

  it("applies progressive login backoff and exposes failed attempts in the audit log", async () => {
    const owner = await setupOwner(app);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "owner", password: "wrong-password" },
      });
      expect(response.statusCode).toBe(401);
    }
    const blocked = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "owner", password: "owner-password" },
    });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);

    const auditResponse = await request(owner, {
      method: "GET",
      url: "/api/admin/audit-log?limit=20",
    });
    const actions = json<{ events: Array<{ action: string }> }>(auditResponse).events.map(
      (event) => event.action,
    );
    expect(actions).toContain("auth.login.failed");
    expect(actions).toContain("auth.login.blocked");
  });

  it("changes a password, and a mistyped current one doesn't look like a lost session", async () => {
    const owner = await setupOwner(app);
    const other: TestClient = { app, cookies: new Map() };
    const login = (password: string) =>
      request(other, { method: "POST", url: "/api/auth/login", payload: { username: "owner", password } });
    expect((await login("owner-password")).statusCode).toBe(200);
    const change = (currentPassword: string) =>
      request(owner, {
        method: "POST",
        url: "/api/auth/change-password",
        csrf: true,
        payload: { currentPassword, newPassword: "a-newer-password" },
      });

    const wrong = await change("not-my-password");
    // The app takes a 401 to mean "signed out" and leaves for the sign-in form.
    expect(wrong.statusCode).toBe(403);
    expect(json<{ error: string }>(wrong).error).toBe("Current password is incorrect.");
    expect((await request(owner, { method: "GET", url: "/api/auth/session" })).statusCode).toBe(200);

    expect((await change("owner-password")).statusCode).toBe(200);
    // This device stays signed in, the others don't, and only the new one works.
    expect((await request(owner, { method: "GET", url: "/api/auth/session" })).statusCode).toBe(200);
    expect((await request(other, { method: "GET", url: "/api/auth/session" })).statusCode).toBe(401);
    expect((await login("owner-password")).statusCode).toBe(401);
    expect((await login("a-newer-password")).statusCode).toBe(200);
  });

  it("supports TOTP enrollment and requires the authenticator code on login", async () => {
    const owner = await setupOwner(app);
    const enrollmentResponse = await request(owner, {
      method: "POST",
      url: "/api/auth/totp/enroll",
      csrf: true,
    });
    expect(enrollmentResponse.statusCode).toBe(200);
    const enrollment = json<{ secret: string; otpauthUrl: string }>(enrollmentResponse);
    expect(enrollment.otpauthUrl).toContain("otpauth://totp/");
    const code = currentTotp(enrollment.secret);
    const confirmed = await request(owner, {
      method: "POST",
      url: "/api/auth/totp/confirm",
      csrf: true,
      payload: { code },
    });
    expect(confirmed.statusCode).toBe(200);

    const missing = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "owner", password: "owner-password" },
    });
    expect(missing.statusCode).toBe(401);
    expect(json<{ error: string }>(missing).error).toBe("Two-factor code required.");

    const signedIn = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "owner", password: "owner-password", totpCode: currentTotp(enrollment.secret) },
    });
    expect(signedIn.statusCode).toBe(200);

    // A wrong password while turning it off is not a lost session (401).
    const disable = (currentPassword: string) =>
      request(owner, {
        method: "POST",
        url: "/api/auth/totp/disable",
        csrf: true,
        payload: { currentPassword, code: currentTotp(enrollment.secret) },
      });
    expect((await disable("not-my-password")).statusCode).toBe(403);
    expect((await disable("owner-password")).statusCode).toBe(200);
  });

  it("revokes every account session with one sign-out-all action", async () => {
    const owner = await setupOwner(app);
    const second = await login(app, "owner", "owner-password");
    const revoked = await request(owner, {
      method: "POST",
      url: "/api/auth/sessions/revoke-all",
      csrf: true,
      payload: { includeCurrent: true },
    });
    expect(revoked.statusCode).toBe(200);
    expect(json<{ revoked: number }>(revoked).revoked).toBe(2);
    expect((await request(owner, { method: "GET", url: "/api/auth/session" })).statusCode).toBe(401);
    expect((await request(second, { method: "GET", url: "/api/auth/session" })).statusCode).toBe(401);
  });

  it("optionally binds sessions to the User-Agent that created them", async () => {
    const boundApp = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        setupToken: null,
        cookieSecure: false,
        bindSessionUserAgent: true,
        logger: false,
        updateCheck: false,
      },
    });
    const client: TestClient = { app: boundApp, cookies: new Map() };
    try {
      const created = await request(client, {
        method: "POST",
        url: "/api/auth/setup-owner",
        headers: { "user-agent": "Browser A" },
        payload: { username: "owner", password: "owner-password", displayName: "Owner" },
      });
      expect(created.statusCode).toBe(200);
      const changed = await request(client, {
        method: "GET",
        url: "/api/auth/session",
        headers: { "user-agent": "Browser B" },
      });
      expect(changed.statusCode).toBe(401);
    } finally {
      await boundApp.close();
    }
  });

  it("requires every viewer profile to have a password in public mode", async () => {
    const publicApp = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        setupToken: null,
        cookieSecure: false,
        publicMode: true,
        logger: false,
        updateCheck: false,
      },
    });
    try {
      const owner = await setupOwner(publicApp);
      const missing = await request(owner, {
        method: "POST",
        url: "/api/account/profiles",
        csrf: true,
        payload: { displayName: "Guest", simpleMode: true },
      });
      expect(missing.statusCode).toBe(400);
      const created = await request(owner, {
        method: "POST",
        url: "/api/account/profiles",
        csrf: true,
        payload: { displayName: "Guest", password: "guest-password", simpleMode: true },
      });
      expect(created.statusCode).toBe(200);
      const state = await request(owner, { method: "GET", url: "/api/account/profiles" });
      const guest = json<{ profiles: Array<{ displayName: string; gateType: string }> }>(state)
        .profiles.find((profile) => profile.displayName === "Guest");
      expect(guest?.gateType).toBe("password");
    } finally {
      await publicApp.close();
    }
  });

  it("exposes profile simpleMode (as a boolean) and lets a profile flip it", async () => {
    const owner = await setupOwner(app);

    // Owner defaults to Advanced (simpleMode false). Assert it's a real boolean
    // so a regression that drops the int→boolean mapping (raw number leak) fails.
    const session1 = await request(owner, { method: "GET", url: "/api/auth/session" });
    const s1 = json<{ session: { profileId: string; simpleMode: boolean } }>(session1).session;
    expect(typeof s1.simpleMode).toBe("boolean");
    expect(s1.simpleMode).toBe(false);

    // Bootstrap carries it too.
    const boot = await request(owner, { method: "GET", url: "/api/bootstrap" });
    expect(json<{ session: { simpleMode: boolean } | null }>(boot).session?.simpleMode).toBe(false);

    // Self-edit: flip simpleMode on the owner's own profile.
    const patch = await request(owner, {
      method: "PATCH",
      url: `/api/profiles/${s1.profileId}`,
      csrf: true,
      payload: { simpleMode: true },
    });
    expect(patch.statusCode).toBe(200);

    // The next session reflects the flip.
    const session2 = await request(owner, { method: "GET", url: "/api/auth/session" });
    expect(json<{ session: { simpleMode: boolean } }>(session2).session.simpleMode).toBe(true);
  });

  it("rate-limits repeated login attempts for the same account and IP", async () => {
    await setupOwner(app);

    for (let i = 0; i < 5; i += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: {
          username: "owner",
          password: "wrong-password",
        },
      });
      expect(response.statusCode).toBe(401);
    }

    const limited = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        username: "owner",
        password: "wrong-password",
      },
    });
    expect(limited.statusCode).toBe(429);
    expect(json<{ error: string }>(limited).error).toMatch(/too many failed login attempts/i);
  });

  it("keeps watchlist and history isolated per profile", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "bob", "bob-password");
    const bob = await login(app, "bob", "bob-password");

    const ownerWatch = await request(owner, {
      method: "PUT",
      url: "/api/library/watchlist/tt-shared",
      csrf: true,
      payload: { preview: { id: "tt-shared", title: "Owner version" } },
    });
    expect(ownerWatch.statusCode).toBe(200);

    const bobWatch = await request(bob, {
      method: "PUT",
      url: "/api/library/watchlist/tt-shared",
      csrf: true,
      payload: { preview: { id: "tt-shared", title: "Bob version" } },
    });
    expect(bobWatch.statusCode).toBe(200);

    const ownerHistory = await request(owner, {
      method: "PUT",
      url: "/api/history/tt-shared",
      csrf: true,
      payload: {
        progressSeconds: 10,
        durationSeconds: 100,
        completed: false,
        preview: { id: "tt-shared", title: "Owner version" },
      },
    });
    expect(ownerHistory.statusCode).toBe(200);

    const bobHistory = await request(bob, {
      method: "PUT",
      url: "/api/history/tt-shared",
      csrf: true,
      payload: {
        progressSeconds: 90,
        durationSeconds: 100,
        completed: true,
        preview: { id: "tt-shared", title: "Bob version" },
      },
    });
    expect(bobHistory.statusCode).toBe(200);

    const ownerWatchlist = json<{ items: Array<{ preview: { title: string } }> }>(
      await request(owner, { method: "GET", url: "/api/library/watchlist" }),
    );
    const bobWatchlist = json<{ items: Array<{ preview: { title: string } }> }>(
      await request(bob, { method: "GET", url: "/api/library/watchlist" }),
    );
    expect(ownerWatchlist.items).toHaveLength(1);
    expect(bobWatchlist.items).toHaveLength(1);
    expect(ownerWatchlist.items[0]?.preview.title).toBe("Owner version");
    expect(bobWatchlist.items[0]?.preview.title).toBe("Bob version");

    const ownerHist = json<{ items: Array<{ progressSeconds: number; completed: boolean }> }>(
      await request(owner, { method: "GET", url: "/api/history" }),
    );
    const bobHist = json<{ items: Array<{ progressSeconds: number; completed: boolean }> }>(
      await request(bob, { method: "GET", url: "/api/history" }),
    );
    expect(ownerHist.items[0]).toMatchObject({ progressSeconds: 10, completed: false });
    expect(bobHist.items[0]).toMatchObject({ progressSeconds: 90, completed: true });
  });

  it("round-trips six playback preferences per profile, media, and episode", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "prefs-member", "prefs-password");
    const member = await login(app, "prefs-member", "prefs-password");
    const preview = { id: "series-prefs", type: "series", title: "Preferences" };
    const preferences = {
      preferredAudioId: "audio-jpn",
      preferredAudioLang: "jpn",
      preferredSubId: "sub-eng",
      playbackSpeed: 1.5,
      subtitleDelay: -0.4,
      subtitlePosition: 82,
    };
    const save = (client: TestClient, episodeId: string, payload: Record<string, unknown>) =>
      request(client, {
        method: "PUT",
        url: "/api/history/series-prefs",
        csrf: true,
        payload: {
          episodeId,
          progressSeconds: 30,
          durationSeconds: 300,
          completed: false,
          preview,
          ...payload,
        },
      });

    const initial = await save(owner, "s1e1", preferences);
    expect(initial.statusCode, initial.body).toBe(200);
    expect(json<{ item: Record<string, unknown> }>(initial).item).toMatchObject(preferences);

    const progressOnly = await save(owner, "s1e1", { progressSeconds: 60 });
    expect(json<{ item: Record<string, unknown> }>(progressOnly).item).toMatchObject({
      ...preferences,
      progressSeconds: 60,
    });

    await save(owner, "s1e2", {
      ...preferences,
      preferredAudioId: "audio-eng",
      preferredAudioLang: "eng",
    });
    await save(member, "s1e1", {
      ...preferences,
      preferredAudioId: "audio-fra",
      preferredAudioLang: "fra",
    });
    const read = async (client: TestClient, episodeId: string) =>
      json<{ item: Record<string, unknown> | null }>(await request(client, {
        method: "GET",
        url: `/api/history/series-prefs?episodeId=${episodeId}`,
      })).item;
    expect(await read(owner, "s1e1")).toMatchObject({
      preferredAudioId: "audio-jpn",
      preferredAudioLang: "jpn",
    });
    expect(await read(owner, "s1e2")).toMatchObject({
      preferredAudioId: "audio-eng",
      preferredAudioLang: "eng",
    });
    expect(await read(member, "s1e1")).toMatchObject({
      preferredAudioId: "audio-fra",
      preferredAudioLang: "fra",
    });
    for (const url of [
      "/api/history?limit=10",
      "/api/history/series-prefs/entries",
      "/api/history?view=continue-watching&limit=20",
    ]) {
      const listed = json<{ items: Array<Record<string, unknown>> }>(
        await request(owner, { method: "GET", url }),
      );
      expect(listed.items).toContainEqual(expect.objectContaining({
        mediaId: "series-prefs",
        episodeId: "s1e1",
        preferredAudioId: "audio-jpn",
        preferredAudioLang: "jpn",
        preferredSubId: "sub-eng",
        playbackSpeed: 1.5,
        subtitleDelay: -0.4,
        subtitlePosition: 82,
      }));
    }

    const cleared = await save(owner, "s1e1", {
      preferredAudioId: null,
      preferredAudioLang: null,
      preferredSubId: null,
      playbackSpeed: null,
      subtitleDelay: null,
      subtitlePosition: null,
    });
    expect(json<{ item: Record<string, unknown> }>(cleared).item).toMatchObject({
      preferredAudioId: null,
      preferredAudioLang: null,
      preferredSubId: null,
      playbackSpeed: null,
      subtitleDelay: null,
      subtitlePosition: null,
    });
  });

  it("round-trips all playback preferences at both native speed boundaries", async () => {
    const owner = await setupOwner(app);
    const preview = { id: "native-speed-prefs", type: "series", title: "Native speeds" };
    const commonPreferences = {
      preferredAudioId: "audio-jpn",
      preferredAudioLang: "jpn",
      preferredSubId: "sub-eng",
      subtitleDelay: -0.4,
      subtitlePosition: 82,
    };

    for (const [episodeId, playbackSpeed] of [["slow", 0.25], ["fast", 3]] as const) {
      const response = await request(owner, {
        method: "PUT",
        url: "/api/history/native-speed-prefs",
        csrf: true,
        payload: {
          episodeId,
          progressSeconds: 30,
          durationSeconds: 300,
          completed: false,
          preview,
          ...commonPreferences,
          playbackSpeed,
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(json<{ item: Record<string, unknown> }>(response).item).toMatchObject({
        episodeId,
        ...commonPreferences,
        playbackSpeed,
      });
    }
  });

  it("bounds history playback preferences before mutating the row", async () => {
    const owner = await setupOwner(app);
    const base = {
      progressSeconds: 10,
      durationSeconds: 100,
      completed: false,
      preview: { id: "bounded-prefs", type: "movie", title: "Bounded" },
    };
    expect((await request(owner, {
      method: "PUT",
      url: "/api/history/bounded-prefs",
      csrf: true,
      payload: { ...base, preferredAudioLang: "jpn" },
    })).statusCode).toBe(200);

    for (const invalid of [
      { preferredAudioId: "x".repeat(513) },
      { preferredAudioId: "" },
      { preferredAudioLang: "x".repeat(129) },
      { preferredSubId: "x".repeat(513) },
      { preferredSubId: "" },
      { playbackSpeed: 0.249 },
      { playbackSpeed: 3.001 },
      { subtitleDelay: -10.01 },
      { subtitleDelay: 10.01 },
      { subtitlePosition: -0.01 },
      { subtitlePosition: 100.01 },
    ]) {
      const response = await request(owner, {
        method: "PUT",
        url: "/api/history/bounded-prefs",
        csrf: true,
        payload: { ...base, progressSeconds: 20, ...invalid },
      });
      expect(response.statusCode).toBe(400);
    }
    const item = json<{ item: Record<string, unknown> }>(await request(owner, {
      method: "GET",
      url: "/api/history/bounded-prefs",
    })).item;
    expect(item).toMatchObject({ progressSeconds: 10, preferredAudioLang: "jpn" });
  });

  it("exports and imports playback preferences in the optional v1 profile bundle", async () => {
    const owner = await setupOwner(app);
    const saved = await request(owner, {
      method: "PUT",
      url: "/api/history/portable-prefs",
      csrf: true,
      payload: {
        progressSeconds: 20,
        durationSeconds: 100,
        completed: false,
        lastWatched: "2026-10-25T10:00:00.000Z",
        preview: { id: "portable-prefs", type: "movie", title: "Portable" },
        preferredAudioId: "audio-jpn",
        preferredAudioLang: "jpn",
        preferredSubId: null,
        playbackSpeed: 1.5,
        subtitleDelay: -0.4,
        subtitlePosition: 82,
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const bundle = json<{ bundle: { version: 1; history: Array<Record<string, unknown>> } }>(
      await request(owner, { method: "GET", url: "/api/portability/export" }),
    ).bundle;
    expect(bundle.version).toBe(1);
    expect(bundle.history).toContainEqual(expect.objectContaining({
      mediaId: "portable-prefs",
      preferredAudioId: "audio-jpn",
      preferredAudioLang: "jpn",
      preferredSubId: null,
      playbackSpeed: 1.5,
      subtitleDelay: -0.4,
      subtitlePosition: 82,
    }));

    await createProfile(owner, "portable-prefs-member", "portable-password");
    const member = await login(app, "portable-prefs-member", "portable-password");
    const imported = await request(member, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: { mode: "replace", bundle },
    });
    expect(imported.statusCode, imported.body).toBe(200);
    expect(json<{ item: Record<string, unknown> }>(await request(member, {
      method: "GET",
      url: "/api/history/portable-prefs",
    })).item).toMatchObject({
      preferredAudioId: "audio-jpn",
      preferredAudioLang: "jpn",
      preferredSubId: null,
      playbackSpeed: 1.5,
      subtitleDelay: -0.4,
      subtitlePosition: 82,
    });
  });

  it("distinguishes omitted and explicit-null preferences during portable merges", async () => {
    const owner = await setupOwner(app);
    const preview = { id: "portable-merge-prefs", type: "movie", title: "Portable merge" };
    const initialPreferences = {
      preferredAudioId: "audio-jpn",
      preferredAudioLang: "jpn",
      preferredSubId: "sub-eng",
      playbackSpeed: 1.5,
      subtitleDelay: -0.4,
      subtitlePosition: 82,
    };
    await request(owner, {
      method: "PUT",
      url: "/api/history/portable-merge-prefs",
      csrf: true,
      payload: {
        progressSeconds: 20,
        durationSeconds: 100,
        completed: false,
        lastWatched: "2026-10-25T10:00:00.000Z",
        preview,
        ...initialPreferences,
      },
    });
    const exported = json<{ bundle: Record<string, unknown> & { history: Array<Record<string, unknown>> } }>(
      await request(owner, { method: "GET", url: "/api/portability/export" }),
    ).bundle;
    const omitted = structuredClone(exported);
    const omittedRow = omitted.history.find(
      (row) => row.mediaId === "portable-merge-prefs",
    )!;
    omittedRow.progressSeconds = 40;
    omittedRow.lastWatched = "2026-10-25T11:00:00.000Z";
    for (const key of Object.keys(initialPreferences)) delete omittedRow[key];
    expect((await request(owner, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: { mode: "merge", bundle: omitted },
    })).statusCode).toBe(200);
    const afterOmission = json<{ item: Record<string, unknown> }>(await request(owner, {
      method: "GET",
      url: "/api/history/portable-merge-prefs",
    })).item;
    expect(afterOmission).toMatchObject({ progressSeconds: 40, ...initialPreferences });

    const cleared = structuredClone(omitted);
    const clearedRow = cleared.history.find(
      (row) => row.mediaId === "portable-merge-prefs",
    )!;
    clearedRow.progressSeconds = 60;
    clearedRow.lastWatched = "2026-10-25T12:00:00.000Z";
    Object.assign(clearedRow, {
      preferredAudioId: null,
      preferredAudioLang: null,
      preferredSubId: null,
      playbackSpeed: null,
      subtitleDelay: null,
      subtitlePosition: null,
    });
    expect((await request(owner, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: { mode: "merge", bundle: cleared },
    })).statusCode).toBe(200);
    expect(json<{ item: Record<string, unknown> }>(await request(owner, {
      method: "GET",
      url: "/api/history/portable-merge-prefs",
    })).item).toMatchObject({
      progressSeconds: 60,
      preferredAudioId: null,
      preferredAudioLang: null,
      preferredSubId: null,
      playbackSpeed: null,
      subtitleDelay: null,
      subtitlePosition: null,
    });
  });

  it("persists queued next episodes through history, portability, and profile isolation", async () => {
    const owner = await setupOwner(app);
    const preview = { id: "series-queue", type: "series", title: "Queued series" };
    const save = async (episodeId: string, lastWatched: string) => {
      const response = await request(owner, {
        method: "PUT",
        url: "/api/history/series-queue",
        csrf: true,
        payload: {
          episodeId,
          progressSeconds: 0,
          durationSeconds: null,
          completed: false,
          queuedNext: true,
          lastWatched,
          preview,
        },
      });
      expect(response.statusCode).toBe(200);
    };

    await request(owner, {
      method: "PUT",
      url: "/api/history/opened-only",
      csrf: true,
      payload: {
        progressSeconds: 0,
        durationSeconds: null,
        completed: false,
        lastWatched: "2026-07-25T10:01:00.000Z",
        preview: { id: "opened-only", type: "movie", title: "Opened only" },
      },
    });
    await save("s1e2", "2026-07-25T10:02:00.000Z");
    await save("s1e3", "2026-07-25T10:03:00.000Z");

    const exact = json<{ item: { episodeId: string; queuedNext: boolean } | null }>(
      await request(owner, { method: "GET", url: "/api/history/series-queue?episodeId=s1e3" }),
    );
    expect(exact.item).toMatchObject({ episodeId: "s1e3", queuedNext: true });
    expect(
      json<{ item: unknown | null }>(
        await request(owner, { method: "GET", url: "/api/history/series-queue?episodeId=s1e2" }),
      ).item,
    ).toBeNull();

    const continueWatching = json<{
      items: Array<{ mediaId: string; episodeId: string | null; queuedNext: boolean }>;
    }>(
      await request(owner, { method: "GET", url: "/api/history?view=continue-watching" }),
    );
    expect(continueWatching.items).toEqual([
      expect.objectContaining({ mediaId: "series-queue", episodeId: "s1e3", queuedNext: true }),
    ]);

    const listed = json<{ items: Array<{ mediaId: string; episodeId: string | null; queuedNext: boolean }> }>(
      await request(owner, { method: "GET", url: "/api/history" }),
    );
    expect(listed.items).toContainEqual(
      expect.objectContaining({ mediaId: "series-queue", episodeId: "s1e3", queuedNext: true }),
    );

    const bundle = json<{
      bundle: { history: Array<{ mediaId: string; episodeId: string | null; queuedNext: boolean }> };
    }>(await request(owner, { method: "GET", url: "/api/portability/export" })).bundle;
    expect(bundle.history).toContainEqual(
      expect.objectContaining({ mediaId: "series-queue", episodeId: "s1e3", queuedNext: true }),
    );

    await createProfile(owner, "queue-member", "queue-member-password");
    const member = await login(app, "queue-member", "queue-member-password");
    expect(
      json<{ item: unknown | null }>(
        await request(member, { method: "GET", url: "/api/history/series-queue?episodeId=s1e3" }),
      ).item,
    ).toBeNull();

    const imported = await request(member, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: { mode: "merge", bundle },
    });
    expect(imported.statusCode, imported.body).toBe(200);
    expect(
      json<{ item: { episodeId: string; queuedNext: boolean } | null }>(
        await request(member, { method: "GET", url: "/api/history/series-queue?episodeId=s1e3" }),
      ).item,
    ).toMatchObject({ episodeId: "s1e3", queuedNext: true });
  });

  it("keeps a started next episode in Continue Watching until it has a real resume point", async () => {
    const owner = await setupOwner(app);
    const preview = { id: "series-start", type: "series", title: "Started series" };
    const put = (payload: Record<string, unknown>) =>
      request(owner, {
        method: "PUT",
        url: "/api/history/series-start",
        csrf: true,
        payload: { episodeId: "s1e3", completed: false, preview, ...payload },
      });
    const continuing = async () =>
      json<{ items: Array<{ mediaId: string; episodeId: string | null; queuedNext: boolean }> }>(
        await request(owner, { method: "GET", url: "/api/history?view=continue-watching" }),
      ).items.filter((item) => item.mediaId === "series-start");

    expect((await put({ progressSeconds: 0, durationSeconds: null, queuedNext: true })).statusCode).toBe(200);
    // Played for 4 seconds of 300 and closed: still queued, still listed.
    const started = json<{ item: { queuedNext: boolean; progressSeconds: number } }>(
      await put({ progressSeconds: 4, durationSeconds: 300 }),
    );
    expect(started.item).toMatchObject({ queuedNext: true, progressSeconds: 4 });
    expect(await continuing()).toEqual([
      expect.objectContaining({ episodeId: "s1e3", queuedNext: true }),
    ]);
    // The TV can play for a while before it learns the length.
    expect((await put({ progressSeconds: 0, durationSeconds: null, queuedNext: true, episodeId: "s1e4" })).statusCode).toBe(200);
    const unknownLength = json<{ item: { queuedNext: boolean } }>(
      await put({ progressSeconds: 40, durationSeconds: null, episodeId: "s1e4" }),
    );
    expect(unknownLength.item.queuedNext).toBe(true);
    expect(await continuing()).toEqual([
      expect.objectContaining({ episodeId: "s1e4", queuedNext: true }),
    ]);
    expect((await put({ progressSeconds: 4, durationSeconds: 300, queuedNext: true })).statusCode).toBe(200);
    // Past the first 2%, it is an ordinary resume.
    const resumed = json<{ item: { queuedNext: boolean } }>(
      await put({ progressSeconds: 30, durationSeconds: 300 }),
    );
    expect(resumed.item.queuedNext).toBe(false);
    expect(await continuing()).toEqual([
      expect.objectContaining({ episodeId: "s1e3", queuedNext: false }),
    ]);
    // A finished episode is never queued.
    expect((await put({ progressSeconds: 0, durationSeconds: null, queuedNext: true })).statusCode).toBe(200);
    const finished = json<{ item: { queuedNext: boolean; completed: boolean } }>(
      await put({ progressSeconds: 300, durationSeconds: 300, completed: true }),
    );
    expect(finished.item).toMatchObject({ queuedNext: false, completed: true });
  });

  it("keeps a real resume over newer imported queues and prunes stale queue targets", async () => {
    const owner = await setupOwner(app);
    const preview = { id: "resume-series", type: "series", title: "Resume series" };
    const realResume = await request(owner, {
      method: "PUT",
      url: "/api/history/resume-series",
      csrf: true,
      payload: {
        episodeId: "s1e2",
        progressSeconds: 120,
        durationSeconds: 1_200,
        completed: false,
        lastWatched: "2026-07-20T10:00:00.000Z",
        preview,
      },
    });
    expect(realResume.statusCode).toBe(200);

    const history = (mediaId: string, episodeId: string, queuedNext: boolean, lastWatched: string) => ({
      mediaId,
      episodeId,
      progressSeconds: 0,
      durationSeconds: null,
      completed: false,
      queuedNext,
      lastWatched,
      streamQuality: null,
      preview: { id: mediaId, type: "series", title: mediaId },
    });
    const imported = await request(owner, {
      method: "POST",
      url: "/api/portability/import",
      csrf: true,
      payload: {
        mode: "merge",
        bundle: {
          product: "YAWF Stream",
          format: "yawf-profile-portable",
          version: 1,
          createdAt: "2026-07-25T10:00:00.000Z",
          settings: [],
          watchlist: [],
          history: [
            history("resume-series", "s1e2", true, "2026-07-25T10:00:00.000Z"),
            history("stale-series", "s1e1", true, "2026-07-24T10:00:00.000Z"),
            history("stale-series", "s1e2", true, "2026-07-25T10:00:00.000Z"),
          ],
          folders: [],
          library: [],
        },
      },
    });
    expect(imported.statusCode, imported.body).toBe(200);

    const resumeEntries = json<{
      items: Array<{ episodeId: string | null; progressSeconds: number; durationSeconds: number | null; queuedNext: boolean; lastWatched: string }>;
    }>(await request(owner, { method: "GET", url: "/api/history/resume-series/entries" }));
    expect(resumeEntries.items).toEqual([
      expect.objectContaining({
        episodeId: "s1e2",
        progressSeconds: 120,
        durationSeconds: 1_200,
        queuedNext: false,
        lastWatched: "2026-07-20T10:00:00.000Z",
      }),
    ]);

    const staleEntries = json<{ items: Array<{ episodeId: string | null; queuedNext: boolean }> }>(
      await request(owner, { method: "GET", url: "/api/history/stale-series/entries" }),
    );
    expect(staleEntries.items).toEqual([
      expect.objectContaining({ episodeId: "s1e2", queuedNext: true }),
    ]);
  });

  it.each([
    ["an explicit null duration", { durationSeconds: null }, "durationnull"],
    ["an omitted duration", {}, "durationomitted"],
  ])("preserves a known duration when a progress write has %s", async (
    _label,
    unknownDuration,
    profileName,
  ) => {
    const owner = await setupOwner(app);
    await createProfile(owner, profileName, "viewer-password");
    const other = await login(app, profileName, "viewer-password");
    const save = async (
      client: TestClient,
      id: string,
      payload: Record<string, unknown>,
    ) => {
      const response = await request(client, {
        method: "PUT",
        url: `/api/history/${id}`,
        csrf: true,
        payload: { ...payload, preview: { id } },
      });
      expect(response.statusCode, response.body).toBe(200);
    };
    const read = async (client: TestClient, id: string, episodeId?: string) =>
      json<{
        item: {
          progressSeconds: number;
          durationSeconds: number | null;
        } | null;
      }>(await request(client, {
        method: "GET",
        url: `/api/history/${id}${episodeId == null ? "" : `?episodeId=${episodeId}`}`,
      })).item;

    const unknownId = `unknown-start-${profileName}`;
    await save(owner, unknownId, { progressSeconds: 1, ...unknownDuration });
    expect(await read(owner, unknownId)).toMatchObject({ durationSeconds: null });

    const replacementId = `duration-replacement-${profileName}`;
    await save(owner, replacementId, { progressSeconds: 10, durationSeconds: 100 });
    await save(owner, replacementId, { progressSeconds: 30, durationSeconds: 300 });
    expect(await read(owner, replacementId)).toMatchObject({ durationSeconds: 300 });

    const zero = await request(owner, {
      method: "PUT",
      url: `/api/history/invalid-zero-${profileName}`,
      csrf: true,
      payload: {
        progressSeconds: 1,
        durationSeconds: 0,
        preview: { id: `invalid-zero-${profileName}` },
      },
    });
    expect(zero.statusCode).toBe(400);

    const scopedId = `episode-scope-${profileName}`;
    await save(owner, scopedId, {
      episodeId: "s1e1",
      progressSeconds: 10,
      durationSeconds: 222,
    });
    await save(owner, scopedId, {
      episodeId: "s1e2",
      progressSeconds: 2,
      ...unknownDuration,
    });
    expect(await read(owner, scopedId, "s1e1")).toMatchObject({ durationSeconds: 222 });
    expect(await read(owner, scopedId, "s1e2")).toMatchObject({ durationSeconds: null });

    const isolatedId = `profile-isolated-${profileName}`;
    await save(owner, isolatedId, { progressSeconds: 10, durationSeconds: 111 });
    await save(other, isolatedId, { progressSeconds: 2, ...unknownDuration });
    expect(await read(owner, isolatedId)).toMatchObject({ durationSeconds: 111 });
    expect(await read(other, isolatedId)).toMatchObject({ durationSeconds: null });

    const retainedId = `duration-retained-${profileName}`;
    await save(owner, retainedId, { progressSeconds: 10, durationSeconds: 200 });
    await save(owner, retainedId, { progressSeconds: 20, ...unknownDuration });
    expect(await read(owner, retainedId)).toMatchObject({
      progressSeconds: 20,
      durationSeconds: 200,
    });
    const continueRows = json<{ items: Array<{ mediaId: string }> }>(
      await request(owner, {
        method: "GET",
        url: "/api/history?view=continue-watching&limit=20",
      }),
    );
    expect(continueRows.items.some((item) => item.mediaId === retainedId)).toBe(true);
  });

  it("returns the newest 20 continue-watching rows at the strict resume boundaries", async () => {
    const owner = await setupOwner(app);
    const saveHistory = async (
      mediaId: string,
      progressSeconds: number,
      durationSeconds: number | null,
      minute: number,
      completed = false,
    ) => {
      const response = await request(owner, {
        method: "PUT",
        url: `/api/history/${mediaId}`,
        csrf: true,
        payload: {
          progressSeconds,
          durationSeconds,
          completed,
          lastWatched: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
          preview: { id: mediaId, type: "movie", title: mediaId },
        },
      });
      expect(response.statusCode).toBe(200);
    };

    for (let index = 0; index < 25; index += 1) {
      await saveHistory(`resume-${index}`, 50, 100, index);
    }
    await saveHistory("under-95", 94.9999, 100, 25);
    await saveHistory("over-2", 2.0001, 100, 26);
    await saveHistory("at-2", 2, 100, 27);
    await saveHistory("at-95", 95, 100, 28);
    await saveHistory("viewed-only", 0, null, 29);
    await saveHistory("finished", 100, 100, 30, true);
    // Marked watched by hand part way through: it keeps its resume point.
    await saveHistory("marked-midway", 50, 100, 31, true);

    const response = await request(owner, {
      method: "GET",
      url: "/api/history?view=continue-watching&limit=200",
    });
    expect(response.statusCode).toBe(200);
    const body = json<{
      view: string;
      items: Array<{ mediaId: string }>;
    }>(response);
    expect(body.view).toBe("continue-watching");
    expect(body.items.map((item) => item.mediaId)).toEqual([
      "marked-midway",
      "over-2",
      "under-95",
      ...Array.from({ length: 17 }, (_, index) => `resume-${24 - index}`),
    ]);
    expect(body.items).toHaveLength(20);
    expect(Buffer.byteLength(response.body, "utf8")).toBeLessThanOrEqual(65_536);

    const normal = json<{ view?: string; items: Array<{ mediaId: string }> }>(
      await request(owner, { method: "GET", url: "/api/history?limit=3" }),
    );
    expect(normal.view).toBeUndefined();
    expect(normal.items.map((item) => item.mediaId)).toEqual([
      "marked-midway",
      "finished",
      "viewed-only",
    ]);
  });

  it("keeps the continue-watching response within 64 KiB as a newest prefix", async () => {
    const owner = await setupOwner(app);
    const newestFirst = Array.from({ length: 20 }, (_, index) => `large-${19 - index}`);
    for (let index = 0; index < 20; index += 1) {
      const mediaId = `large-${index}`;
      const response = await request(owner, {
        method: "PUT",
        url: `/api/history/${mediaId}`,
        csrf: true,
        payload: {
          progressSeconds: 50,
          durationSeconds: 100,
          completed: false,
          lastWatched: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
          preview: { id: mediaId, type: "movie", title: "x".repeat(6_000) },
          preferredAudioId: "a".repeat(512),
          preferredAudioLang: "j".repeat(128),
          preferredSubId: "s".repeat(512),
          playbackSpeed: 2,
          subtitleDelay: -10,
          subtitlePosition: 100,
        },
      });
      expect(response.statusCode).toBe(200);
    }

    const response = await request(owner, {
      method: "GET",
      url: "/api/history?view=continue-watching&limit=20",
    });
    const body = json<{ view: string; items: Array<{ mediaId: string }> }>(response);
    const ids = body.items.map((item) => item.mediaId);

    expect(response.statusCode).toBe(200);
    expect(body.view).toBe("continue-watching");
    expect(Buffer.byteLength(response.body, "utf8")).toBeLessThanOrEqual(65_536);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThan(20);
    expect(ids).toEqual(newestFirst.slice(0, ids.length));
  });

  it("does not audit routine resume-position updates", async () => {
    const owner = await setupOwner(app);
    const before = json<{ events: Array<{ action: string }> }>(
      await request(owner, { method: "GET", url: "/api/admin/audit-log" }),
    ).events;

    const response = await request(owner, {
      method: "PUT",
      url: "/api/history/tt-resume",
      csrf: true,
      payload: {
        progressSeconds: 30,
        durationSeconds: 120,
        completed: false,
        preview: { id: "tt-resume", title: "Resume title" },
      },
    });
    expect(response.statusCode).toBe(200);

    const after = json<{ events: Array<{ action: string }> }>(
      await request(owner, { method: "GET", url: "/api/admin/audit-log" }),
    ).events;
    expect(after).toEqual(before);
    expect(after.some((event) => event.action === "history.upsert")).toBe(false);
  });

  describe("disk-backed admin health", () => {
    let tempDir = "";
    let healthApp: FastifyInstance | null = null;
    let database: DatabaseSync | null = null;
    const databasePath = () => join(tempDir, "database.sqlite");

    // Cold native storage admission is setup, not part of the capped-query body.
    // Keep the existing hook deadline and the test's default five-second deadline.
    beforeEach(async () => {
      tempDir = "";
      healthApp = null;
      database = null;
      tempDir = mkdtempSync(join(tmpdir(), "yawf-stream-health-test-"));
      healthApp = await buildApp({
        config: {
          databasePath: databasePath(),
          dataDir: tempDir,
          secretKey: randomBytes(32),
          cookieSecure: false,
          logger: false,
          allowRawStreamUrls: true,
        },
      });
    });

    afterEach(async () => {
      database?.close();
      await healthApp?.close();
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it("caps the admin health audit-event count at 10,000", async () => {
      const owner = await setupOwner(healthApp!);
      database = new DatabaseSync(databasePath());
      database.exec("DELETE FROM audit_log");
      const insert = database.prepare(
        `INSERT INTO audit_log
         (id, actor_user_id, actor_profile_id, action, target_type, target_id, metadata_json, created_at)
         VALUES (?, NULL, NULL, 'test', NULL, NULL, NULL, ?)`,
      );
      const createdAt = new Date().toISOString();
      const seed = database.prepare(
        `WITH digits(value) AS (
           VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8), (9)
         ), audit_ids(value) AS (
           SELECT ones.value
                + tens.value * 10
                + hundreds.value * 100
                + thousands.value * 1000
           FROM digits AS ones
           CROSS JOIN digits AS tens
           CROSS JOIN digits AS hundreds
           CROSS JOIN digits AS thousands
         )
         INSERT INTO audit_log
           (id, actor_user_id, actor_profile_id, action, target_type, target_id, metadata_json, created_at)
         SELECT 'audit-' || value, NULL, NULL, 'test', NULL, NULL, NULL, ?
         FROM audit_ids
         WHERE value < 9999`,
      );
      expect(seed.run(createdAt).changes).toBe(9_999);

      const belowCap = json<{ counts: { auditEvents: number } }>(
        await request(owner, { method: "GET", url: "/api/admin/health" }),
      );
      expect(belowCap.counts.auditEvents).toBe(9_999);

      insert.run("audit-9999", createdAt);
      insert.run("audit-10000", createdAt);
      const atCap = json<{ counts: { auditEvents: number } }>(
        await request(owner, { method: "GET", url: "/api/admin/health" }),
      );
      expect(atCap.counts.auditEvents).toBe(10_000);
    });
  });

  it("reports the active hardware transcoder and playback capability matrix", async () => {
    const hardwareApp = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        cookieSecure: false,
        logger: false,
        allowRawStreamUrls: true,
        enableTranscode: true,
        transcodeVideoEncoder: "h264_nvenc",
      },
      transcoder: {
        ...makeFakeTranscoder(),
        async capabilities() {
          return {
            toneMapping: true,
            videoEncoders: ["libx264", "h264_nvenc"],
            subtitleSidecar: true,
          };
        },
      },
    });
    try {
      const owner = await setupOwner(hardwareApp);
      const health = json<{
        transcode: {
          enabled: boolean;
          ready: boolean;
          configuredEncoder: string;
          activeEncoder: string | null;
          availableVideoEncoders: string[];
          adaptive: boolean;
          qualities: string[];
          seekOffset: boolean;
          subtitleSidecar: boolean;
          audioTrackSelection: boolean;
          toneMapping: boolean;
        };
      }>(
        await request(owner, {
          method: "GET",
          url: "/api/admin/health",
        }),
      );
      expect(health.transcode).toEqual({
        enabled: true,
        ready: true,
        configuredEncoder: "h264_nvenc",
        activeEncoder: "h264_nvenc",
        availableVideoEncoders: ["libx264", "h264_nvenc"],
        adaptive: true,
        qualities: ["auto", "1080p", "720p", "480p", "360p"],
        seekOffset: true,
        subtitleSidecar: true,
        audioTrackSelection: false,
        toneMapping: true,
      });
    } finally {
      await hardwareApp.close();
    }
  });

  it("seeds system folders and supports folder + entry CRUD with DexieStore parity", async () => {
    const owner = await setupOwner(app);

    // System folders are seeded lazily on first read: 3 roots + Watched + Release Wait.
    const folders0 = json<{
      folders: Array<{ id: string; folderKind: string; isSystem: boolean; name: string }>;
    }>(await request(owner, { method: "GET", url: "/api/library/folders" })).folders;
    expect(folders0.map((f) => f.folderKind).sort()).toEqual([
      "release_wait",
      "system_root",
      "system_root",
      "system_root",
      "watched",
    ]);
    expect(folders0.every((f) => f.isSystem)).toBe(true);
    const favRootId = folders0.find((f) => f.folderKind === "system_root" && f.name === "Library")!.id;

    // No CSRF → 403 on a write.
    expect(
      (await request(owner, { method: "PUT", url: "/api/library/m1", payload: { listType: "favorites", preview: { id: "m1" } } })).statusCode,
    ).toBe(403);

    // Create folder under favorites (manual, non-system).
    const created = json<{ folder: { id: string; name: string; folderKind: string; isSystem: boolean } }>(
      await request(owner, { method: "POST", url: "/api/library/folders", csrf: true, payload: { name: "Action", listType: "favorites" } }),
    ).folder;
    expect(created).toMatchObject({ name: "Action", folderKind: "manual", isSystem: false });
    const actionId = created.id;

    // Duplicate name disambiguates to "Action (2)".
    expect(
      json<{ folder: { name: string } }>(
        await request(owner, { method: "POST", url: "/api/library/folders", csrf: true, payload: { name: "Action", listType: "favorites" } }),
      ).folder.name,
    ).toBe("Action (2)");

    // Folders unsupported for watchlist.
    expect(
      (await request(owner, { method: "POST", url: "/api/library/folders", csrf: true, payload: { name: "x", listType: "watchlist" } })).statusCode,
    ).toBe(400);

    // Add to the manual folder; add another with no folderId → defaults to favorites root.
    const e1 = json<{ entry: { id: string; folderId: string } }>(
      await request(owner, { method: "PUT", url: "/api/library/m1", csrf: true, payload: { listType: "favorites", folderId: actionId, preview: { id: "m1", title: "M1" } } }),
    ).entry;
    expect(e1.folderId).toBe(actionId);
    const e3 = json<{ entry: { folderId: string } }>(
      await request(owner, { method: "PUT", url: "/api/library/m3", csrf: true, payload: { listType: "favorites", preview: { id: "m3" } } }),
    ).entry;
    expect(e3.folderId).toBe(favRootId);

    // Dedup + COALESCE: re-add m1 to the same folder updates in place; addedAt preserved.
    const e1b = json<{ entry: { id: string; customListName: string | null } }>(
      await request(owner, { method: "PUT", url: "/api/library/m1", csrf: true, payload: { listType: "favorites", folderId: actionId, customListName: "Fav", preview: { id: "m1", title: "M1b" } } }),
    ).entry;
    expect(e1b.id).toBe(e1.id);
    expect(e1b.customListName).toBe("Fav");

    // An explicit addedAt on re-add wins (DexieStore parity); omitting it keeps
    // the existing value (already covered by the m1 dedup above).
    expect(
      json<{ entry: { addedAt: string } }>(
        await request(owner, { method: "PUT", url: "/api/library/m3", csrf: true, payload: { listType: "favorites", addedAt: "2030-01-01T00:00:00.000Z", preview: { id: "m3" } } }),
      ).entry.addedAt,
    ).toBe("2030-01-01T00:00:00.000Z");
    expect(
      json<{ items: Array<{ mediaId: string }> }>(
        await request(owner, { method: "GET", url: "/api/library?listType=favorites" }),
      ).items.map((e) => e.mediaId).sort(),
    ).toEqual(["m1", "m3"]);

    // Remove an entry.
    await request(owner, { method: "DELETE", url: `/api/library/entry/${e1.id}`, csrf: true });
    expect(
      json<{ items: Array<{ mediaId: string }> }>(
        await request(owner, { method: "GET", url: "/api/library?listType=favorites" }),
      ).items.map((e) => e.mediaId),
    ).toEqual(["m3"]);

    // Delete system folder → 400; delete manual → 200; delete missing → 200 (no-op).
    expect((await request(owner, { method: "DELETE", url: `/api/library/folders/${favRootId}`, csrf: true })).statusCode).toBe(400);
    expect((await request(owner, { method: "DELETE", url: `/api/library/folders/${actionId}`, csrf: true })).statusCode).toBe(200);
    expect((await request(owner, { method: "DELETE", url: "/api/library/folders/nope", csrf: true })).statusCode).toBe(200);
  });

  it("re-parents entries to the system root on folder delete, deduping collisions", async () => {
    const owner = await setupOwner(app);
    const favRootId = json<{ folders: Array<{ id: string; folderKind: string }> }>(
      await request(owner, { method: "GET", url: "/api/library/folders?listType=favorites" }),
    ).folders.find((f) => f.folderKind === "system_root")!.id;
    const actionId = json<{ folder: { id: string } }>(
      await request(owner, { method: "POST", url: "/api/library/folders", csrf: true, payload: { name: "Action", listType: "favorites" } }),
    ).folder.id;

    // m1 lives in both Action and the root (collision); m9 only in Action.
    await request(owner, { method: "PUT", url: "/api/library/m1", csrf: true, payload: { listType: "favorites", folderId: actionId, preview: { id: "m1" } } });
    await request(owner, { method: "PUT", url: "/api/library/m1", csrf: true, payload: { listType: "favorites", folderId: favRootId, preview: { id: "m1" } } });
    await request(owner, { method: "PUT", url: "/api/library/m9", csrf: true, payload: { listType: "favorites", folderId: actionId, preview: { id: "m9" } } });

    await request(owner, { method: "DELETE", url: `/api/library/folders/${actionId}`, csrf: true });

    const items = json<{ items: Array<{ mediaId: string; folderId: string }> }>(
      await request(owner, { method: "GET", url: "/api/library?listType=favorites" }),
    ).items;
    expect(items.filter((e) => e.mediaId === "m1")).toHaveLength(1); // collision deduped
    expect(items.find((e) => e.mediaId === "m9")?.folderId).toBe(favRootId); // re-parented
  });

  it("isolates library + folders per profile (no IDOR)", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "carol", "carol-password");
    const carol = await login(app, "carol", "carol-password");

    const fA = json<{ folder: { id: string } }>(
      await request(owner, { method: "POST", url: "/api/library/folders", csrf: true, payload: { name: "Owner Folder", listType: "favorites" } }),
    ).folder;
    const eA = json<{ entry: { id: string } }>(
      await request(owner, { method: "PUT", url: "/api/library/o1", csrf: true, payload: { listType: "favorites", folderId: fA.id, preview: { id: "o1" } } }),
    ).entry;

    // Carol sees none of owner's rows.
    expect(json<{ items: unknown[] }>(await request(carol, { method: "GET", url: "/api/library?listType=favorites" })).items).toHaveLength(0);
    expect(
      json<{ folders: Array<{ name: string }> }>(await request(carol, { method: "GET", url: "/api/library/folders?listType=favorites" })).folders.some((f) => f.name === "Owner Folder"),
    ).toBe(false);
    expect(json<{ items: unknown[] }>(await request(carol, { method: "GET", url: `/api/library/folder/${fA.id}` })).items).toHaveLength(0);

    // Carol's deletes can't touch owner's rows.
    await request(carol, { method: "DELETE", url: `/api/library/entry/${eA.id}`, csrf: true });
    await request(carol, { method: "DELETE", url: `/api/library/folders/${fA.id}`, csrf: true });
    expect(json<{ items: unknown[] }>(await request(owner, { method: "GET", url: "/api/library?listType=favorites" })).items).toHaveLength(1);
    expect(
      json<{ folders: Array<{ name: string }> }>(await request(owner, { method: "GET", url: "/api/library/folders?listType=favorites" })).folders.some((f) => f.name === "Owner Folder"),
    ).toBe(true);
  });

  it("saveFolder validates parentId: unknown or cross-profile → 400 (no 500, no IDOR re-parent)", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "dave", "dave-password");
    const dave = await login(app, "dave", "dave-password");

    const ownerFolderId = json<{ folder: { id: string } }>(
      await request(owner, { method: "POST", url: "/api/library/folders", csrf: true, payload: { name: "Owner", listType: "favorites" } }),
    ).folder.id;
    const daveFolderId = json<{ folder: { id: string } }>(
      await request(dave, { method: "POST", url: "/api/library/folders", csrf: true, payload: { name: "Dave", listType: "favorites" } }),
    ).folder.id;

    const saveBody = (parentId: string | null) => ({
      name: "Renamed",
      parentId,
      listType: "favorites",
      folderKind: "manual",
      isSystem: false,
      createdAt: "2020-01-01T00:00:00.000Z",
      updatedAt: "2020-01-01T00:00:00.000Z",
    });

    // Unknown parent → clean 400 (not a raw FK 500).
    expect(
      (await request(dave, { method: "PUT", url: `/api/library/folders/${daveFolderId}`, csrf: true, payload: saveBody("does-not-exist") })).statusCode,
    ).toBe(400);
    // Another profile's folder as parent → 400 (no cross-profile re-parent).
    expect(
      (await request(dave, { method: "PUT", url: `/api/library/folders/${daveFolderId}`, csrf: true, payload: saveBody(ownerFolderId) })).statusCode,
    ).toBe(400);
    // Valid same-profile rename (no parent) → 200.
    expect(
      (await request(dave, { method: "PUT", url: `/api/library/folders/${daveFolderId}`, csrf: true, payload: saveBody(null) })).statusCode,
    ).toBe(200);
  });

  it("server AI recommend: requires a key, enforces auth + CSRF, and parses provider output", async () => {
    const owner = await setupOwner(app);

    // No AI credential configured → 400 with the configure message.
    const noKey = await request(owner, {
      method: "POST",
      url: "/api/ai/recommend",
      csrf: true,
      payload: { prompt: "cozy mysteries" },
    });
    expect(noKey.statusCode).toBe(400);
    expect(json<{ error: string }>(noKey).error).toMatch(/configure an ai provider/i);

    // Missing CSRF → 403; unauthenticated → 401.
    expect(
      (await request(owner, { method: "POST", url: "/api/ai/recommend", payload: { prompt: "x" } })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: "POST", url: "/api/ai/recommend", payload: { prompt: "x" } })).statusCode,
    ).toBe(401);

    // Store a server-wide Anthropic key and stub the upstream. The stub echoes the
    // x-api-key it received back as the recommendation title, so the assertion also
    // proves which credential the server selected.
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "anthropic", value: "sk-server", label: "AI" },
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("https://api.anthropic.com")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const text = JSON.stringify({
          recommendations: [{ title: `key:${headers["x-api-key"]}`, year: 2014, reason: "r", score: 0.9 }],
        });
        return new Response(
          JSON.stringify({ content: [{ type: "text", text }], model: "claude-haiku-4-5", usage: { input_tokens: 5, output_tokens: 7 } }),
          { status: 200 },
        );
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const ok = await request(owner, {
        method: "POST",
        url: "/api/ai/recommend",
        csrf: true,
        payload: { prompt: "mind-bending sci-fi" },
      });
      expect(ok.statusCode).toBe(200);
      const recs = json<{ recommendations: Array<{ title: string; year: number }> }>(ok).recommendations;
      expect(recs).toHaveLength(1);
      expect(recs[0].title).toBe("key:sk-server");
      expect(recs[0].year).toBe(2014);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server AI: a profile-scoped key overrides the server key for that profile only", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "carol", "carol-password");
    const carol = await login(app, "carol", "carol-password");

    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "anthropic", value: "sk-server", label: "AI" },
    });
    await request(carol, {
      method: "PUT",
      url: "/api/profile/credentials",
      csrf: true,
      payload: { provider: "anthropic", value: "sk-carol", label: "AI" },
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("https://api.anthropic.com")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const text = JSON.stringify({
          recommendations: [{ title: headers["x-api-key"], year: 2000, reason: "r", score: 0.5 }],
        });
        return new Response(JSON.stringify({ content: [{ type: "text", text }], model: "m" }), { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const ownerTitle = json<{ recommendations: Array<{ title: string }> }>(
        await request(owner, { method: "POST", url: "/api/ai/recommend", csrf: true, payload: { prompt: "x" } }),
      ).recommendations[0].title;
      const carolTitle = json<{ recommendations: Array<{ title: string }> }>(
        await request(carol, { method: "POST", url: "/api/ai/recommend", csrf: true, payload: { prompt: "x" } }),
      ).recommendations[0].title;
      expect(ownerTitle).toBe("sk-server"); // owner falls back to the shared server key
      expect(carolTitle).toBe("sk-carol"); // carol's profile override wins for carol
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server AI: maps an upstream provider failure to 502", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "anthropic", value: "sk", label: "AI" },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("https://api.anthropic.com")) return new Response("upstream boom", { status: 500 });
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const res = await request(owner, { method: "POST", url: "/api/ai/recommend", csrf: true, payload: { prompt: "x" } });
      expect(res.statusCode).toBe(502);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server AI curate: resolves AI titles via TMDB and counts unmatched", async () => {
    const owner = await setupOwner(app);
    for (const cred of [
      { provider: "anthropic", value: "sk", label: "AI" },
      { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    ]) {
      await request(owner, { method: "PUT", url: "/api/admin/credentials", csrf: true, payload: cred });
    }

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.anthropic.com")) {
        const text = JSON.stringify({
          recommendations: [
            { title: "Inception", year: 2010, reason: "r", score: 0.9 },
            { title: "Nonexistent Film 9000", year: 1900, reason: "r", score: 0.4 },
          ],
        });
        return new Response(JSON.stringify({ content: [{ type: "text", text }], model: "m" }), { status: 200 });
      }
      if (u.startsWith("https://api.themoviedb.org")) {
        const query = new URL(u).searchParams.get("query") ?? "";
        const results = query.startsWith("Inception")
          ? [{ id: 27205, media_type: "movie", title: "Inception", release_date: "2010-07-16", poster_path: "/p.jpg", vote_average: 8.3 }]
          : [];
        return new Response(JSON.stringify({ page: 1, total_pages: 1, total_results: results.length, results }), { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const res = await request(owner, { method: "POST", url: "/api/ai/curate", csrf: true, payload: { prompt: "heist" } });
      expect(res.statusCode).toBe(200);
      const out = json<{ items: Array<{ id: string; title: string }>; unmatched: number }>(res);
      expect(out.items).toHaveLength(1);
      expect(out.items[0].title).toBe("Inception");
      expect(out.items[0].id).toBe("tmdb-27205");
      expect(out.unmatched).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server metadata: reuses TMDB catalog reads across HTTP requests", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });

    const originalFetch = globalThis.fetch;
    let tmdbCalls = 0;
    globalThis.fetch = (async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.themoviedb.org")) {
        tmdbCalls += 1;
        const parsed = new URL(u);
        const isTV = parsed.pathname.includes("/tv/");
        const item = isTV
          ? {
              id: 2000 + tmdbCalls,
              name: "Cached Series",
              first_air_date: "2026-01-01",
              backdrop_path: "/series.jpg",
              vote_average: 7.4,
            }
          : {
              id: 1000 + tmdbCalls,
              title: "Cached Movie",
              release_date: "2026-01-01",
              backdrop_path: "/movie.jpg",
              vote_average: 8.1,
            };
        return new Response(
          JSON.stringify({
            page: 1,
            total_pages: 1,
            total_results: 1,
            results: [item],
          }),
          { status: 200 },
        );
      }
      return originalFetch(url, init);
    }) as typeof fetch;

    try {
      const first = await request(owner, { method: "GET", url: "/api/discover/home" });
      expect(first.statusCode).toBe(200);
      expect(tmdbCalls).toBe(6);

      const second = await request(owner, { method: "GET", url: "/api/discover/home" });
      expect(second.statusCode).toBe(200);
      expect(tmdbCalls).toBe(6);
      expect(json<{ hero: { title: string } | null }>(second).hero?.title).toBe("Cached Movie");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server search returns the Bleach continuation shortcut without a standalone TMDB record", async () => {
    const owner = await setupOwner(app);
    const q = encodeURIComponent("bleach thousand year blood war");
    expect((await app.inject({ method: "GET", url: `/api/search?q=${q}` })).statusCode).toBe(401);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });
    const originalFetch = globalThis.fetch;
    const paths: string[] = [];
    globalThis.fetch = (async (url) => {
      const path = new URL(String(url)).pathname;
      paths.push(path);
      return Response.json(path === "/3/tv/30984" ? {
        id: 30984, name: "Bleach", first_air_date: "2004-10-05",
        external_ids: { imdb_id: "tt0434665" },
      } : { page: 1, total_pages: 0, total_results: 0, results: [] });
    }) as typeof fetch;
    try {
      const result = await request(owner, { method: "GET", url: `/api/search?q=${q}` });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toEqual({
        items: [expect.objectContaining({
          id: "tmdb-30984", title: "Bleach", type: "series", tmdbId: 30984,
          searchContinuationSeason: 17,
        })],
        page: 1, totalPages: 1, totalResults: 1,
      });
      const movies = await request(owner, { method: "GET", url: `/api/search?q=${q}&type=movie` });
      expect(movies.statusCode).toBe(200);
      expect(movies.json()).toMatchObject({ items: [] });
      expect(paths).toEqual(["/3/tv/30984", "/3/search/movie"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("fails closed instead of using merged TMDB numbering when Bleach's canonical guide is unavailable", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });
    const originalFetch = globalThis.fetch;
    let tmdbGuideCalls = 0;
    globalThis.fetch = (async (url, init) => {
      const value = String(url);
      if (value === "https://v3-cinemeta.strem.io/meta/series/tt0434665.json") {
        throw new Error("Cinemeta unavailable");
      }
      if (value.includes("api.themoviedb.org/3/tv/30984")) {
        tmdbGuideCalls += 1;
        return new Response(JSON.stringify({ seasons: [{ season_number: 2 }] }));
      }
      return originalFetch(url, init);
    }) as typeof fetch;

    try {
      const response = await request(owner, {
        method: "GET",
        url: "/api/media/seasons?tmdbId=30984&imdbId=tt0434665",
      });
      expect(response.statusCode).toBe(503);
      expect(tmdbGuideCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server episode guides derive IMDb identity for legacy TMDB-only callers", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });
    const videos = [20, 21, ...Array.from({ length: 14 }, () => 1)].flatMap((count, seasonIndex) =>
      Array.from({ length: count }, (_, episodeIndex) => {
        const season = seasonIndex + 1;
        const number = episodeIndex + 1;
        return {
          id: `tt0434665:${season}:${number}`,
          season,
          number,
          episode: number,
          name: season === 2 && number === 7 ? "Release the Death Blow!" : `S${season}E${number}`,
        };
      }),
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      const value = String(url);
      if (value.includes("api.themoviedb.org/3/tv/30984/external_ids")) {
        return new Response(JSON.stringify({ imdb_id: "tt0434665", tvdb_id: 74796 }));
      }
      if (value === "https://v3-cinemeta.strem.io/meta/series/tt0434665.json") {
        return new Response(JSON.stringify({
          meta: { id: "tt0434665", type: "series", videos },
        }));
      }
      if (value === "https://v3-cinemeta.strem.io/meta/series/tt14986406.json") {
        const childVideos = [13, 13, 14, 10].flatMap((count, seasonIndex) =>
          Array.from({ length: count }, (_, episodeIndex) => {
            const season = seasonIndex + 1;
            const number = episodeIndex + 1;
            return {
              id: `tt14986406:${season}:${number}`,
              season,
              number,
              episode: number,
              name: `TYBW S${season}E${number}`,
            };
          }),
        );
        return new Response(JSON.stringify({
          meta: { id: "tt14986406", type: "series", videos: childVideos },
        }));
      }
      return originalFetch(url, init);
    }) as typeof fetch;

    try {
      const seasonsResponse = await request(owner, {
        method: "GET",
        url: "/api/media/seasons?tmdbId=30984",
      });
      expect(seasonsResponse.statusCode).toBe(200);
      const seasonsBody = json<{
        numbering: string;
        seasons: Array<{ seasonNumber: number; episodeCount: number }>;
      }>(seasonsResponse);
      expect(seasonsBody.numbering).toBe("cinemeta");
      expect(seasonsBody.seasons.map((season) => season.seasonNumber)).toEqual(
        Array.from({ length: 20 }, (_, index) => index + 1),
      );
      expect(seasonsBody.seasons.slice(-4).map((season) => season.episodeCount))
        .toEqual([13, 13, 14, 10]);

      const episodeResponse = await request(owner, {
        method: "GET",
        url: "/api/media/episodes?imdbId=tt0434665&season=2",
      });
      expect(episodeResponse.statusCode).toBe(200);
      const episodeBody = json<{
        numbering: string;
        episodes: Array<{ id: string; title: string }>;
      }>(episodeResponse);
      expect(episodeBody.numbering).toBe("cinemeta");
      expect(episodeBody.episodes.find((episode) => episode.id === "tt0434665:2:7"))
        .toMatchObject({ title: "Release the Death Blow!" });

      const continuationResponse = await request(owner, {
        method: "GET",
        url: "/api/media/episodes?imdbId=tt0434665&season=17",
      });
      expect(continuationResponse.statusCode).toBe(200);
      const continuationBody = json<{
        guideVersion: string;
        episodes: Array<{ id: string; mediaId: string; seasonNumber: number }>;
      }>(continuationResponse);
      expect(continuationBody.guideVersion).toBe("2");
      expect(continuationBody.episodes[0]).toMatchObject({
          id: "tt14986406:1:1",
          mediaId: "tt14986406",
          seasonNumber: 17,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server calendar: returns cached TMDB movie release dates", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });

    const originalFetch = globalThis.fetch;
    let tmdbCalls = 0;
    globalThis.fetch = (async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.hostname === "api.themoviedb.org") {
        tmdbCalls += 1;
        const upcoming = parsed.pathname.endsWith("/upcoming");
        return new Response(JSON.stringify({
          page: 1,
          total_pages: 1,
          total_results: 1,
          results: [{
            id: upcoming ? 2 : 1,
            title: upcoming ? "Future Movie" : "Recent Movie",
            release_date: upcoming ? "2026-07-04" : "2026-06-10",
          }],
        }), { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;

    try {
      const first = await request(owner, { method: "GET", url: "/api/calendar/movies" });
      expect(first.statusCode).toBe(200);
      expect(json<{ releases: Array<{ releaseDate: string }> }>(first).releases).toHaveLength(2);
      expect(tmdbCalls).toBe(2);

      const second = await request(owner, { method: "GET", url: "/api/calendar/movies" });
      expect(second.statusCode).toBe(200);
      expect(tmdbCalls).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server calendar: rejects more than 30 series", async () => {
    const owner = await setupOwner(app);
    const response = await request(owner, {
      method: "POST",
      url: "/api/calendar/upcoming",
      csrf: true,
      payload: {
        series: Array.from({ length: 31 }, (_, index) => ({
          id: `series-${index + 1}`,
          type: "series",
          title: `Series ${index + 1}`,
          tmdbId: index + 1,
        })),
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it("server AI recommend: enforces the count bounds (1..20)", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "anthropic", value: "sk", label: "AI" },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("https://api.anthropic.com")) {
        return new Response(
          JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ recommendations: [] }) }], model: "m" }),
          { status: 200 },
        );
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const recommend = (count: number) =>
        request(owner, { method: "POST", url: "/api/ai/recommend", csrf: true, payload: { prompt: "x", count } });
      expect((await recommend(0)).statusCode).toBe(400); // below min
      expect((await recommend(21)).statusCode).toBe(400); // above max
      expect((await recommend(1)).statusCode).toBe(200); // min ok
      expect((await recommend(20)).statusCode).toBe(200); // max ok
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server AI: falls back to a guarded Ollama endpoint when no cloud key is set", async () => {
    const owner = await setupOwner(app);
    // Only an Ollama endpoint configured → selectProvider must pick ollama. The
    // app is built with allowRawStreamUrls:true (see beforeEach), so the SSRF
    // guard permits the loopback endpoint.
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "ollama", value: "http://127.0.0.1:11434/api/chat", label: "Ollama" },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("http://127.0.0.1:11434")) {
        // Ollama's chat shape: the provider reads message.content.
        const text = JSON.stringify({ recommendations: [{ title: "Local Pick", year: 2024, reason: "r", score: 0.7 }] });
        return new Response(JSON.stringify({ message: { role: "assistant", content: text } }), { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const res = await request(owner, { method: "POST", url: "/api/ai/recommend", csrf: true, payload: { prompt: "x" } });
      expect(res.statusCode).toBe(200);
      const recs = json<{ recommendations: Array<{ title: string }> }>(res).recommendations;
      expect(recs).toHaveLength(1);
      expect(recs[0].title).toBe("Local Pick");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server AI: the Ollama SSRF guard blocks an internal endpoint when raw URLs are off", async () => {
    // A locked-down deployment (allowRawStreamUrls:false) must not let an Ollama
    // endpoint pointing at the cloud-metadata address reach the internal network.
    const hardened = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        cookieSecure: false,
        logger: false,
        allowRawStreamUrls: false,
      },
    });
    try {
      const owner = await setupOwner(hardened);
      await request(owner, {
        method: "PUT",
        url: "/api/admin/credentials",
        csrf: true,
        payload: { provider: "ollama", value: "http://169.254.169.254/api/chat", label: "Ollama" },
      });
      // The guard throws before any fetch; mapped to a generic 502 (no detail leak).
      const res = await request(owner, { method: "POST", url: "/api/ai/recommend", csrf: true, payload: { prompt: "x" } });
      expect(res.statusCode).toBe(502);
    } finally {
      await hardened.close();
    }
  });

  it("server subtitles search: requires a key, enforces auth + CSRF, and parses results", async () => {
    const owner = await setupOwner(app);

    const noKey = await request(owner, {
      method: "POST",
      url: "/api/subtitles/search",
      csrf: true,
      payload: { imdbId: "tt1375666" },
    });
    expect(noKey.statusCode).toBe(400);
    expect(json<{ error: string }>(noKey).error).toMatch(/configure an opensubtitles/i);

    expect(
      (await request(owner, { method: "POST", url: "/api/subtitles/search", payload: { imdbId: "tt1" } })).statusCode,
    ).toBe(403); // no CSRF
    expect(
      (await app.inject({ method: "POST", url: "/api/subtitles/search", payload: { imdbId: "tt1" } })).statusCode,
    ).toBe(401); // unauthenticated

    // A search with neither imdbId nor query → 400 (zod refine).
    expect(
      (await request(owner, { method: "POST", url: "/api/subtitles/search", csrf: true, payload: { languages: ["en"] } })).statusCode,
    ).toBe(400);

    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "opensubtitles", value: "os-key", label: "OS" },
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("https://api.opensubtitles.com/api/v1/subtitles")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        // Echo the Api-Key back as the release name to prove credential selection.
        const body = {
          data: [
            { attributes: { language: "en", release: headers["Api-Key"], download_count: 42, files: [{ file_id: 111 }] } },
          ],
        };
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const res = await request(owner, {
        method: "POST",
        url: "/api/subtitles/search",
        csrf: true,
        payload: { imdbId: "tt1375666", languages: ["en"] },
      });
      expect(res.statusCode).toBe(200);
      const results = json<{ results: Array<{ fileId: string; language: string; release: string }> }>(res).results;
      expect(results).toHaveLength(1);
      expect(results[0].fileId).toBe("111");
      expect(results[0].language).toBe("en");
      expect(results[0].release).toBe("os-key"); // used the stored server key
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server subtitles fetch: downloads, decompresses gzip, and returns decoded VTT", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "opensubtitles", value: "os-key", label: "OS" },
    });

    // A real local server serving a GZIPPED SRT - proves undici auto-decompresses
    // before .text(), then subsrt-ts parses and cuesToVTT runs under Node.
    const srt = "1\n00:00:01,000 --> 00:00:02,000\nHello world\n";
    upstream = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/x-subrip", "content-encoding": "gzip" });
      res.end(gzipSync(Buffer.from(srt)));
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    upstreamUrl = `http://127.0.0.1:${address.port}/sub.srt.gz`;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      const u = String(url);
      if (u.startsWith(upstreamUrl)) return originalFetch(url, init); // real gzip server
      if (u.startsWith("https://api.opensubtitles.com/api/v1/download")) {
        return new Response(JSON.stringify({ link: upstreamUrl }), { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const res = await request(owner, {
        method: "POST",
        url: "/api/subtitles/fetch",
        csrf: true,
        payload: { fileId: "111" },
      });
      expect(res.statusCode).toBe(200);
      const vtt = json<{ vtt: string }>(res).vtt;
      expect(vtt.startsWith("WEBVTT")).toBe(true);
      expect(vtt).toContain("Hello world");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server subtitles fetch: returns 422 for an empty/unreadable subtitle", async () => {
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "opensubtitles", value: "os-key", label: "OS" },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.opensubtitles.com/api/v1/download")) {
        return new Response(JSON.stringify({ link: "https://dl.opensubtitles.example/garbage" }), { status: 200 });
      }
      if (u.startsWith("https://dl.opensubtitles.example/")) {
        return new Response("not a subtitle file - no timestamps here", { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const res = await request(owner, { method: "POST", url: "/api/subtitles/fetch", csrf: true, payload: { fileId: "111" } });
      expect(res.statusCode).toBe(422);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server subtitles: search is profile-scoped (a profile key overrides, no cross-profile leak)", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "erin", "erin-password");
    const erin = await login(app, "erin", "erin-password");

    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "opensubtitles", value: "os-server", label: "OS" },
    });
    await request(erin, {
      method: "PUT",
      url: "/api/profile/credentials",
      csrf: true,
      payload: { provider: "opensubtitles", value: "os-erin", label: "OS" },
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("https://api.opensubtitles.com/api/v1/subtitles")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const body = { data: [{ attributes: { language: "en", release: headers["Api-Key"], download_count: 1, files: [{ file_id: 1 }] } }] };
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const releaseFor = async (client: typeof owner) =>
        json<{ results: Array<{ release: string }> }>(
          await request(client, { method: "POST", url: "/api/subtitles/search", csrf: true, payload: { imdbId: "tt1" } }),
        ).results[0].release;
      expect(await releaseFor(owner)).toBe("os-server"); // owner → shared server key
      expect(await releaseFor(erin)).toBe("os-erin"); // erin's profile override wins
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server subtitles translate: requires an AI key and translates cues preserving timing", async () => {
    const owner = await setupOwner(app);
    const cues = [{ start: 1000, end: 2000, text: "Hello world" }];

    const noKey = await request(owner, {
      method: "POST",
      url: "/api/subtitles/translate",
      csrf: true,
      payload: { cues, targetLanguage: "Spanish" },
    });
    expect(noKey.statusCode).toBe(400);
    expect(json<{ error: string }>(noKey).error).toMatch(/configure an ai provider/i);

    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "anthropic", value: "sk", label: "AI" },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      if (String(url).startsWith("https://api.anthropic.com")) {
        // Echo the [[0]] marker with translated text, preserving the protocol.
        return new Response(
          JSON.stringify({ content: [{ type: "text", text: "[[0]] Hola mundo" }], model: "m" }),
          { status: 200 },
        );
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const res = await request(owner, {
        method: "POST",
        url: "/api/subtitles/translate",
        csrf: true,
        payload: { cues, targetLanguage: "Spanish" },
      });
      expect(res.statusCode).toBe(200);
      const out = json<{ cues: Array<{ start: number; end: number; text: string }>; providerKind: string }>(res);
      expect(out.providerKind).toBe("anthropic");
      expect(out.cues).toHaveLength(1);
      expect(out.cues[0].text).toBe("Hola mundo"); // translated
      expect(out.cues[0].start).toBe(1000); // timing preserved
      expect(out.cues[0].end).toBe(2000);

      // A refused key is an error with a sentence, not the English text back.
      globalThis.fetch = (async () =>
        new Response('{"error":{"message":"invalid x-api-key"}}', { status: 401 })) as typeof fetch;
      const refused = await request(owner, {
        method: "POST",
        url: "/api/subtitles/translate",
        csrf: true,
        payload: { cues, targetLanguage: "Spanish" },
      });
      expect(refused.statusCode).toBe(502);
      expect(json<{ error: string }>(refused).error).toMatch(/didn't accept this server's key/);
      expect(refused.body).not.toContain("x-api-key");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("server subtitles fetch: SSRF-blocks an internal CDN download link when raw URLs are off", async () => {
    const hardened = await buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        cookieSecure: false,
        logger: false,
        allowRawStreamUrls: false,
      },
    });
    try {
      const owner = await setupOwner(hardened);
      await request(owner, {
        method: "PUT",
        url: "/api/admin/credentials",
        csrf: true,
        payload: { provider: "opensubtitles", value: "os-key", label: "OS" },
      });
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (url, init) => {
        if (String(url).startsWith("https://api.opensubtitles.com/api/v1/download")) {
          // A compromised/MITM'd API "returns" a link at the cloud-metadata address.
          return new Response(JSON.stringify({ link: "http://169.254.169.254/latest/meta-data/" }), { status: 200 });
        }
        return originalFetch(url, init);
      }) as typeof fetch;
      try {
        const res = await request(owner, { method: "POST", url: "/api/subtitles/fetch", csrf: true, payload: { fileId: "111" } });
        // The guard refuses the private address before fetching it → 502.
        expect(res.statusCode).toBe(502);
      } finally {
        globalThis.fetch = originalFetch;
      }
    } finally {
      await hardened.close();
    }
  });

  it("server subtitles translate: rate-limits per profile (10/min)", async () => {
    const owner = await setupOwner(app);
    const payload = { cues: [{ start: 0, end: 1000, text: "Hi" }], targetLanguage: "Spanish" };
    // No AI key configured: each call clears the rate limiter then 400s (missing
    // key). The limiter (10/min) trips the 11th call with a 429 before the handler.
    const codes: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      const res = await request(owner, { method: "POST", url: "/api/subtitles/translate", csrf: true, payload });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  // --- Phase 4: title requests + approve/deny queue --------------------------

  it("requests: create + admin queue + approve→shared list, with IDOR + CSRF + dedup", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "mallory", "mallory-password");
    const mallory = await login(app, "mallory", "mallory-password");

    const preview = { id: "tt100", type: "movie", title: "Requested Movie" };
    const created = await request(owner, {
      method: "POST",
      url: "/api/library/requests",
      csrf: true,
      payload: { mediaId: "tt100", preview },
    });
    expect(created.statusCode).toBe(200);
    const req = json<{ request: { id: string; status: string } }>(created).request;
    expect(req.status).toBe("pending");

    const ownList = () => request(owner, { method: "GET", url: "/api/library/requests" });
    const queue = () => request(owner, { method: "GET", url: "/api/admin/requests" });
    expect(json<{ requests: Array<{ id: string }> }>(await ownList()).requests.some((r) => r.id === req.id)).toBe(true);
    expect(json<{ requests: Array<{ id: string }> }>(await queue()).requests.some((r) => r.id === req.id)).toBe(true);

    // Duplicate live pending → 409.
    expect(
      (await request(owner, { method: "POST", url: "/api/library/requests", csrf: true, payload: { mediaId: "tt100", preview } })).statusCode,
    ).toBe(409);

    // IDOR / authz: a different account sees none of it; non-admin is blocked.
    expect(json<{ requests: unknown[] }>(await request(mallory, { method: "GET", url: "/api/library/requests" })).requests).toHaveLength(0);
    expect((await request(mallory, { method: "GET", url: "/api/admin/requests" })).statusCode).toBe(403);
    expect((await request(mallory, { method: "POST", url: `/api/admin/requests/${req.id}/approve`, csrf: true })).statusCode).toBe(403);
    // CSRF required on approve.
    expect((await request(owner, { method: "POST", url: `/api/admin/requests/${req.id}/approve` })).statusCode).toBe(403);

    // Approve → leaves the pending queue + lands in the shared Requested list.
    expect((await request(owner, { method: "POST", url: `/api/admin/requests/${req.id}/approve`, csrf: true })).statusCode).toBe(200);
    expect(json<{ requests: Array<{ id: string }> }>(await queue()).requests.some((r) => r.id === req.id)).toBe(false);
    expect(
      json<{ items: Array<{ mediaId: string }> }>(await request(owner, { method: "GET", url: "/api/library/requested" })).items.some((i) => i.mediaId === "tt100"),
    ).toBe(true);
    // ...and a different account does not see it.
    expect(json<{ items: unknown[] }>(await request(mallory, { method: "GET", url: "/api/library/requested" })).items).toHaveLength(0);
    // Approving an already-decided request → 404.
    expect((await request(owner, { method: "POST", url: `/api/admin/requests/${req.id}/approve`, csrf: true })).statusCode).toBe(404);
    // An approved title cannot be requested again by the same account...
    const again = await request(owner, { method: "POST", url: "/api/library/requests", csrf: true, payload: { mediaId: "tt100", preview } });
    expect(again.statusCode).toBe(409);
    expect(json<{ error: string }>(again).error).toBe("This title is already approved for your household.");
    // ...while a different account still can.
    expect(
      (await request(mallory, { method: "POST", url: "/api/library/requests", csrf: true, payload: { mediaId: "tt100", preview } })).statusCode,
    ).toBe(200);
  });

  it("requests: a denied title can be re-requested; the deny reason is stored", async () => {
    const owner = await setupOwner(app);
    const preview = { id: "tt200", type: "movie", title: "Denied" };
    const first = json<{ request: { id: string } }>(
      await request(owner, { method: "POST", url: "/api/library/requests", csrf: true, payload: { mediaId: "tt200", preview } }),
    ).request.id;
    expect(
      (await request(owner, { method: "POST", url: `/api/admin/requests/${first}/deny`, csrf: true, payload: { reason: "Too violent" } })).statusCode,
    ).toBe(200);
    // The denial frees the partial-unique slot → a re-request succeeds.
    expect(
      (await request(owner, { method: "POST", url: "/api/library/requests", csrf: true, payload: { mediaId: "tt200", preview } })).statusCode,
    ).toBe(200);
    const denied = json<{ requests: Array<{ id: string; status: string; decisionReason: string | null }> }>(
      await request(owner, { method: "GET", url: "/api/library/requests" }),
    ).requests.find((r) => r.id === first);
    expect(denied?.status).toBe("denied");
    expect(denied?.decisionReason).toBe("Too violent");
  });

  it("requests: an approved title is visible to every profile of the same account", async () => {
    const owner = await setupOwner(app);
    const sub = json<{ profile: { id: string } }>(
      await request(owner, { method: "POST", url: "/api/account/profiles", csrf: true, payload: { displayName: "Kid" } }),
    ).profile.id;
    const id = json<{ request: { id: string } }>(
      await request(owner, { method: "POST", url: "/api/library/requests", csrf: true, payload: { mediaId: "tt300", preview: { id: "tt300", type: "movie", title: "Shared" } } }),
    ).request.id;
    await request(owner, { method: "POST", url: `/api/admin/requests/${id}/approve`, csrf: true });
    // Switch the active profile to the sub-profile; the shared list is account-scoped.
    expect((await request(owner, { method: "POST", url: "/api/profiles/switch", csrf: true, payload: { profileId: sub } })).statusCode).toBe(200);
    expect(
      json<{ items: Array<{ mediaId: string }> }>(await request(owner, { method: "GET", url: "/api/library/requested" })).items.some((i) => i.mediaId === "tt300"),
    ).toBe(true);
    // The sub-profile cannot request a title the household already has approved.
    expect(
      (await request(owner, { method: "POST", url: "/api/library/requests", csrf: true, payload: { mediaId: "tt300", preview: { id: "tt300", type: "movie", title: "Shared" } } })).statusCode,
    ).toBe(409);
  });

  it("kids maturity: hardened lockdown - admin-only, parental switch lock, fail-closed bound play-block, gated browse", async () => {
    const BOUND_HASH = "c".repeat(40); // the within-cap title's one indexer source
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });

    const ownerDefault = json<{ profiles: Array<{ id: string; isDefault: boolean }> }>(
      await request(owner, { method: "GET", url: "/api/account/profiles" }),
    ).profiles.find((p) => p.isDefault)!.id;

    // Household sub-profile to lock down as a kid.
    const kid = json<{ profile: { id: string } }>(
      await request(owner, { method: "POST", url: "/api/account/profiles", csrf: true, payload: { displayName: "Kiddo" } }),
    ).profile.id;

    // FixF: is_kid and the cap are strictly coupled - neither half-state persists.
    expect(
      (await request(owner, { method: "POST", url: `/api/account/profiles/${kid}/maturity`, csrf: true, payload: { isKid: true, maturityMax: null } })).statusCode,
    ).toBe(400);
    expect(
      (await request(owner, { method: "POST", url: `/api/account/profiles/${kid}/maturity`, csrf: true, payload: { isKid: false, maturityMax: "R" } })).statusCode,
    ).toBe(400);

    // The maturity route is admin-only: a member USER account cannot set it.
    await createProfile(owner, "mallory", "mallory-password", "member");
    const mallory = await login(app, "mallory", "mallory-password");
    const malloryDefault = json<{ profiles: Array<{ id: string; isDefault: boolean }> }>(
      await request(mallory, { method: "GET", url: "/api/account/profiles" }),
    ).profiles.find((p) => p.isDefault)!.id;
    expect(
      (await request(mallory, { method: "POST", url: `/api/account/profiles/${malloryDefault}/maturity`, csrf: true, payload: { isKid: true, maturityMax: "PG" } })).statusCode,
    ).toBe(403);

    // Owner (admin) sets the kid cap to PG.
    const setRes = await request(owner, {
      method: "POST",
      url: `/api/account/profiles/${kid}/maturity`,
      csrf: true,
      payload: { isKid: true, maturityMax: "PG" },
    });
    expect(setRes.statusCode).toBe(200);
    const kidRow = json<{ profiles: Array<{ id: string; isKid: boolean; maturityMax: string | null }> }>(setRes).profiles.find((p) => p.id === kid)!;
    expect(kidRow.isKid).toBe(true);
    expect(kidRow.maturityMax).toBe("PG");

    const j200 = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    const originalFetch = globalThis.fetch;
    let lastDiscoverUrl = "";
    globalThis.fetch = (async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.themoviedb.org")) {
        const p = new URL(u).pathname;
        if (p.includes("/find/")) {
          // imdb→tmdb: tt0000NNN → NNN.
          const m = p.match(/\/find\/tt0*(\d+)/);
          const id = m ? Number(m[1]) : 0;
          return j200({ movie_results: id ? [{ id }] : [], tv_results: [] });
        }
        if (p.endsWith("/release_dates")) {
          const id = p.match(/\/movie\/(\d+)\/release_dates/)?.[1] ?? "";
          // 500 → R (over PG); 700 → [PG,R] (strictest R, FixG); else G (within).
          const certs = id === "500" ? ["R"] : id === "700" ? ["PG", "R"] : ["G"];
          return j200({ results: [{ iso_3166_1: "US", release_dates: certs.map((c) => ({ certification: c })) }] });
        }
        if (p.endsWith("/credits") || p.endsWith("/recommendations")) {
          return j200({ cast: [], results: [] });
        }
        if (p.includes("/discover/")) {
          lastDiscoverUrl = u;
          return j200({ page: 1, total_pages: 1, total_results: 0, results: [] });
        }
        const detail = p.match(/\/(movie|tv)\/(\d+)$/);
        if (detail) {
          const id = Number(detail[2]);
          return j200({ id, title: `Title ${id}`, genres: [], external_ids: { imdb_id: `tt${String(id).padStart(7, "0")}` } });
        }
        return j200({ page: 1, total_pages: 1, total_results: 0, results: [], genres: [] });
      }
      const host = new URL(u).hostname;
      if (host === "apibay.org") {
        // The within-cap title's single legitimate source. The binding check
        // (titleHasInfoHash) only ever searches that title here.
        return j200([{ id: "1", name: "Kid Movie 2026 1080p WEB", info_hash: BOUND_HASH, leechers: "1", seeders: "9", size: "1048576" }]);
      }
      if (host === "yts.torrentbay.st") {
        return j200({ status: "ok", data: { movies: [] } });
      }
      return originalFetch(url, init);
    }) as typeof fetch;

    try {
      // Switch the owner's session into the kid sub-profile ("who's watching").
      expect((await request(owner, { method: "POST", url: "/api/profiles/switch", csrf: true, payload: { profileId: kid } })).statusCode).toBe(200);
      expect(
        (
          await request(owner, {
            method: "PUT",
            url: "/api/settings/profile",
            csrf: true,
            payload: { key: "built_in_indexers_enabled", value: "true" },
          })
        ).statusCode,
      ).toBe(200);

      // FixA: a kid-active session cannot lift its OWN cap (requireAdmin rejects
      // the kid profile even though the underlying account is the owner).
      expect(
        (await request(owner, { method: "POST", url: `/api/account/profiles/${kid}/maturity`, csrf: true, payload: { isKid: false, maturityMax: null } })).statusCode,
      ).toBe(403);

      // Search is disabled on a kid profile.
      expect((await request(owner, { method: "GET", url: "/api/search?q=batman" })).statusCode).toBe(403);

      // AI discovery (free-text recommend/curate) is closed for kids.
      expect((await request(owner, { method: "POST", url: "/api/ai/recommend", csrf: true, payload: { prompt: "scary movies" } })).statusCode).toBe(403);
      expect((await request(owner, { method: "POST", url: "/api/ai/curate", csrf: true, payload: { prompt: "scary movies" } })).statusCode).toBe(403);

      // Subtitle search: no free-text, and an over-cap imdb is cert-blocked.
      expect((await request(owner, { method: "POST", url: "/api/subtitles/search", csrf: true, payload: { query: "anything" } })).statusCode).toBe(403);
      expect((await request(owner, { method: "POST", url: "/api/subtitles/search", csrf: true, payload: { imdbId: "tt0000500" } })).statusCode).toBe(403);

      // Play-block, all fail-closed (403):
      const resolve = (payload: unknown) =>
        request(owner, { method: "POST", url: "/api/streams/resolve", csrf: true, payload });
      // over-cap (R) title
      expect((await resolve({ infoHash: "a".repeat(40), mediaId: "tmdb-500", mediaType: "movie" })).statusCode).toBe(403);
      // missing media identity
      expect((await resolve({ infoHash: "b".repeat(40) })).statusCode).toBe(403);
      // series (kid browse is movie-only)
      expect((await resolve({ infoHash: BOUND_HASH, mediaId: "tmdb-600", mediaType: "series" })).statusCode).toBe(403);
      // FixC: a within-cap mediaId paired with an UNBOUND (over-cap) infoHash is
      // refused - the infoHash must be a real source of the certified title.
      expect((await resolve({ infoHash: "a".repeat(40), mediaId: "tmdb-600", mediaType: "movie" })).statusCode).toBe(403);
      // Legitimate within-cap play: cert G ✓ AND infoHash is the title's source ✓,
      // so it clears the gate and reaches the debrid check (400, no debrid here).
      expect((await resolve({ infoHash: BOUND_HASH, mediaId: "tmdb-600", mediaType: "movie" })).statusCode).toBe(400);

      // FixD: the raw-session route is closed for kids regardless of role/flag.
      expect(
        (await request(owner, { method: "POST", url: "/api/streams/sessions/raw", csrf: true, payload: { upstreamUrl: "http://127.0.0.1:9/x.mp4" } })).statusCode,
      ).toBe(403);

      // FixE: detail + source-search are cert-gated. Within-cap allowed, over-cap
      // (and a strictest-of-multiple-certs R title, FixG) blocked.
      expect((await request(owner, { method: "GET", url: "/api/media/detail?id=tmdb-600&type=movie" })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: "/api/media/detail?id=tmdb-500&type=movie" })).statusCode).toBe(403);
      expect((await request(owner, { method: "GET", url: "/api/media/detail?id=tmdb-700&type=movie" })).statusCode).toBe(403);
      expect((await request(owner, { method: "GET", url: "/api/streams/tt0000600?type=movie" })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: "/api/streams/tt0000500?type=movie" })).statusCode).toBe(403);

      // FixE: the series-only calendar is closed for kids.
      expect(
        (await request(owner, { method: "POST", url: "/api/calendar/upcoming", csrf: true, payload: { series: [] } })).statusCode,
      ).toBe(403);
      expect(
        json<{ releases: unknown[] }>(await request(owner, { method: "GET", url: "/api/calendar/movies" })).releases,
      ).toEqual([]);

      // The series-only episode-guide routes are closed for kids too (the
      // client degrades to its stepper fallback).
      expect(
        (await request(owner, { method: "GET", url: "/api/media/seasons?tmdbId=1399" })).statusCode,
      ).toBe(403);
      expect(
        (await request(owner, { method: "GET", url: "/api/media/episodes?tmdbId=1399&season=1" })).statusCode,
      ).toBe(403);

      // Browse is forced to cert-capped movie even when the client asks for series.
      const disc = await request(owner, { method: "GET", url: "/api/catalog/discover?type=series&sort_by=popularity.desc" });
      expect(disc.statusCode).toBe(200);
      expect(lastDiscoverUrl).toContain("/discover/movie");
      expect(lastDiscoverUrl).toContain("certification.lte=PG");
      expect(lastDiscoverUrl).toContain("certification_country=US");
      const home = json<{ trendingTV: unknown[] }>(await request(owner, { method: "GET", url: "/api/discover/home" }));
      expect(home.trendingTV).toEqual([]);

      // FixB: leaving a kid profile requires the account password. No password and
      // a wrong password are both refused; the gate holds (search still 403).
      const switchTo = (payload: unknown) =>
        request(owner, { method: "POST", url: "/api/profiles/switch", csrf: true, payload });
      expect((await switchTo({ profileId: ownerDefault })).statusCode).toBe(403);
      expect((await switchTo({ profileId: ownerDefault, password: "wrong" })).statusCode).toBe(403);
      expect((await request(owner, { method: "GET", url: "/api/search?q=batman" })).statusCode).toBe(403);
      // Correct account password unlocks the switch back to the adult profile.
      expect((await switchTo({ profileId: ownerDefault, password: "owner-password" })).statusCode).toBe(200);

      // Episode-guide routes: back on the adult profile, malformed params are
      // rejected by validation (not silently coerced).
      expect(
        (await request(owner, { method: "GET", url: "/api/media/seasons?tmdbId=abc" })).statusCode,
      ).toBe(400);
      expect(
        (await request(owner, { method: "GET", url: "/api/media/episodes?tmdbId=1399" })).statusCode,
      ).toBe(400);
      // Now on the uncapped adult profile, search works again.
      expect((await request(owner, { method: "GET", url: "/api/search?q=batman" })).statusCode).toBe(200);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 20000); // heavy multi-request integration test; 5s default is tight on loaded CI

  it("uses server credentials by default and profile credentials as overrides", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "bob", "bob-password");
    const bob = await login(app, "bob", "bob-password");

    const serverCred = await request(owner, {
      method: "PUT",
      url: "/api/admin/credentials",
      csrf: true,
      payload: {
        provider: "real_debrid",
        label: "Shared RD",
        value: "server-token",
      },
    });
    expect(serverCred.statusCode).toBe(200);

    const bobInherited = json<{
      credentials: Array<{ provider: string; scope: string | null; label: string | null }>;
    }>(await request(bob, { method: "GET", url: "/api/credentials/effective" }));
    expect(bobInherited.credentials.find((c) => c.provider === "real_debrid")).toMatchObject({
      scope: "server",
      label: "Shared RD",
    });

    const profileCred = await request(bob, {
      method: "PUT",
      url: "/api/profile/credentials",
      csrf: true,
      payload: {
        provider: "real_debrid",
        label: "Bob RD",
        value: "bob-token",
      },
    });
    expect(profileCred.statusCode).toBe(200);

    const bobOverride = json<{
      credentials: Array<{ provider: string; scope: string | null; label: string | null }>;
    }>(await request(bob, { method: "GET", url: "/api/credentials/effective" }));
    expect(bobOverride.credentials.find((c) => c.provider === "real_debrid")).toMatchObject({
      scope: "profile",
      label: "Bob RD",
    });

    const ownerEffective = json<{
      credentials: Array<{ provider: string; scope: string | null; label: string | null }>;
    }>(await request(owner, { method: "GET", url: "/api/credentials/effective" }));
    expect(ownerEffective.credentials.find((c) => c.provider === "real_debrid")).toMatchObject({
      scope: "server",
      label: "Shared RD",
    });
  });

  it("searches streams server-side and resolves playback through a profile proxy session", async () => {
    const hash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    upstream = createServer((_req, res) => {
      const body = Buffer.from("server-stream");
      res.writeHead(200, {
        "content-length": String(body.length),
        "content-type": "video/mp4",
      });
      res.end(body);
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    upstreamUrl = `http://127.0.0.1:${address.port}/movie.mp4`;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      const urlString = String(url);
      if (urlString.startsWith(upstreamUrl)) {
        return originalFetch(url, init);
      }
      const parsed = new URL(urlString);
      if (parsed.hostname === "apibay.org") {
        return new Response(
          JSON.stringify([
            {
              id: "1",
              name: "Example.Movie.2026.1080p.WEB-DL.x264",
              info_hash: hash,
              leechers: "1",
              seeders: "12",
              size: "1048576",
            },
          ]),
          { status: 200 },
        );
      }
      if (parsed.hostname === "yts.torrentbay.st") {
        return new Response(
          JSON.stringify({ status: "ok", data: { movies: [] } }),
          { status: 200 },
        );
      }
      if (parsed.hostname === "api.real-debrid.com") {
        if (parsed.pathname.endsWith("/torrents")) {
          return new Response("[]", { status: 200 });
        }
        if (parsed.pathname.endsWith("/torrents/addMagnet")) {
          return new Response(JSON.stringify({ id: "rd-torrent" }), { status: 201 });
        }
        if (parsed.pathname.endsWith("/torrents/info/rd-torrent")) {
          return new Response(
            JSON.stringify({
              status: "downloaded",
              links: ["https://real-debrid.example/restricted-link"],
              files: [
                {
                  id: 1,
                  path: "/Example.Movie.2026.1080p.WEB-DL.x264.mp4",
                  bytes: 1048576,
                  selected: 1,
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (parsed.pathname.endsWith("/unrestrict/link")) {
          expect(String(init?.body)).toContain("real-debrid.example");
          return new Response(
            JSON.stringify({ download: upstreamUrl, id: "unrestricted-1" }),
            { status: 200 },
          );
        }
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      const owner = await setupOwner(app);
      expect(
        (
          await request(owner, {
            method: "PUT",
            url: "/api/settings/profile",
            csrf: true,
            payload: { key: "built_in_indexers_enabled", value: "true" },
          })
        ).statusCode,
      ).toBe(200);
      const credential = await request(owner, {
        method: "PUT",
        url: "/api/profile/credentials",
        csrf: true,
        payload: {
          provider: "real_debrid",
          label: "Owner RD",
          value: "rd-token",
        },
      });
      expect(credential.statusCode).toBe(200);

      const streams = await request(owner, {
        method: "GET",
        url: "/api/streams/tt1234567?type=movie",
      });
      expect(streams.statusCode).toBe(200);
      const streamBody = json<{
        rows: Array<{ result: { infoHash: string; title: string } }>;
        hasDebrid: boolean;
        hasIndexers: boolean;
      }>(streams);
      expect(streamBody.hasDebrid).toBe(true);
      expect(streamBody.hasIndexers).toBe(true);
      expect(streamBody.rows[0]?.result).toMatchObject({
        infoHash: hash,
        title: "Example.Movie.2026.1080p.WEB-DL.x264",
      });

      const progressiveStreams = await request(owner, {
        method: "GET",
        url: "/api/streams/tt1234567?type=movie&progressive=1",
      });
      expect(progressiveStreams.statusCode).toBe(200);
      expect(progressiveStreams.headers["content-type"]).toContain(
        "application/x-ndjson",
      );
      const streamPhases = progressiveStreams.body
        .trim()
        .split("\n")
        .map((line) =>
          JSON.parse(line) as {
            phase: string;
            rows: Array<{
              cachedOn: string | null;
              cacheStatus: string;
            }>;
          },
        );
      expect(streamPhases.map((phase) => phase.phase)).toEqual([
        "sources",
        "ready",
      ]);
      expect(streamPhases[0]?.rows[0]).toMatchObject({
        cachedOn: null,
        cacheStatus: "unavailable",
      });
      expect(streamPhases[1]?.rows[0]).toMatchObject({
        cachedOn: null,
        cacheStatus: "unavailable",
      });

      const resolved = await request(owner, {
        method: "POST",
        url: "/api/streams/resolve",
        csrf: true,
        payload: { infoHash: hash, preferredService: "real_debrid" },
      });
      expect(resolved.statusCode).toBe(200);
      const resolvedBody = json<{
        stream: {
          streamURL: string;
          debridService: string;
          playbackAuthorization: string;
        };
        session: { playbackUrl: string; playbackAuthorization: string };
      }>(resolved);
      expect(resolvedBody.stream.debridService).toBe("RD");
      expect(resolvedBody.stream.streamURL).toBe(resolvedBody.session.playbackUrl);
      expect(resolvedBody.stream.streamURL).toMatch(/^\/api\/stream\/stream_/);
      expect(resolvedBody.stream.playbackAuthorization).toBe(
        resolvedBody.session.playbackAuthorization,
      );
      expect(resolvedBody.stream.playbackAuthorization).toMatch(/^Bearer [A-Za-z0-9_-]{43}$/);
      expect(resolvedBody.stream.streamURL).not.toContain(resolvedBody.stream.playbackAuthorization);

      const playback = await request(owner, {
        method: "GET",
        url: resolvedBody.stream.streamURL,
      });
      expect(playback.statusCode).toBe(200);
      expect(playback.headers["content-type"]).toBe("video/mp4");
      expect(playback.body).toBe("server-stream");

      const nativePlayback = await request({ app, cookies: new Map() }, {
        method: "GET",
        url: resolvedBody.stream.streamURL,
        headers: { authorization: resolvedBody.stream.playbackAuthorization },
      });
      expect(nativePlayback.statusCode).toBe(200);
      expect(nativePlayback.body).toBe("server-stream");

      const rejectedBearer = await request({ app, cookies: new Map() }, {
        method: "GET",
        url: resolvedBody.stream.streamURL,
        headers: { authorization: `Bearer ${"A".repeat(43)}` },
      });
      expect(rejectedBearer.statusCode).toBe(404);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("debrid token test validates server-side (the CORS-blocked-provider path)", async () => {
    const owner = await setupOwner(app);

    const originalFetch = globalThis.fetch;
    let lastAuth = "";
    globalThis.fetch = (async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.hostname === "api.torbox.app" && parsed.pathname.endsWith("/user/me")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        lastAuth = headers.Authorization ?? headers.authorization ?? "";
        const good = lastAuth === "Bearer tb-good";
        return new Response(
          JSON.stringify(
            good
              ? { success: true, error: null, data: { email: "u@example.com", plan: 1 } }
              : { success: false, error: "BAD_TOKEN", data: null },
          ),
          { status: good ? 200 : 401 },
        );
      }
      return originalFetch(url, init);
    }) as typeof fetch;
    try {
      const good = await request(owner, {
        method: "POST",
        url: "/api/debrid/test",
        csrf: true,
        payload: { service: "torbox", apiToken: "tb-good" },
      });
      expect(good.statusCode).toBe(200);
      expect(json<{ valid: boolean }>(good).valid).toBe(true);

      const bad = await request(owner, {
        method: "POST",
        url: "/api/debrid/test",
        csrf: true,
        payload: { service: "torbox", apiToken: "tb-bad" },
      });
      expect(bad.statusCode).toBe(200);
      expect(json<{ valid: boolean }>(bad).valid).toBe(false);
      expect(lastAuth).toBe("Bearer tb-bad");

      const anonymous: TestClient = { app, cookies: new Map() };
      const rejected = await request(anonymous, {
        method: "POST",
        url: "/api/debrid/test",
        payload: { service: "torbox", apiToken: "tb-good" },
      });
      expect(rejected.statusCode).toBe(401);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("proxies stream sessions with Range support and rejects another profile", async () => {
    upstream = createServer((req, res) => {
      const body = Buffer.from("abcdefghij");
      if (req.headers.range === "bytes=0-3") {
        res.writeHead(206, {
          "accept-ranges": "bytes",
          "content-range": "bytes 0-3/10",
          "content-length": "4",
          "content-type": "text/plain",
        });
        res.end(body.subarray(0, 4));
        return;
      }
      res.writeHead(200, {
        "accept-ranges": "bytes",
        "content-length": String(body.length),
        "content-type": "text/plain",
      });
      res.end(body);
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    upstreamUrl = `http://127.0.0.1:${address.port}/video`;

    const owner = await setupOwner(app);
    await createProfile(owner, "bob", "bob-password");
    const bob = await login(app, "bob", "bob-password");

    const created = await request(owner, {
      method: "POST",
      url: "/api/streams/sessions/raw",
      csrf: true,
      payload: {
        upstreamUrl,
        contentType: "text/plain",
      },
    });
    expect(created.statusCode).toBe(200);
    const streamSession = json<{
      session: { playbackUrl: string; playbackAuthorization: string };
    }>(created).session;
    const playbackUrl = streamSession.playbackUrl;

    const ownerStream = await request(owner, {
      method: "GET",
      url: playbackUrl,
      headers: { range: "bytes=0-3" },
    });
    expect(ownerStream.statusCode).toBe(206);
    expect(ownerStream.headers["content-range"]).toBe("bytes 0-3/10");
    expect(ownerStream.body).toBe("abcd");

    const bearerStream = await request({ app, cookies: new Map() }, {
      method: "GET",
      url: playbackUrl,
      headers: {
        range: "bytes=0-3",
        authorization: streamSession.playbackAuthorization,
      },
    });
    expect(bearerStream.statusCode).toBe(206);
    expect(bearerStream.body).toBe("abcd");

    const capability = streamSession.playbackAuthorization.replace(/^Bearer\s+/, "");
    const sessionId = playbackUrl.split("/").pop();
    const externalUrl = `/api/external-stream/${sessionId}/${capability}`;
    const externalStream = await request({ app, cookies: new Map() }, {
      method: "GET",
      url: externalUrl,
      headers: { range: "bytes=0-3" },
    });
    expect(externalStream.statusCode).toBe(206);
    expect(externalStream.headers["cache-control"]).toBe("private, no-store");
    expect(externalStream.headers["referrer-policy"]).toBe("no-referrer");
    expect(externalStream.body).toBe("abcd");

    const invalidExternal = await request({ app, cookies: new Map() }, {
      method: "GET",
      url: `/api/external-stream/${sessionId}/${"A".repeat(43)}`,
    });
    expect(invalidExternal.statusCode).toBe(404);

    const secondCreated = await request(owner, {
      method: "POST",
      url: "/api/streams/sessions/raw",
      csrf: true,
      payload: { upstreamUrl, contentType: "text/plain" },
    });
    const secondPlaybackUrl = json<{ session: { playbackUrl: string } }>(secondCreated).session
      .playbackUrl;
    const wrongStreamBearer = await request({ app, cookies: new Map() }, {
      method: "GET",
      url: secondPlaybackUrl,
      headers: { authorization: streamSession.playbackAuthorization },
    });
    expect(wrongStreamBearer.statusCode).toBe(404);

    const bobStream = await request(bob, {
      method: "GET",
      url: playbackUrl,
    });
    expect(bobStream.statusCode).toBe(404);
  });

  it("bounds missing upstream response headers on authenticated and capability proxy paths", async () => {
    upstream = createServer((_req, res) => {
      const timer = setTimeout(() => res.end("late"), 1_000);
      res.once("close", () => clearTimeout(timer));
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    upstreamUrl = `http://127.0.0.1:${address.port}/never-headers`;
    const owner = await setupOwner(app);
    const created = await request(owner, {
      method: "POST",
      url: "/api/streams/sessions/raw",
      csrf: true,
      payload: { upstreamUrl, contentType: "text/plain" },
    });
    const session = json<{
      session: { playbackUrl: string; playbackAuthorization: string };
    }>(created).session;
    const capability = session.playbackAuthorization.slice("Bearer ".length);
    const id = session.playbackUrl.split("/").pop();

    const authenticated = await request(owner, {
      method: "GET",
      url: session.playbackUrl,
    });
    expect(authenticated.statusCode).toBe(504);

    const external = await request({ app, cookies: new Map() }, {
      method: "GET",
      url: `/api/external-stream/${id}/${capability}`,
    });
    expect(external.statusCode).toBe(504);
  });

  it("kill-switch: admin revokes a stream session and the proxy then refuses it", async () => {
    upstream = createServer((_req, res) => {
      const body = Buffer.from("abcdefghij");
      res.writeHead(200, {
        "accept-ranges": "bytes",
        "content-length": String(body.length),
        "content-type": "text/plain",
      });
      res.end(body);
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    upstreamUrl = `http://127.0.0.1:${address.port}/video`;

    const owner = await setupOwner(app);
    await createProfile(owner, "carol", "carol-password");
    const carol = await login(app, "carol", "carol-password");

    // carol starts a stream session.
    const created = await request(carol, {
      method: "POST",
      url: "/api/streams/sessions/raw",
      csrf: true,
      payload: { upstreamUrl, contentType: "text/plain" },
    });
    expect(created.statusCode).toBe(200);
    const session = json<{
      session: { id: string; playbackUrl: string; playbackAuthorization: string };
    }>(created).session;

    // The fresh grant is visible before any response has been transferred.
    const active = await request(owner, { method: "GET", url: "/api/admin/streams/active" });
    expect(active.statusCode).toBe(200);
    expect(
      json<{ streams: Array<{ id: string }> }>(active).streams.some((s) => s.id === session.id),
    ).toBe(true);

    // Playback works before revocation.
    const before = await request(carol, { method: "GET", url: session.playbackUrl });
    expect(before.statusCode).toBe(200);

    // A non-admin cannot revoke.
    const carolRevoke = await request(carol, {
      method: "POST",
      url: `/api/admin/streams/${session.id}/revoke`,
      csrf: true,
    });
    expect(carolRevoke.statusCode).toBe(403);

    // Revoke without CSRF is rejected.
    const noCsrf = await request(owner, {
      method: "POST",
      url: `/api/admin/streams/${session.id}/revoke`,
    });
    expect(noCsrf.statusCode).toBe(403);

    // Admin revokes with CSRF.
    const revoke = await request(owner, {
      method: "POST",
      url: `/api/admin/streams/${session.id}/revoke`,
      csrf: true,
    });
    expect(revoke.statusCode).toBe(200);

    // The proxy now refuses the revoked session for its owner.
    const after = await request(carol, { method: "GET", url: session.playbackUrl });
    expect(after.statusCode).toBe(404);
    const bearerAfter = await request({ app, cookies: new Map() }, {
      method: "GET",
      url: session.playbackUrl,
      headers: { authorization: session.playbackAuthorization },
    });
    expect(bearerAfter.statusCode).toBe(404);
    const capability = session.playbackAuthorization.replace(/^Bearer\s+/, "");
    const externalAfter = await request({ app, cookies: new Map() }, {
      method: "GET",
      url: `/api/external-stream/${session.id}/${capability}`,
    });
    expect(externalAfter.statusCode).toBe(404);

    // Revoking again (already revoked) reports not-found.
    const again = await request(owner, {
      method: "POST",
      url: `/api/admin/streams/${session.id}/revoke`,
      csrf: true,
    });
    expect(again.statusCode).toBe(404);
  });

  it.each([200, 206])("keeps completed external %i transfers revocable until expiry", async (status) => {
    upstream = createServer((_req, res) => {
      const body = status === 206 ? "cdef" : "abcdefghij";
      res.writeHead(status, {
        "content-type": "video/mp4",
        "content-length": String(body.length),
        ...(status === 206 ? { "content-range": "bytes 2-5/10" } : {}),
      });
      res.end(body);
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    const owner = await setupOwner(app);
    const session = await createRawSession(owner, `http://127.0.0.1:${address.port}/video`);
    const external = { app, cookies: new Map<string, string>() };
    const url = `/api/external-stream/${session.id}/${session.playbackAuthorization.slice("Bearer ".length)}`;
    const response = await request(external, {
      method: "GET", url,
      ...(status === 206 ? { headers: { range: "bytes=2-5" } } : {}),
    });
    expect(response.statusCode).toBe(status);
    expect(response.body).toBe(status === 206 ? "cdef" : "abcdefghij");

    const listed = json<{ streams: Array<{ id: string; completedAt: string | null }> }>(
      await request(owner, { method: "GET", url: "/api/admin/streams/active" }),
    ).streams;
    expect(listed.find((stream) => stream.id === session.id)?.completedAt).toEqual(expect.any(String));
    const health = json<{ counts: { activeStreamSessions: number } }>(
      await request(owner, { method: "GET", url: "/api/admin/health" }),
    );
    expect(health.counts.activeStreamSessions).toBe(1);

    expect((await request(owner, {
      method: "POST", url: `/api/admin/streams/${session.id}/revoke`, csrf: true,
    })).statusCode).toBe(200);
    expect((await request(external, { method: "GET", url })).statusCode).toBe(404);
    expect(json<{ streams: unknown[] }>(
      await request(owner, { method: "GET", url: "/api/admin/streams/active" }),
    ).streams).toEqual([]);
    expect(json<{ counts: { activeStreamSessions: number } }>(
      await request(owner, { method: "GET", url: "/api/admin/health" }),
    ).counts.activeStreamSessions).toBe(0);
  });

  it("excludes expired playback grants from the revocable list and health count", async () => {
    const owner = await setupOwner(app);
    const created = await request(owner, {
      method: "POST", url: "/api/streams/sessions/raw", csrf: true,
      payload: { upstreamUrl: "http://127.0.0.1:9/video", contentType: "video/mp4", expiresInSeconds: 1 },
    });
    expect(created.statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(json<{ streams: unknown[] }>(
      await request(owner, { method: "GET", url: "/api/admin/streams/active" }),
    ).streams).toEqual([]);
    expect(json<{ counts: { activeStreamSessions: number } }>(
      await request(owner, { method: "GET", url: "/api/admin/health" }),
    ).counts.activeStreamSessions).toBe(0);
  });

  // --- Phase 3b: server-side transcoding -------------------------------------

  async function buildTranscodeApp(
    config: Record<string, unknown> = {},
    transcoder: Transcoder = makeFakeTranscoder(),
  ): Promise<FastifyInstance> {
    return buildApp({
      config: {
        databasePath: ":memory:",
        dataDir: ".test-data",
        secretKey: randomBytes(32),
        cookieSecure: false,
        logger: false,
        allowRawStreamUrls: true,
        enableTranscode: true,
        ...config,
      },
      transcoder,
    });
  }

  async function createRawSession(
    client: TestClient,
    upstreamUrl = "http://127.0.0.1:9/video",
  ): Promise<{
    id: string;
    playbackUrl: string;
    playbackAuthorization: string;
  }> {
    const created = await request(client, {
      method: "POST",
      url: "/api/streams/sessions/raw",
      csrf: true,
      payload: { upstreamUrl, contentType: "video/mp4" },
    });
    expect(created.statusCode).toBe(200);
    return json<{
      session: {
        id: string;
        playbackUrl: string;
        playbackAuthorization: string;
      };
    }>(created).session;
  }

  it("transcode release: stops only the exact encoder while raw and external grants keep working", async () => {
    upstream = createServer((_req, res) => { res.writeHead(200, { "content-type": "video/mp4" }); res.end("sample"); });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({}, fake);
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner, `http://127.0.0.1:${address.port}/video`);
      const root = `/api/stream/${session.id}/`;
      const manifest = await request(owner, { method: "GET", url: root + "index.m3u8?quality=480p" });
      const child = manifest.body.match(/^480p\.m3u8\?generation=(transcode-[A-Za-z0-9_-]+)/m)!;
      expect(child).not.toBeNull();
      const process = spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>;
      const kill = vi.spyOn(process, "kill");
      const released = await request(owner, { method: "POST", url: root + "transcode/release", csrf: true, payload: { generation: child[1] } });
      expect(released.statusCode).toBe(200);
      expect(json(released)).toEqual({ ok: true });
      expect(kill).toHaveBeenCalledTimes(1);
      expect((await request(owner, { method: "HEAD", url: root + child[0] })).statusCode).toBe(404);
      expect((await request(owner, { method: "GET", url: session.playbackUrl })).statusCode).toBe(200);
      const bearer = session.playbackAuthorization.slice("Bearer ".length);
      expect((await request({ app: on, cookies: new Map() }, { method: "GET", url: `/api/external-stream/${session.id}/${bearer}` })).statusCode).toBe(200);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect((await request(owner, { method: "POST", url: root + "transcode/release", csrf: true, payload: { generation: child[1] } })).statusCode).toBe(200);
    } finally { await on.close(); }
  });

  it("transcode release: requires cookie auth, CSRF and the exact active profile without revealing foreign sessions", async () => {
    const on = await buildTranscodeApp();
    const release = vi.spyOn(TranscodeRegistry.prototype, "releaseGeneration").mockResolvedValue("released");
    try {
      const owner = await setupOwner(on);
      await createProfile(owner, "release-other", "release-other-password");
      const other = await login(on, "release-other", "release-other-password");
      const session = await createRawSession(owner);
      const url = `/api/stream/${session.id}/transcode/release`;
      const payload = { generation: "transcode-exact" };
      expect((await request({ app: on, cookies: new Map() }, { method: "POST", url, payload, headers: { authorization: session.playbackAuthorization } })).statusCode).toBe(401);
      expect((await request(owner, { method: "POST", url, payload })).statusCode).toBe(403);
      expect((await request(other, { method: "POST", url, payload, csrf: true })).statusCode).toBe(404);
      expect((await request(owner, { method: "POST", url: "/api/stream/missing/transcode/release", payload, csrf: true })).statusCode).toBe(404);
      expect(release).not.toHaveBeenCalled();
      expect((await request(owner, { method: "POST", url, payload, csrf: true })).statusCode).toBe(200);
      expect(release).toHaveBeenCalledExactlyOnceWith(session.id, "transcode-exact");
      expect((await request(owner, { method: "POST", url, payload: { ...payload, closed: true }, csrf: true })).statusCode).toBe(200);
      expect(release).toHaveBeenLastCalledWith(session.id, "transcode-exact", true);
    } finally { release.mockRestore(); await on.close(); }
  });

  it("transcode release: rejects malformed generation bodies and bounds repeated mutations", async () => {
    const on = await buildTranscodeApp();
    const release = vi.spyOn(TranscodeRegistry.prototype, "releaseGeneration").mockResolvedValue("released");
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const url = `/api/stream/${session.id}/transcode/release`;
      for (const payload of [{}, { generation: "../other" }, { generation: "transcode-" }, { generation: "transcode-exact", sessionId: "other" }, { generation: "transcode-exact", closed: false }]) {
        expect((await request(owner, { method: "POST", url, csrf: true, payload })).statusCode).toBe(400);
      }
      expect(release).not.toHaveBeenCalled();
      for (let n = 0; n < 6; n++) expect((await request(owner, { method: "POST", url, csrf: true, payload: { generation: "transcode-exact" } })).statusCode).toBe(200);
      expect((await request(owner, { method: "POST", url, csrf: true, payload: { generation: "transcode-exact" } })).statusCode).toBe(429);
      expect(release).toHaveBeenCalledTimes(6);
    } finally { release.mockRestore(); await on.close(); }
  });

  it.each([["conflict", 409], ["unconfirmed", 503]] as const)("transcode release: %s cannot confirm a stopped encoder", async (outcome, status) => {
    const on = await buildTranscodeApp();
    const release = vi.spyOn(TranscodeRegistry.prototype, "releaseGeneration").mockResolvedValue(outcome);
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const result = await request(owner, { method: "POST", url: `/api/stream/${session.id}/transcode/release`, csrf: true, payload: { generation: "transcode-exact" } });
      expect(result.statusCode).toBe(status);
      expect(json(result)).not.toEqual({ ok: true });
    } finally { release.mockRestore(); await on.close(); }
  });

  it("transcode release: refuses expired, revoked and direct-torrent rows before touching an encoder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yawf-release117-"));
    const databasePath = join(dir, "test.sqlite");
    const on = await buildTranscodeApp({ databasePath });
    const release = vi.spyOn(TranscodeRegistry.prototype, "releaseGeneration").mockResolvedValue("released");
    let db: DatabaseSync | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      db = new DatabaseSync(databasePath);
      const post = () => request(owner, { method: "POST", url: `/api/stream/${session.id}/transcode/release`, csrf: true, payload: { generation: "transcode-exact" } });
      expect((await post()).statusCode).toBe(200);
      release.mockClear();
      db.prepare("UPDATE stream_sessions SET source_kind = 'direct_torrent' WHERE id = ?").run(session.id);
      expect((await post()).statusCode).toBe(404);
      db.prepare("UPDATE stream_sessions SET source_kind = 'http', expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(session.id);
      expect((await post()).statusCode).toBe(404);
      db.prepare("UPDATE stream_sessions SET expires_at = '2099-01-01T00:00:00.000Z', revoked_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(session.id);
      expect((await post()).statusCode).toBe(404);
      expect(release).not.toHaveBeenCalled();
    } finally { db?.close(); release.mockRestore(); await on.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it.each(["exit", "error"] as const)("transcode: rejects a child playlist when %s occurs after lookup but before read completes", async (failure) => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({}, fake);
    let lookup: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const master = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8?quality=480p` });
      expect(master.statusCode).toBe(200);
      const child = master.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const url = `/api/stream/${session.id}/${child}`;
      const healthy = await request(owner, { method: "GET", url });
      expect(healthy.statusCode).toBe(200);
      expect(healthy.body).toContain("#EXT-X-ENDLIST");
      const process = spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>;
      const originalLookup = TranscodeRegistry.prototype.dirForAsset;
      const order: string[] = [];
      lookup = vi.spyOn(TranscodeRegistry.prototype, "dirForAsset").mockImplementationOnce(function (this: TranscodeRegistry, ...args: Parameters<TranscodeRegistry["dirForAsset"]>) {
        const dir = originalLookup.apply(this, args);
        expect(dir).not.toBeNull();
        order.push("lookup");
        // The real asynchronous readFile is unchanged. Fail the child in the
        // microtask immediately after its successful directory lookup.
        queueMicrotask(() => {
          order.push("failure");
          if (failure === "exit") process.emit("exit", 1, null);
          else process.emit("error", new Error("failed while reading playlist"));
        });
        return dir;
      });
      const interrupted = await request(owner, { method: "GET", url });
      expect(order).toEqual(["lookup", "failure"]);
      expect(interrupted.statusCode).toBe(404);
      expect(interrupted.body).not.toContain("#EXTM3U");
      expect(json<{ error: string }>(interrupted).error).toBe("Transcode asset not found.");
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      lookup?.mockRestore();
      await on.close();
    }
  });

  it.each(["exit", "error"] as const)("transcode: a prepared replacement %s during master read cannot detach current playback", async (failure) => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({ maxTranscodes: 2 }, fake);
    let generationLookup: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const first = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=480p` });
      const currentChild = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const currentProcess = spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>;
      const kill = vi.spyOn(currentProcess, "kill");
      const original = TranscodeRegistry.prototype.generationFor;
      const order: string[] = [];
      generationLookup = vi.spyOn(TranscodeRegistry.prototype, "generationFor").mockImplementationOnce(function (this: TranscodeRegistry, ...args: Parameters<TranscodeRegistry["generationFor"]>) {
        const generation = original.apply(this, args);
        const preparedProcess = spawn.mock.results[1]!.value as ReturnType<Transcoder["spawnHls"]>;
        order.push("generation");
        queueMicrotask(() => {
          order.push("failure");
          if (failure === "exit") preparedProcess.emit("exit", 1, null);
          else preparedProcess.emit("error", new Error("prepared replacement failed during master read"));
        });
        return generation;
      });
      const interrupted = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=360p` });
      expect(order).toEqual(["generation", "failure"]);
      expect(interrupted.statusCode).toBe(404);
      expect(interrupted.body).not.toContain("#EXTM3U");
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
    } finally { generationLookup?.mockRestore(); await on.close(); }
  });

  it("transcode: a prepared replacement superseded during master read cannot detach current playback", async () => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({ maxTranscodes: 2 }, fake);
    let generationLookup: ReturnType<typeof vi.spyOn> | undefined;
    let supersession: Promise<string> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const first = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=480p` });
      const currentChild = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const currentProcess = spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>;
      const kill = vi.spyOn(currentProcess, "kill");
      const original = TranscodeRegistry.prototype.generationFor;
      const order: string[] = [];
      generationLookup = vi.spyOn(TranscodeRegistry.prototype, "generationFor").mockImplementationOnce(function (this: TranscodeRegistry, ...args: Parameters<TranscodeRegistry["generationFor"]>) {
        const generation = original.apply(this, args);
        order.push("generation");
        queueMicrotask(() => {
          order.push("supersession");
          supersession = this.ensureJob(session.id, "http://127.0.0.1:9/video", { quality: "720p" });
        });
        return generation;
      });
      const interrupted = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=360p` });
      expect(order).toEqual(["generation", "supersession"]);
      expect(interrupted.statusCode).toBe(404);
      expect(interrupted.body).not.toContain("#EXTM3U");
      expect(supersession).toBeDefined();
      await supersession;
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
    } finally { generationLookup?.mockRestore(); await supersession?.catch(() => undefined); await on.close(); }
  });

  it("transcode: master snapshots describe only published files and never adopt the prepared generation", async () => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({ maxTranscodes: 2 }, fake);
    try {
      const owner = await setupOwner(on); const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const first = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=480p` });
      const old = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      await request(owner, { method: "GET", url: root + old });
      const kill = vi.spyOn(spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>, "kill");
      const url = `${root}index.m3u8?quality=360p&start=29`;
      const initial = await request(owner, { method: "GET", url });
      const child = initial.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      const generation = child.split("=")[1];
      const args = spawn.mock.calls[1]![0]; const dir = dirname(args[args.length - 1]!);
      const text = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6", "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-PLAYLIST-TYPE:EVENT", "#EXTINF:6.000000,", "360p_seg_00000.ts", "#EXTINF:6.000000,", "360p_seg_00001.ts", ""].join("\n");
      writeFileSync(join(dir, "360p.m3u8"), text);
      const missing = await request(owner, { method: "GET", url });
      expect(missing.headers["x-yawf-hls-snapshot-version"]).toBe("1");
      expect(missing.headers["x-yawf-hls-snapshot-frontier"]).toBeUndefined();
      writeFileSync(join(dir, "360p_seg_00001.ts"), "");
      const empty = await request(owner, { method: "GET", url });
      expect(empty.headers["x-yawf-hls-snapshot-frontier"]).toBeUndefined();
      writeFileSync(join(dir, "360p_seg_00001.ts"), fakeMpegTsSegment(35 * 90_000));
      writeFileSync(join(dir, "360p.m3u8"), text.replace("#EXTINF:6.000000,\n360p_seg_00001.ts\n", ""));
      const unlisted = await request(owner, { method: "GET", url });
      expect(unlisted.headers["x-yawf-hls-snapshot-frontier"]).toBe("6");
      writeFileSync(join(dir, "360p.m3u8"), text + "#EXT-X-ENDLIST\n");
      const complete = await request(owner, { method: "GET", url });
      expect(complete.headers["x-yawf-hls-snapshot-endlist"]).toBe("1");
      writeFileSync(join(dir, "360p.m3u8"), text);
      const refresh = await request(owner, { method: "GET", url });
      expect(refresh.headers["x-yawf-hls-snapshot-generation"]).toBe(generation);
      expect(refresh.headers["x-yawf-hls-snapshot-frontier"]).toBe("12");
      expect(refresh.headers["x-yawf-hls-snapshot-target"]).toBe("6");
      expect(refresh.headers["x-yawf-hls-snapshot-endlist"]).toBe("0");
      expect(refresh.headers["x-yawf-transcode-quality"]).toBe("360p");
      expect(refresh.headers["x-yawf-transcode-start"]).toBe("29");
      expect(refresh.headers["x-yawf-transcode-audio"]).toBe("0");
      expect(spawn).toHaveBeenCalledTimes(2); expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + old })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: root + child })).statusCode).toBe(200);
      expect(kill).toHaveBeenCalledTimes(1);
    } finally { await on.close(); }
  });

  it("transcode: keeps the readiness and rendition target stable as a short first segment grows", async () => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({ maxTranscodes: 2 }, fake);
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const url = `${root}index.m3u8?quality=480p&start=34`;
      const created = await request(owner, { method: "GET", url });
      const child = created.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const dir = dirname(spawn.mock.calls[0]![0].at(-1)!);
      const playlist = (target: number, tail?: string) => [
        "#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${target}`,
        "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-PLAYLIST-TYPE:EVENT",
        "#EXTINF:4.800000,", "480p_seg_00000.ts", ...(tail == null ? [] : [
          `#EXTINF:${tail},`, "480p_seg_00001.ts",
        ]), "",
      ].join("\n");
      const check = async (target: number, frontier: string, tail?: string) => {
        writeFileSync(join(dir, "480p.m3u8"), playlist(target, tail));
        const master = await request(owner, { method: "GET", url });
        expect(master.headers["x-yawf-hls-snapshot-frontier"]).toBe(frontier);
        expect(master.headers["x-yawf-hls-snapshot-generation"]).toBe(child.split("=")[1]);
        expect(master.headers["x-yawf-hls-snapshot-target"]).toBe("6");
        const rendition = await request(owner, { method: "GET", url: root + child });
        expect(rendition.statusCode).toBe(200);
        expect(rendition.body).toContain("#EXT-X-TARGETDURATION:6\n");
        expect(rendition.body).toContain("#EXTINF:4.800000,\n");
        expect(rendition.body).toContain("480p_seg_00000.ts?generation=");
      };
      await check(5, "4.8");
      writeFileSync(join(dir, "480p_seg_00001.ts"), fakeMpegTsSegment(39 * 90_000));
      await check(6, "10.8", "6.000000");
      writeFileSync(join(dir, "480p.m3u8"), playlist(7, "6.500000"));
      const oversized = await request(owner, { method: "GET", url });
      expect(oversized.headers["x-yawf-hls-snapshot-version"]).toBe("1");
      expect(oversized.headers["x-yawf-hls-snapshot-target"]).toBeUndefined();
      expect((await request(owner, { method: "GET", url: root + child })).statusCode).toBe(503);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally { await on.close(); }
  });

  it("transcode: abandoned prepared replacement keeps current playback and lease alive", async () => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({ maxTranscodes: 2 }, fake);
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const first = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=480p` });
      const currentChild = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect((await request(owner, { method: "GET", url: root + currentChild })).statusCode).toBe(200);
      const currentProcess = spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>;
      const kill = vi.spyOn(currentProcess, "kill");
      const prepared = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=360p` });
      expect(prepared.statusCode).toBe(200);
      const preparedChild = prepared.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(200);
      // Segment prefetch is not activation. Neither is a legacy unqualified read.
      expect((await request(owner, { method: "GET", url: root + preparedChild.replace("360p.m3u8", "360p_seg_00000.ts") })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: `${root}360p.m3u8` })).statusCode).toBe(404);
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
      // A playlist outside the configured cadence must not retire playback.
      const candidatePath = join(dirname(spawn.mock.calls[1]![0].at(-1)!), "360p.m3u8");
      const validCandidate = readFileSync(candidatePath, "utf8");
      const invalidCandidate = validCandidate.replace(/#EXTINF:[0-9.]+,/, "#EXTINF:6.500000,");
      expect(invalidCandidate).not.toBe(validCandidate);
      writeFileSync(candidatePath, invalidCandidate);
      expect((await request(owner, { method: "GET", url: root + preparedChild })).statusCode).toBe(503);
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
      writeFileSync(candidatePath, validCandidate);
      // A committed engine's exact valid rendition read activates the job.
      expect((await request(owner, { method: "GET", url: root + preparedChild })).statusCode).toBe(200);
      expect(kill).toHaveBeenCalledTimes(1);
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(404);
      expect((await request(owner, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(200);
      // An old in-flight rendition remains readable, but cannot reactivate A.
      expect((await request(owner, { method: "GET", url: root + currentChild })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(200);
      expect(spawn).toHaveBeenCalledTimes(2);
    } finally { await on.close(); }
  });

  it.each(["exit", "error"] as const)("transcode: a prepared replacement %s during playlist read leaves current playback alive", async (failure) => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({ maxTranscodes: 2 }, fake);
    let lookup: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const first = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=480p` });
      const currentChild = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const currentProcess = spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>;
      const kill = vi.spyOn(currentProcess, "kill");
      const prepared = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=360p` });
      const preparedChild = prepared.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      const preparedProcess = spawn.mock.results[1]!.value as ReturnType<Transcoder["spawnHls"]>;
      const originalLookup = TranscodeRegistry.prototype.dirForAsset;
      const order: string[] = [];
      lookup = vi.spyOn(TranscodeRegistry.prototype, "dirForAsset").mockImplementationOnce(function (this: TranscodeRegistry, ...args: Parameters<TranscodeRegistry["dirForAsset"]>) {
        const dir = originalLookup.apply(this, args);
        expect(dir).not.toBeNull();
        order.push("lookup");
        queueMicrotask(() => {
          order.push("failure");
          if (failure === "exit") preparedProcess.emit("exit", 1, null);
          else preparedProcess.emit("error", new Error("prepared replacement failed while reading"));
        });
        return dir;
      });
      const interrupted = await request(owner, { method: "GET", url: root + preparedChild });
      expect(order).toEqual(["lookup", "failure"]);
      expect(interrupted.statusCode).toBe(404);
      expect(interrupted.body).not.toContain("#EXTM3U");
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: root + currentChild })).statusCode).toBe(200);
      expect(spawn).toHaveBeenCalledTimes(2);
    } finally { lookup?.mockRestore(); await on.close(); }
  });

  it("transcode: a prepared replacement cannot be activated by an unauthenticated or other-profile read", async () => {
    const on = await buildTranscodeApp({ maxTranscodes: 2 });
    try {
      const owner = await setupOwner(on);
      await createProfile(owner, "replacement-other", "replacement-password");
      const other = await login(on, "replacement-other", "replacement-password");
      const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const first = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=480p` });
      const currentChild = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const prepared = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=360p` });
      const preparedChild = prepared.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect((await request({ app: on, cookies: new Map() }, { method: "GET", url: root + preparedChild })).statusCode).toBe(401);
      expect((await request(other, { method: "GET", url: root + preparedChild })).statusCode).toBe(404);
      expect((await request({ app: on, cookies: new Map() }, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(401);
      expect((await request(other, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(404);
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(200);
      const bearer = { app: on, cookies: new Map<string, string>() };
      expect((await request(bearer, { method: "HEAD", url: root + preparedChild, headers: { authorization: session.playbackAuthorization } })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
      expect((await request(bearer, { method: "GET", url: root + preparedChild, headers: { authorization: session.playbackAuthorization } })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(404);
    } finally { await on.close(); }
  });

  it("transcode: retention HEAD before the replacement child GET keeps both readers valid without adoption", async () => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({ maxTranscodes: 2 }, fake);
    let bodyLookup: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const root = `/api/stream/${session.id}/`;
      const first = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=480p` });
      const currentChild = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect((await request(owner, { method: "GET", url: root + currentChild })).statusCode).toBe(200);
      const currentProcess = spawn.mock.results[0]!.value as ReturnType<Transcoder["spawnHls"]>;
      const kill = vi.spyOn(currentProcess, "kill");
      const prepared = await request(owner, { method: "GET", url: `${root}index.m3u8?quality=360p` });
      const preparedChild = prepared.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      bodyLookup = vi.spyOn(TranscodeRegistry.prototype, "dirForAsset").mockImplementation(() => {
        throw new Error("Retention must not read or adopt a rendition");
      });
      // A mounted engine's retention effect can run before its asynchronous
      // HLS import and first exact rendition GET. This is not an expired job.
      const earlyLease = await request(owner, { method: "HEAD", url: root + preparedChild });
      expect(earlyLease.statusCode).toBe(200);
      expect(earlyLease.body).toBe("");
      expect(earlyLease.headers["cache-control"]).toBe("private, no-store");
      expect(bodyLookup).not.toHaveBeenCalled();
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(200);
      bodyLookup.mockRestore(); bodyLookup = undefined;
      expect((await request(owner, { method: "GET", url: root + currentChild })).statusCode).toBe(200);
      expect(kill).not.toHaveBeenCalled();
      // Only consuming B's exact child adopts it and retires A.
      expect((await request(owner, { method: "GET", url: root + preparedChild })).statusCode).toBe(200);
      expect(kill).toHaveBeenCalledTimes(1);
      expect((await request(owner, { method: "HEAD", url: root + preparedChild })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: root + currentChild })).statusCode).toBe(404);
      expect((await request(owner, { method: "GET", url: root + currentChild })).statusCode).toBe(200);
      expect(spawn).toHaveBeenCalledTimes(2);
    } finally { bodyLookup?.mockRestore(); await on.close(); }
  });

  it("transcode HEAD retention uses an authenticated empty fast path without asset body work", async () => {
    const fake = makeFakeTranscoder();
    const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({}, fake);
    let legacy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const master = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8?quality=480p` });
      const child = master.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      legacy = vi.spyOn(TranscodeRegistry.prototype, "dirForAsset").mockImplementation(() => { throw new Error("Unexpected body-serving path"); });
      const head = await request(owner, { method: "HEAD", url: `/api/stream/${session.id}/${child}` });
      expect(head.statusCode).toBe(200);
      expect(head.body).toBe("");
      expect(head.headers["cache-control"]).toBe("private, no-store");
      expect(legacy).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally { legacy?.mockRestore(); await on.close(); }
  });

  it("transcode HEAD retention refuses retired generations while normal GET grace remains", async () => {
    const on = await buildTranscodeApp();
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const first = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8?quality=480p` });
      const child = first.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const next = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8?quality=360p` });
      const replacement = next.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect((await request(owner, { method: "HEAD", url: `/api/stream/${session.id}/${child}` })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/${replacement}` })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: `/api/stream/${session.id}/${child}` })).statusCode).toBe(404);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/${child}` })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: `/api/stream/${session.id}/${replacement}` })).statusCode).toBe(200);
    } finally { await on.close(); }
  });

  it("transcode HEAD retention enforces existing owner and revocation authorization", async () => {
    const on = await buildTranscodeApp();
    try {
      const owner = await setupOwner(on);
      await createProfile(owner, "lease-other", "lease-password");
      const other = await login(on, "lease-other", "lease-password");
      const session = await createRawSession(owner);
      const master = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8?quality=480p` });
      const child = master.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      const url = `/api/stream/${session.id}/${child}`;
      expect((await request({ app: on, cookies: new Map() }, { method: "HEAD", url })).statusCode).toBe(401);
      expect((await request(other, { method: "HEAD", url })).statusCode).toBe(404);
      expect((await request({ app: on, cookies: new Map() }, { method: "HEAD", url, headers: { authorization: session.playbackAuthorization } })).statusCode).toBe(200);
      await request(owner, { method: "POST", url: `/api/admin/streams/${session.id}/revoke`, csrf: true });
      expect((await request(owner, { method: "HEAD", url })).statusCode).toBe(404);
    } finally { await on.close(); }
  });

  it("transcode HEAD retention bounds request rate without restarting work", async () => {
    const fake = makeFakeTranscoder(); const spawn = vi.spyOn(fake, "spawnHls");
    const on = await buildTranscodeApp({}, fake);
    try {
      const owner = await setupOwner(on); const session = await createRawSession(owner);
      const master = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8?quality=480p` });
      const child = master.body.match(/^480p\.m3u8\?generation=[^\r\n]+/m)![0];
      for (let i = 0; i < 12; i += 1) expect((await request(owner, { method: "HEAD", url: `/api/stream/${session.id}/${child}` })).statusCode).toBe(200);
      expect((await request(owner, { method: "HEAD", url: `/api/stream/${session.id}/${child}` })).statusCode).toBe(429);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally { await on.close(); }
  });

  it("transcode OFF: routes 404, capability false, and the proxy is unchanged", async () => {
    const off = await buildTranscodeApp({ enableTranscode: false });
    upstream = createServer((_req, res) => {
      const body = Buffer.from("hello-bytes");
      res.writeHead(200, {
        "content-length": String(body.length),
        "content-type": "video/mp4",
        "accept-ranges": "bytes",
      });
      res.end(body);
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Expected TCP test server.");
    upstreamUrl = `http://127.0.0.1:${address.port}/v`;
    try {
      const owner = await setupOwner(off);
      const session = await createRawSession(owner, upstreamUrl);
      expect(
        json<{ transcodeAvailable: boolean }>(await request(owner, { method: "GET", url: "/api/bootstrap" })).transcodeAvailable,
      ).toBe(false);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` })).statusCode).toBe(404);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/seg_00000.ts` })).statusCode).toBe(404);
      // The plain proxy still works (byte-identical to before this feature).
      const proxied = await request(owner, { method: "GET", url: session.playbackUrl });
      expect(proxied.statusCode).toBe(200);
      expect(proxied.body).toBe("hello-bytes");
    } finally {
      await off.close();
    }
  });

  it("transcode: ffmpeg absent → capability false and routes 404 even with the flag on", async () => {
    const noFfmpeg = await buildTranscodeApp({ enableTranscode: true }, makeFakeTranscoder({ detect: false }));
    try {
      const owner = await setupOwner(noFfmpeg);
      const session = await createRawSession(owner);
      expect(
        json<{ transcodeAvailable: boolean }>(await request(owner, { method: "GET", url: "/api/bootstrap" })).transcodeAvailable,
      ).toBe(false);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` })).statusCode).toBe(404);
    } finally {
      await noFfmpeg.close();
    }
  });

  it("transcode startup recovery restores HLS after a transient boot timeout without restarting", async () => {
    const inspection = vi.fn<NonNullable<Transcoder["inspectStartup"]>>()
      .mockResolvedValueOnce({ state: "retryable-timeout" })
      .mockResolvedValueOnce({ state: "ready", capabilities: {
        videoEncoders: ["libx264"], toneMapping: true, audioTrackSelection: true,
      } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let on: FastifyInstance | undefined;
    try {
      on = await buildTranscodeApp({ transcodeVideoEncoder: "h264_nvenc", updateCheck: false }, {
        ...makeFakeTranscoder(), inspectStartup: inspection,
      });
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const bootstrap = () => request(owner, { method: "GET", url: "/api/bootstrap" });
      const pending = await bootstrap();
      expect(pending.headers["cache-control"]).toBe("private, no-store");
      expect(pending.json()).toMatchObject({ transcodeAvailable: false, transcodeRetryPending: true });
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` })).statusCode).toBe(404);
      expect(inspection).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_000);
      const ready = (await bootstrap()).json();
      expect(ready).not.toHaveProperty("transcodeRetryPending");
      expect(ready).toMatchObject({ transcodeAvailable: true, transcodeCapabilities: {
        hardwareEncoder: "libx264", availableVideoEncoders: ["libx264"], audioTrackSelection: true,
      } });
      vi.useRealTimers();
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8?quality=480p` })).statusCode).toBe(200);
      expect(inspection).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); await on?.close(); }
  });

  it.each(["disabled", "permanent", "retry exhausted", "shutdown before retry", "shutdown during retry"] as const)(
    "transcode startup recovery is bounded or inert: %s", async (scenario) => {
      let complete!: (value: Awaited<ReturnType<NonNullable<Transcoder["inspectStartup"]>>>) => void;
      const inspection = vi.fn<NonNullable<Transcoder["inspectStartup"]>>();
      inspection.mockResolvedValueOnce({ state: scenario === "permanent" ? "unavailable" : "retryable-timeout" });
      if (scenario === "shutdown during retry") {
        inspection.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
      } else inspection.mockResolvedValue({ state: "retryable-timeout" });
      const start = vi.spyOn(TranscodeRegistry.prototype, "start");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let on: FastifyInstance | undefined;
      try {
        on = await buildTranscodeApp({ enableTranscode: scenario !== "disabled" }, {
          ...makeFakeTranscoder(), inspectStartup: inspection,
        });
        if (scenario === "shutdown before retry") { await on.close(); on = undefined; }
        await vi.advanceTimersByTimeAsync(6_000);
        if (scenario === "shutdown during retry") {
          await on.close();
          expect(inspection.mock.calls[1]?.[0]?.aborted).toBe(true);
          complete({ state: "ready", capabilities: { videoEncoders: ["libx264"], toneMapping: true } });
          on = undefined;
        } else if (on != null) {
          const response = await on.inject({ method: "GET", url: "/api/bootstrap" });
          expect(response.json()).toMatchObject({ transcodeAvailable: false });
          expect(response.json()).not.toHaveProperty("transcodeRetryPending");
        }
        await vi.advanceTimersByTimeAsync(60_000);
        expect(start).not.toHaveBeenCalled();
        expect(inspection).toHaveBeenCalledTimes(scenario === "disabled" ? 0 : scenario === "permanent" || scenario === "shutdown before retry" ? 1 : 2);
      } finally { vi.useRealTimers(); await on?.close(); start.mockRestore(); }
    },
  );

  it("transcode: reports detected encoders and safely falls back to software", async () => {
    const base = makeFakeTranscoder();
    const detected: Transcoder = {
      ...base,
      async capabilities() {
        return {
          toneMapping: true,
          videoEncoders: ["libx264"],
        };
      },
    };
    const fallback = await buildTranscodeApp(
      {
        enableTranscode: true,
        transcodeVideoEncoder: "h264_nvenc",
      },
      detected,
    );
    try {
      const owner = await setupOwner(fallback);
      const bootstrap = json<{
        transcodeAvailable: boolean;
        transcodeCapabilities: {
          hardwareEncoder: string;
          availableVideoEncoders: string[];
          toneMapping: boolean;
        };
      }>(await request(owner, { method: "GET", url: "/api/bootstrap" }));
      expect(bootstrap.transcodeAvailable).toBe(true);
      expect(bootstrap.transcodeCapabilities).toMatchObject({
        hardwareEncoder: "libx264",
        availableVideoEncoders: ["libx264"],
        toneMapping: true,
      });
    } finally {
      await fallback.close();
    }
  });

  it("transcode ON (+ffmpeg): advertises the capability and serves an HLS manifest + segment", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true });
    try {
      const owner = await setupOwner(on);
      expect(
        json<{ transcodeAvailable: boolean }>(await request(owner, { method: "GET", url: "/api/bootstrap" })).transcodeAvailable,
      ).toBe(true);
      const session = await createRawSession(owner);

      const manifest = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` });
      expect(manifest.statusCode).toBe(200);
      expect(String(manifest.headers["content-type"])).toContain("application/vnd.apple.mpegurl");
      expect(manifest.body).toContain("#EXTM3U");
      // Relative renditions preserve a reverse proxy's mounted server prefix.
      expect(manifest.body).toContain("1080p.m3u8");
      expect(manifest.body).toContain("720p.m3u8");
      expect(manifest.body).toContain("480p.m3u8");
      expect(manifest.body).toContain("360p.m3u8");
      expect(manifest.body).not.toContain(`/api/stream/${session.id}/1080p.m3u8`);
      expect(
        new URL(
          "1080p.m3u8",
          `https://server.example/yawf/api/stream/${session.id}/index.m3u8`,
        ).pathname,
      ).toBe(`/yawf/api/stream/${session.id}/1080p.m3u8`);

      const variant = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/1080p.m3u8`,
      });
      expect(variant.statusCode).toBe(200);
      expect(variant.body).toContain(
        "#EXT-X-START:TIME-OFFSET=0,PRECISE=YES",
      );
      expect(variant.body).toContain("1080p_seg_00000.ts");

      const seg = await request(owner, { method: "GET", url: `/api/stream/${session.id}/1080p_seg_00000.ts` });
      expect(seg.statusCode).toBe(200);
      expect(String(seg.headers["content-type"])).toContain("video/mp2t");
    } finally {
      await on.close();
    }
  });

  it("transcode: accepts a stream-scoped bearer for manifests and segments only", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const native = { app: on, cookies: new Map<string, string>() };

      const manifest = await request(native, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8`,
        headers: { authorization: session.playbackAuthorization },
      });
      expect(manifest.statusCode).toBe(200);

      const segment = await request(native, {
        method: "GET",
        url: `/api/stream/${session.id}/1080p_seg_00000.ts`,
        headers: { authorization: session.playbackAuthorization },
      });
      expect(segment.statusCode).toBe(200);

      const invalid = await request(native, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8`,
        headers: { authorization: `Bearer ${"A".repeat(43)}` },
      });
      expect(invalid.statusCode).toBe(404);

      const otherSession = await createRawSession(owner);
      const crossSession = await request(native, {
        method: "GET",
        url: `/api/stream/${session.id}/1080p_seg_00000.ts`,
        headers: { authorization: otherSession.playbackAuthorization },
      });
      expect(crossSession.statusCode).toBe(404);
    } finally {
      await on.close();
    }
  });

  it("transcode: serves a generation-bound WebVTT playlist only for a probed embedded track", async () => {
    const base = makeFakeTranscoder();
    const spawned: string[][] = [];
    const subtitleTranscoder: Transcoder = {
      ...base,
      async capabilities() {
        return {
          toneMapping: false,
          videoEncoders: ["libx264"],
          subtitleSidecar: true,
          audioTrackSelection: true,
        };
      },
      async probeStreams() {
        return {
          audio: true,
          subtitle: true,
          subtitleLanguage: "eng",
          audioTracks: [
            { index: 0, language: "eng", label: "English", default: true },
          ],
        };
      },
      spawnHls(args) {
        spawned.push(args);
        return base.spawnHls(args);
      },
    };
    const on = await buildTranscodeApp(
      { enableTranscode: true },
      subtitleTranscoder,
    );
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const manifest = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?profile=data-saver&start=120&hdr=preserve&subtitles=preserve`,
      });
      expect(manifest.statusCode).toBe(200);
      expect(manifest.headers["x-yawf-playback-decision"]).toBe("transcode");
      expect(manifest.headers["x-yawf-transcode-profile"]).toBe("data-saver");
      expect(manifest.headers["x-yawf-transcode-start"]).toBe("120");
      expect(manifest.body).toContain('TYPE=SUBTITLES,GROUP-ID="subs"');
      expect(manifest.body).toContain('NAME="Embedded subtitles",LANGUAGE="en"');
      expect(manifest.body).toContain('SUBTITLES="subs"');
      const subtitleUri = manifest.body.match(/URI="([^"]+)"/)?.[1];
      expect(subtitleUri).toMatch(
        /^480p_subtitles\.m3u8\?generation=transcode-[A-Za-z0-9_-]+$/,
      );
      expect(spawned).toHaveLength(1);
      expect(spawned[0]).toContain("0:s:0");
      expect(spawned[0]).not.toContain("subtitles.vtt");
      const video = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/480p_seg_00000.ts?${subtitleUri!.split("?")[1]}`,
      });
      expect(video.statusCode).toBe(200);
      expect(video.rawPayload).toEqual(fakeMpegTsSegment(120 * 90_000));

      const subtitlePlaylist = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/${subtitleUri}`,
      });
      expect(subtitlePlaylist.statusCode).toBe(200);
      expect(String(subtitlePlaylist.headers["content-type"])).toContain(
        "application/vnd.apple.mpegurl",
      );
      expect(subtitlePlaylist.body).toContain("#EXT-X-PLAYLIST-TYPE:EVENT");
      const subtitleSegment = subtitlePlaylist.body.match(
        /^(480p\d{1,5}\.vtt\?generation=[^\r\n]+)$/m,
      )?.[1];
      expect(subtitleSegment).toBeDefined();
      const subtitles = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/${subtitleSegment}`,
      });
      expect(subtitles.statusCode).toBe(200);
      expect(String(subtitles.headers["content-type"])).toContain("text/vtt");
      expect(subtitles.body).toContain("WEBVTT");
      expect(subtitles.body).toContain(
        "X-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:0",
      );
      expect(subtitles.body).toContain(
        "02:01.000 --> 02:02.000\nHello",
      );

      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/subtitles.vtt`,
      })).statusCode).toBe(404);
      expect((await request({ app: on, cookies: new Map() }, {
        method: "GET",
        url: `/api/stream/${session.id}/${subtitleUri}`,
      })).statusCode).toBe(401);
      const replacement = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=480p&subtitles=preserve`,
      });
      expect(replacement.statusCode).toBe(200);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/${subtitleSegment}`,
      })).body).toBe(subtitles.body);
    } finally {
      await on.close();
    }
  });

  it.each([
    [0, 0, true],
    [0, 5, false],
    [5, 0, false],
    [5, 5, true],
  ] as const)("transcode: preserves output-domain cue bytes for source origin %i seek %i audio %s", async (sourceVideoOrigin, startSeconds, audio) => {
    const base = makeFakeTranscoder({ sourceVideoOrigin });
    let cuePath = "";
    const raw = [
      "WEBVTT", "", "identifier",
      `00:${String(sourceVideoOrigin + 1).padStart(2, "0")}.000 --> 00:${String(sourceVideoOrigin + 4).padStart(2, "0")}.000 align:start`,
      "Payload --> unchanged", "",
      `00:${String(sourceVideoOrigin + 7).padStart(2, "0")}.000 --> 00:${String(sourceVideoOrigin + 10).padStart(2, "0")}.000`,
      "Later cue", "",
    ].join("\r\n");
    const on = await buildTranscodeApp({ enableTranscode: true }, {
      ...base,
      async capabilities() {
        return { toneMapping: false, videoEncoders: ["libx264"], subtitleSidecar: true, audioTrackSelection: true };
      },
      async probeStreams() {
        // No qualified source-origin metadata is required for this clock path.
        return { audio, subtitle: true, audioTracks: [], durationSeconds: null };
      },
      spawnHls(args) {
        const child = base.spawnHls(args);
        cuePath = join(dirname(args.at(-1)!), "480p0.vtt");
        writeFileSync(cuePath, raw);
        return child;
      },
    });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const manifest = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=480p&start=${startSeconds}&subtitles=preserve`,
      });
      expect(manifest.statusCode).toBe(200);
      const uri = manifest.body.match(/URI="([^"]+)"/)?.[1];
      expect(uri).toBeDefined();
      const playlist = await request(owner, { method: "GET", url: `/api/stream/${session.id}/${uri}` });
      expect(playlist.statusCode).toBe(200);
      const segment = playlist.body.match(/^(480p0\.vtt\?generation=[^\r\n]+)$/m)?.[1];
      expect(segment).toBeDefined();
      const response = await request(owner, { method: "GET", url: `/api/stream/${session.id}/${segment}` });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(raw.replace("WEBVTT\r\n", "WEBVTT\r\nX-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:0\r\n"));
      expect(readFileSync(cuePath, "utf8")).toBe(raw);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/480p0.vtt?generation=transcode-unknown`,
      })).statusCode).toBe(404);
    } finally {
      await on.close();
    }
  });

  it("transcode: serves a subtitle still showing at the resume point in the first fragment", async () => {
    const base = makeFakeTranscoder();
    const carried = "00:00:02.000 --> 00:05:00.000\nStarted before the resume";
    const readSubtitleOverlap = vi.fn(async () => [
      { start: 2_000, end: 300_000, block: carried },
    ]);
    const on = await buildTranscodeApp({ enableTranscode: true }, {
      ...base,
      async capabilities() {
        return { toneMapping: false, videoEncoders: ["libx264"], subtitleSidecar: true, audioTrackSelection: true };
      },
      async probeStreams() {
        return { audio: true, subtitle: true, audioTracks: [], durationSeconds: null };
      },
      readSubtitleOverlap,
    });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const manifest = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=480p&start=21&subtitles=preserve`,
      });
      expect(manifest.statusCode).toBe(200);
      expect(readSubtitleOverlap).toHaveBeenCalledOnce();
      const uri = manifest.body.match(/URI="([^"]+)"/)?.[1];
      const playlist = await request(owner, { method: "GET", url: `/api/stream/${session.id}/${uri}` });
      const segment = playlist.body.match(/^(480p0\.vtt\?generation=[^\r\n]+)$/m)?.[1];
      expect(segment).toBeDefined();
      const response = await request(owner, { method: "GET", url: `/api/stream/${session.id}/${segment}` });
      expect(response.statusCode).toBe(200);
      expect(response.body.startsWith("WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:0\n")).toBe(true);
      expect(response.body).toContain("Hello");
      expect(response.body).toContain(`\n\n${carried}\n`);
    } finally {
      await on.close();
    }
  });

  it.each([
    ["unknown", null],
    ["absent", { audio: true, subtitle: false, audioTracks: [] }],
  ])("transcode: keeps video playable when subtitle inventory is %s", async (_label, probeResult) => {
    const base = makeFakeTranscoder();
    const spawned: string[][] = [];
    const subtitleTranscoder: Transcoder = {
      ...base,
      async capabilities() {
        return {
          toneMapping: false,
          videoEncoders: ["libx264"],
          subtitleSidecar: true,
          audioTrackSelection: true,
        };
      },
      async probeStreams() {
        return probeResult;
      },
      spawnHls(args) {
        spawned.push(args);
        return base.spawnHls(args);
      },
    };
    const on = await buildTranscodeApp(
      { enableTranscode: true },
      subtitleTranscoder,
    );
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const manifest = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=480p&subtitles=preserve`,
      });
      expect(manifest.statusCode).toBe(200);
      expect(manifest.body).toContain("480p.m3u8");
      expect(manifest.body).not.toContain("EXT-X-MEDIA:TYPE=SUBTITLES");
      expect(manifest.body).not.toContain('SUBTITLES="subs"');
      expect(spawned).toHaveLength(1);
      expect(spawned[0]).not.toContain("0:s:0");
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/480p_subtitles.m3u8`,
      })).statusCode).toBe(404);
    } finally {
      await on.close();
    }
  });

  it("transcode: accepts only known qualities and keeps legacy profile mapping", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true, maxTranscodes: 2 });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const bootstrap = json<{
        transcodeCapabilities: { qualities: string[] };
      }>(await request(owner, { method: "GET", url: "/api/bootstrap" }));
      expect(bootstrap.transcodeCapabilities.qualities).toEqual([
        "auto", "1080p", "720p", "480p", "360p",
      ]);

      const legacy = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?profile=data-saver`,
      });
      expect(legacy.statusCode).toBe(200);
      expect(legacy.headers["x-yawf-transcode-quality"]).toBe("480p");

      const fixed = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=360p`,
      });
      expect(fixed.statusCode).toBe(200);
      expect(fixed.headers["x-yawf-transcode-quality"]).toBe("360p");
      const fixedChild = fixed.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/${fixedChild}`,
      })).statusCode).toBe(200);
      const segment = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/360p_seg_00000.ts`,
      });
      expect(segment.statusCode).toBe(200);

      const adaptive = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=auto`,
      });
      expect(adaptive.statusCode).toBe(200);
      expect(adaptive.body).toContain("360p.m3u8");
      const adaptiveChild = adaptive.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/${adaptiveChild}`,
      })).statusCode).toBe(200);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/360p_seg_00000.ts`,
      })).statusCode).toBe(200);
      const usage = json<{
        totalBytes: number;
        sessions: Array<{ completedAt: string | null }>;
      }>(await request(owner, {
        method: "GET",
        url: "/api/usage/streams",
      }));
      expect(usage.totalBytes).toBeGreaterThanOrEqual(4);
      expect(usage.sessions[0]?.completedAt).toBeNull();

      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=4k`,
      })).statusCode).toBe(400);
    } finally {
      await on.close();
    }
  });

  it("transcode: exposes a cached same-session audio inventory and maps the selected source track", async () => {
    const base = makeFakeTranscoder();
    const spawned: string[][] = [];
    let probes = 0;
    const audioTranscoder: Transcoder = {
      ...base,
      async capabilities() {
        return {
          toneMapping: false,
          videoEncoders: ["libx264"],
          subtitleSidecar: false,
          audioTrackSelection: true,
        };
      },
      async probeStreams() {
        probes += 1;
        return {
          audio: true,
          subtitle: false,
          durationSeconds: 600,
          audioTracks: [
            { index: 0, language: "eng", label: "English", default: false },
            { index: 1, language: "fra", label: "French", default: true },
          ],
        };
      },
      spawnHls(args) {
        spawned.push(args);
        return base.spawnHls(args);
      },
    };
    const on = await buildTranscodeApp({ enableTranscode: true }, audioTranscoder);
    try {
      const owner = await setupOwner(on);
      const health = json<{ transcode: { audioTrackSelection: boolean } }>(
        await request(owner, {
          method: "GET",
          url: "/api/admin/health",
        }),
      );
      expect(health.transcode.audioTrackSelection).toBe(true);
      const session = await createRawSession(owner);
      await createProfile(owner, "audio-other", "audio-other-password");
      const other = await login(on, "audio-other", "audio-other-password");
      expect((await request(other, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks`,
      })).statusCode).toBe(404);
      expect((await request({ app: on, cookies: new Map() }, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks`,
        headers: { authorization: `Bearer ${"Z".repeat(43)}` },
      })).statusCode).toBe(404);
      expect(probes).toBe(0);
      const bearerInventory = await request({ app: on, cookies: new Map() }, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks`,
        headers: { authorization: session.playbackAuthorization },
      });
      expect(bearerInventory.statusCode).toBe(200);
      expect(bearerInventory.headers["cache-control"]).toBe("private, no-store");
      expect(json<{ durationSeconds: number }>(bearerInventory).durationSeconds).toBe(600);
      expect(probes).toBe(1);
      const inventory = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks`,
      });
      expect(inventory.statusCode).toBe(200);
      expect(inventory.headers["cache-control"]).toBe("private, no-store");
      expect(json<{ durationSeconds: number }>(inventory).durationSeconds).toBe(600);
      expect(json<{ tracks: unknown[] }>(inventory).tracks).toEqual([
        { index: 0, language: "eng", label: "English", default: false },
        { index: 1, language: "fra", label: "French", default: true },
      ]);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks`,
      })).statusCode).toBe(200);
      expect(probes).toBe(1);

      const sourceDefault = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=480p`,
      });
      expect(sourceDefault.statusCode).toBe(200);
      expect(sourceDefault.headers["x-yawf-transcode-audio"]).toBe("1");
      expect(spawned.at(-1)).toContain("0:a:1");

      const selected = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=480p&audio=1`,
      });
      expect(selected.statusCode).toBe(200);
      expect(selected.headers["x-yawf-transcode-audio"]).toBe("1");
      expect(spawned.at(-1)).toContain("0:a:1");
      expect(probes).toBe(1);

      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=480p&audio=2`,
      })).statusCode).toBe(400);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?audio=../../etc/passwd`,
      })).statusCode).toBe(400);
    } finally {
      await on.close();
    }
  });

  it("transcode: retries failed audio inventory only for an exact authorized gesture", async () => {
    const base = makeFakeTranscoder();
    let probes = 0;
    const probeOptions: Array<TranscoderStreamProbeOptions | undefined> = [];
    let releaseReplacement: ((value: {
      audio: boolean;
      subtitle: boolean;
      audioTracks: Array<{
        index: number;
        language: string;
        label: string;
        default: boolean;
      }>;
      durationSeconds: number;
    }) => void) | null = null;
    let replacementStarted: (() => void) | null = null;
    const replacementPending = new Promise<void>((resolve) => {
      replacementStarted = resolve;
    });
    const retryTranscoder: Transcoder = {
      ...base,
      async capabilities() {
        return {
          toneMapping: false,
          videoEncoders: ["libx264"],
          subtitleSidecar: false,
          audioTrackSelection: true,
        };
      },
      probeStreams(_upstreamUrl, options) {
        probes += 1;
        probeOptions.push(options);
        if (probes === 1) return Promise.resolve(null);
        replacementStarted!();
        return new Promise((resolve) => {
          releaseReplacement = resolve;
        });
      },
    };
    const on = await buildTranscodeApp({ enableTranscode: true }, retryTranscoder);
    let nowSpy: ReturnType<typeof vi.spyOn> | null = null;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const external = { app: on, cookies: new Map<string, string>() };

      expect((await request(external, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks?retry=1`,
        headers: { authorization: `Bearer ${"Z".repeat(43)}` },
      })).statusCode).toBe(404);
      expect(probes).toBe(0);

      for (const query of ["retry=0", "retry=true", "retry=1&retry=1", "retry=1&extra=1"]) {
        expect((await request(owner, {
          method: "GET",
          url: `/api/stream/${session.id}/audio-tracks?${query}`,
        })).statusCode).toBe(400);
      }
      expect(probes).toBe(0);

      let now = Date.now();
      nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks`,
      })).statusCode).toBe(409);
      expect(probes).toBe(1);
      expect(probeOptions[0]?.timeoutMs).toBe(5_000);
      expect(probeOptions[0]?.signal).toBeInstanceOf(AbortSignal);
      expect(probeOptions[0]?.signal?.aborted).toBe(false);

      now += 5_001;
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks`,
      })).statusCode).toBe(409);
      expect(probes).toBe(1);

      const firstRetry = request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks?retry=1`,
      });
      const sharedRetry = request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks?retry=1`,
      });
      await vi.waitFor(() => expect(probes).toBe(2));
      await replacementPending;
      expect(probeOptions[1]?.timeoutMs).toBe(15_000);
      expect(probeOptions[1]?.signal).toBeInstanceOf(AbortSignal);
      expect(probeOptions[1]?.signal?.aborted).toBe(false);
      releaseReplacement!({
        audio: true,
        subtitle: false,
        audioTracks: [
          { index: 0, language: "eng", label: "English", default: true },
        ],
        durationSeconds: 600,
      });
      const responses = await Promise.all([firstRetry, sharedRetry]);
      expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
      expect(responses.map((response) => json<{ tracks: unknown[] }>(response).tracks)).toEqual([
        [{ index: 0, language: "eng", label: "English", default: true }],
        [{ index: 0, language: "eng", label: "English", default: true }],
      ]);
      expect(responses.map((response) =>
        json<{ durationSeconds: number }>(response).durationSeconds
      )).toEqual([600, 600]);
      expect(probeOptions[1]?.signal?.aborted).toBe(false);

      now += 60_000;
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks?retry=1`,
      })).statusCode).toBe(200);
      expect(probes).toBe(2);
    } finally {
      nowSpy?.mockRestore();
      await on.close();
    }
  });

  it("transcode: disconnect during upstream validation cannot start an audio probe", async () => {
    const base = makeFakeTranscoder();
    const probeStreams = vi.fn(async () => ({
      audio: true,
      subtitle: false,
      audioTracks: [
        { index: 0, language: "eng", label: "English", default: true },
      ],
      durationSeconds: 120,
    }));
    const disconnectTranscoder: Transcoder = {
      ...base,
      async capabilities() {
        return {
          toneMapping: false,
          videoEncoders: ["libx264"],
          subtitleSidecar: false,
          audioTrackSelection: true,
        };
      },
      probeStreams,
    };
    const on = await buildTranscodeApp({ enableTranscode: true }, disconnectTranscoder);
    on.addHook("preHandler", (request, _reply, done) => {
      if (/^\/api\/stream\/[^/]+\/audio-tracks(?:\?|$)/.test(request.url)) {
        queueMicrotask(() => request.raw.emit("aborted"));
      }
      done();
    });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);

      const response = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/audio-tracks?retry=1`,
      });
      expect(response.statusCode).toBe(409);
      expect(probeStreams).not.toHaveBeenCalled();
    } finally {
      await on.close();
    }
  });

  it("transcode: a disconnected manifest cannot start an audio probe or HLS job", async () => {
    const base = makeFakeTranscoder();
    const probeStreams = vi.fn(async () => ({ audio: true, subtitle: false, audioTracks: [] }));
    const spawnHls = vi.fn(base.spawnHls);
    const on = await buildTranscodeApp({}, {
      ...base,
      async capabilities() {
        return { toneMapping: false, subtitleSidecar: true, audioTrackSelection: true };
      },
      probeStreams,
      spawnHls,
    });
    on.addHook("preHandler", (request, _reply, done) => {
      if (/^\/api\/stream\/[^/]+\/index\.m3u8(?:\?|$)/.test(request.url)) {
        queueMicrotask(() => request.raw.emit("aborted"));
      }
      done();
    });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const response = await request(owner, {
        method: "GET", url: `/api/stream/${session.id}/index.m3u8?subtitles=preserve`,
      });
      expect(response.statusCode).toBe(499);
      expect(probeStreams).not.toHaveBeenCalled();
      expect(spawnHls).not.toHaveBeenCalled();
    } finally { await on.close(); }
  });

  it("transcode: one disconnected manifest leaves its coalesced viewer and published output alive", async () => {
    const base = makeFakeTranscoder({ writeOutput: false });
    let dir: string | undefined;
    let child: ReturnType<Transcoder["spawnHls"]> | undefined;
    let kill: ReturnType<typeof vi.spyOn> | undefined;
    const aborts: Array<() => void> = [];
    const signals: AbortSignal[] = [];
    const originalEnsure = TranscodeRegistry.prototype.ensureJob;
    const ensure = vi.spyOn(TranscodeRegistry.prototype, "ensureJob")
      .mockImplementation(function (this: TranscodeRegistry, ...args) {
        if (args[3]?.signal != null) signals.push(args[3].signal);
        return originalEnsure.apply(this, args);
      });
    const on = await buildTranscodeApp({ maxTranscodes: 1 }, {
      ...base,
      spawnHls(args) {
        dir = dirname(args.at(-1)!);
        child = base.spawnHls(args);
        kill = vi.spyOn(child, "kill");
        return child;
      },
    });
    on.addHook("preHandler", (request, _reply, done) => {
      if (/^\/api\/stream\/[^/]+\/index\.m3u8(?:\?|$)/.test(request.url)) {
        aborts.push(() => { request.raw.emit("aborted"); });
      }
      done();
    });
    let first: Promise<LightMyRequestResponse> | undefined;
    let second: Promise<LightMyRequestResponse> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const url = `/api/stream/${session.id}/index.m3u8?quality=360p`;
      first = request(owner, { method: "GET", url });
      second = request(owner, { method: "GET", url });
      await vi.waitFor(() => {
        expect(signals).toHaveLength(2);
        expect(dir).toEqual(expect.any(String));
      });
      aborts[0]!();
      expect((await first).statusCode).toBe(499);
      expect(signals[0]!.aborted).toBe(true);
      expect(signals[1]!.aborted).toBe(false);
      expect(kill).not.toHaveBeenCalled();
      writeFileSync(join(dir!, "stream.m3u8"), "#EXTM3U\n360p.m3u8\n");
      writeFileSync(join(dir!, "360p.m3u8"), FAKE_MANIFEST);
      writeFileSync(join(dir!, "360p_seg_00000.ts"), "coalesced-viewer-segment");
      expect((await second).statusCode).toBe(200);
      await new Promise<void>((resolve) => setImmediate(resolve));
      // Normal response completion is not abandonment of the published job.
      expect(signals[1]!.aborted).toBe(false);
      expect(kill).not.toHaveBeenCalled();
      expect((await request(owner, {
        method: "GET", url: `/api/stream/${session.id}/360p_seg_00000.ts`,
      })).body).toBe("coalesced-viewer-segment");
    } finally {
      for (const abort of aborts) abort();
      if (dir != null) {
        writeFileSync(join(dir, "stream.m3u8"), "#EXTM3U\n");
        writeFileSync(join(dir, "360p_seg_00000.ts"), "cleanup");
      }
      await Promise.allSettled([first, second].filter((value) => value != null));
      await on.close();
      ensure.mockRestore();
    }
  });

  it("transcode: actual HTTP disconnect releases max1 only after the old child exits", async () => {
    const base = makeFakeTranscoder();
    let spawns = 0;
    let oldExited = false;
    let oldChild: (EventEmitter & { kill: ReturnType<typeof vi.fn>; stderr: null }) | undefined;
    const on = await buildTranscodeApp({ maxTranscodes: 1, transcodeStartTimeoutMs: 30_000 }, {
      ...base,
      spawnHls(args) {
        spawns++;
        if (spawns > 1) {
          expect(oldExited).toBe(true);
          return base.spawnHls(args);
        }
        const child = new EventEmitter() as NonNullable<typeof oldChild>;
        let terminating = false;
        child.kill = vi.fn(() => {
          if (!terminating) {
            terminating = true;
            setTimeout(() => {
              oldExited = true;
              child.emit("exit", 0); child.emit("close", 0);
            }, 40);
          }
          return true;
        });
        child.stderr = null;
        oldChild = child;
        return child as unknown as ReturnType<Transcoder["spawnHls"]>;
      },
    });
    const controller = new AbortController();
    let warmup: Promise<unknown> | undefined;
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const baseUrl = await on.listen({ port: 0, host: "127.0.0.1" });
      const url = `${baseUrl}/api/stream/${session.id}/index.m3u8?quality=360p`;
      warmup = fetch(url, { headers: { cookie: cookieHeader(owner) }, signal: controller.signal })
        .catch((error: unknown) => error);
      await vi.waitFor(() => expect(spawns).toBe(1));
      controller.abort();
      await warmup;
      await vi.waitFor(() => expect(oldChild?.kill).toHaveBeenCalledWith("SIGTERM"));
      const recovery = await fetch(`${url}&start=75`, { headers: { cookie: cookieHeader(owner) } });
      expect(recovery.status).toBe(200);
      expect(recovery.headers.get("x-yawf-transcode-start")).toBe("75");
      expect((await recovery.text()).startsWith("#EXTM3U")).toBe(true);
      expect(spawns).toBe(2);
      expect(oldExited).toBe(true);
    } finally {
      controller.abort();
      await warmup;
      await on.close();
    }
  });

  it("transcode: promotes a replacement only after it is playable", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true, maxTranscodes: 2 });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=auto`,
      })).statusCode).toBe(200);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/1080p_seg_00000.ts`,
      })).statusCode).toBe(200);

      const replacement = await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=360p`,
      });
      expect(replacement.statusCode).toBe(200);
      const rendition = replacement.body.match(/^360p\.m3u8\?generation=[^\r\n]+/m)![0];
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/${rendition}`,
      })).statusCode).toBe(200);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/360p_seg_00000.ts`,
      })).statusCode).toBe(200);
      // The previous adaptive directory is cleaned only after the fixed
      // rendition becomes active, so it is no longer exposed by the route.
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/1080p_seg_00000.ts`,
      })).statusCode).toBe(404);
    } finally {
      await on.close();
    }
  });

  it("transcode: retains the active manifest when replacement warm-up fails", async () => {
    const base = makeFakeTranscoder();
    const replacementFails: Transcoder = {
      ...base,
      spawnHls(args) {
        if (
          args.some((arg) => arg.includes("min(360,ih)")) &&
          (args[args.indexOf("-var_stream_map") + 1] === "v:0,a:0,name:360p")
        ) {
          const child = new EventEmitter() as EventEmitter & {
            kill: () => boolean;
            stderr: null;
          };
          child.kill = () => true;
          child.stderr = null;
          return child as unknown as ReturnType<Transcoder["spawnHls"]>;
        }
        return base.spawnHls(args);
      },
    };
    const on = await buildTranscodeApp(
      { enableTranscode: true, transcodeStartTimeoutMs: 100, maxTranscodes: 2 },
      replacementFails,
    );
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=auto`,
      })).statusCode).toBe(200);

      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=360p`,
      })).statusCode).toBe(504);
      // The previously active job continues to serve while the staged process
      // is removed after its timeout.
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/1080p_seg_00000.ts`,
      })).statusCode).toBe(200);
      expect((await request(owner, {
        method: "GET",
        url: `/api/stream/${session.id}/index.m3u8?quality=auto`,
      })).statusCode).toBe(200);
    } finally {
      await on.close();
    }
  });

  it("transcode: a profile cannot read another profile's manifest/segments (IDOR)", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true });
    try {
      const owner = await setupOwner(on);
      await createProfile(owner, "dave", "dave-password");
      const dave = await login(on, "dave", "dave-password");
      const session = await createRawSession(owner);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` })).statusCode).toBe(200);
      expect((await request(dave, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` })).statusCode).toBe(404);
      expect((await request(dave, { method: "GET", url: `/api/stream/${session.id}/seg_00000.ts` })).statusCode).toBe(404);
    } finally {
      await on.close();
    }
  });

  it("transcode: a revoked session is refused by the transcode routes", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` })).statusCode).toBe(200);
      expect((await request(owner, { method: "POST", url: `/api/admin/streams/${session.id}/revoke`, csrf: true })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` })).statusCode).toBe(404);
      expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/seg_00000.ts` })).statusCode).toBe(404);
    } finally {
      await on.close();
    }
  });

  it("transcode: the segment route rejects non-segment paths (no traversal)", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true });
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` }); // start the job
      for (const bad of ["passwd", "seg_00000.ts.bak", "seg_0.ts", "seg_99999.txt", "evil.ts"]) {
        expect((await request(owner, { method: "GET", url: `/api/stream/${session.id}/${bad}` })).statusCode).toBe(404);
      }
    } finally {
      await on.close();
    }
  });

  it("transcode: enforces the concurrency cap (503 when busy)", async () => {
    const on = await buildTranscodeApp({ enableTranscode: true, maxTranscodes: 1 });
    try {
      const owner = await setupOwner(on);
      const s1 = await createRawSession(owner);
      const s2 = await createRawSession(owner);
      expect((await request(owner, { method: "GET", url: `/api/stream/${s1.id}/index.m3u8` })).statusCode).toBe(200);
      expect((await request(owner, { method: "GET", url: `/api/stream/${s2.id}/index.m3u8` })).statusCode).toBe(503);
    } finally {
      await on.close();
    }
  });

  it("transcode: returns 504 when ffmpeg never produces a manifest", async () => {
    const on = await buildTranscodeApp(
      { enableTranscode: true, transcodeStartTimeoutMs: 200 },
      makeFakeTranscoder({ writeOutput: false }), // never writes the HLS output
    );
    try {
      const owner = await setupOwner(on);
      const session = await createRawSession(owner);
      const res = await request(owner, { method: "GET", url: `/api/stream/${session.id}/index.m3u8` });
      expect(res.statusCode).toBe(504);
    } finally {
      await on.close();
    }
  });

  it("restricted role: blocks management routes but allows browse + watchlist", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "rest", "rest-password", "restricted");
    await createProfile(owner, "memb", "memb-password", "member");
    const restricted = await login(app, "rest", "rest-password");
    const member = await login(app, "memb", "memb-password");

    // Management route (profile credential override) is blocked for restricted.
    // requireNotRestricted fires before body parsing, so the 403 is the role gate.
    const restrictedCred = await request(restricted, {
      method: "PUT",
      url: "/api/profile/credentials",
      csrf: true,
      payload: { provider: "tmdb", label: "Mine", value: "abc123" },
    });
    expect(restrictedCred.statusCode).toBe(403);

    // Profile management (PATCH) is blocked for restricted. The role gate runs
    // before the id/ownership check, so any id yields the same 403.
    const restrictedPatch = await request(restricted, {
      method: "PATCH",
      url: "/api/profiles/any-profile-id",
      csrf: true,
      payload: { displayName: "Hacker" },
    });
    expect(restrictedPatch.statusCode).toBe(403);

    // Browse/viewing data is allowed for restricted: write + read the watchlist.
    const restrictedWatchPut = await request(restricted, {
      method: "PUT",
      url: "/api/library/watchlist/tt0111161",
      csrf: true,
      payload: { preview: { id: "tt0111161", title: "Movie" } },
    });
    expect(restrictedWatchPut.statusCode).toBe(200);
    const restrictedWatchGet = await request(restricted, {
      method: "GET",
      url: "/api/library/watchlist",
    });
    expect(restrictedWatchGet.statusCode).toBe(200);

    // A member is unaffected: the same management route succeeds.
    const memberCred = await request(member, {
      method: "PUT",
      url: "/api/profile/credentials",
      csrf: true,
      payload: { provider: "tmdb", label: "Mine", value: "abc123" },
    });
    expect(memberCred.statusCode).toBe(200);

    // The owner is unaffected too.
    const ownerCred = await request(owner, {
      method: "PUT",
      url: "/api/profile/credentials",
      csrf: true,
      payload: { provider: "tmdb", label: "Owner", value: "abc123" },
    });
    expect(ownerCred.statusCode).toBe(200);
  });

  // ---- Account role management (promote / demote) --------------------------

  it("owner promotes and demotes account roles; the change takes effect on the target", async () => {
    const owner = await setupOwner(app);
    const bobId = await createProfile(owner, "bob", "bob-password", "member");

    const promote = await request(owner, {
      method: "POST",
      url: `/api/profiles/${bobId}/role`,
      csrf: true,
      payload: { role: "admin" },
    });
    expect(promote.statusCode).toBe(200);
    const bobAsAdmin = await login(app, "bob", "bob-password");
    expect(
      json<{ session: { role: string } }>(
        await request(bobAsAdmin, { method: "GET", url: "/api/auth/session" }),
      ).session.role,
    ).toBe("admin");

    const demote = await request(owner, {
      method: "POST",
      url: `/api/profiles/${bobId}/role`,
      csrf: true,
      payload: { role: "member" },
    });
    expect(demote.statusCode).toBe(200);
    const bobAsMember = await login(app, "bob", "bob-password");
    expect(
      json<{ session: { role: string } }>(
        await request(bobAsMember, { method: "GET", url: "/api/auth/session" }),
      ).session.role,
    ).toBe("member");
  });

  it("a non-owner admin cannot grant the admin tier but can move member <-> restricted", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "alice", "alice-password", "admin");
    const memberId = await createProfile(owner, "bob", "bob-password", "member");
    const admin = await login(app, "alice", "alice-password");

    const grant = await request(admin, {
      method: "POST",
      url: `/api/profiles/${memberId}/role`,
      csrf: true,
      payload: { role: "admin" },
    });
    expect(grant.statusCode).toBe(403);

    const restrict = await request(admin, {
      method: "POST",
      url: `/api/profiles/${memberId}/role`,
      csrf: true,
      payload: { role: "restricted" },
    });
    expect(restrict.statusCode).toBe(200);
  });

  it("no account can change its own role", async () => {
    const owner = await setupOwner(app);
    const list = await request(owner, { method: "GET", url: "/api/profiles" });
    const ownerAccount = json<{ profiles: Array<{ id: string; username: string }> }>(list).profiles.find(
      (p) => p.username === "owner",
    );
    expect(ownerAccount).toBeTruthy();
    const selfChange = await request(owner, {
      method: "POST",
      url: `/api/profiles/${ownerAccount?.id ?? "missing"}/role`,
      csrf: true,
      payload: { role: "member" },
    });
    expect(selfChange.statusCode).toBe(400);
  });

  it("the role route is admin-only, CSRF-guarded, and 404s an unknown profile", async () => {
    const owner = await setupOwner(app);
    const bobId = await createProfile(owner, "bob", "bob-password", "member");
    const member = await login(app, "bob", "bob-password");

    // A non-admin member is rejected before anything else (requireAdmin).
    expect(
      (
        await request(member, {
          method: "POST",
          url: `/api/profiles/${bobId}/role`,
          csrf: true,
          payload: { role: "restricted" },
        })
      ).statusCode,
    ).toBe(403);
    // Missing CSRF token is rejected for the owner.
    expect(
      (
        await request(owner, {
          method: "POST",
          url: `/api/profiles/${bobId}/role`,
          payload: { role: "admin" },
        })
      ).statusCode,
    ).toBe(403);
    // Unknown profile id.
    expect(
      (
        await request(owner, {
          method: "POST",
          url: "/api/profiles/does-not-exist/role",
          csrf: true,
          payload: { role: "member" },
        })
      ).statusCode,
    ).toBe(404);
  });

  // ---- Household sub-profiles ("who's watching") ---------------------------

  interface AccountProfile {
    id: string;
    displayName: string;
    avatarColor: string | null;
    simpleMode: boolean;
    isDefault: boolean;
  }
  interface ProfileState {
    profiles: AccountProfile[];
    activeProfileId: string;
  }

  async function createAccountProfile(
    client: TestClient,
    payload: Record<string, unknown>,
  ): Promise<string> {
    const response = await request(client, {
      method: "POST",
      url: "/api/account/profiles",
      csrf: true,
      payload,
    });
    expect(response.statusCode).toBe(200);
    return json<{ profile: { id: string } }>(response).profile.id;
  }

  async function switchProfile(
    client: TestClient,
    profileId: string,
  ): Promise<LightMyRequestResponse> {
    return request(client, {
      method: "POST",
      url: "/api/profiles/switch",
      csrf: true,
      payload: { profileId },
    });
  }

  it("creates household sub-profiles under one account and lists them with the default first", async () => {
    const owner = await setupOwner(app);

    const initial = json<ProfileState>(
      await request(owner, { method: "GET", url: "/api/account/profiles" }),
    );
    expect(initial.profiles).toHaveLength(1);
    expect(initial.profiles[0]?.isDefault).toBe(true);
    expect(initial.activeProfileId).toBe(initial.profiles[0]?.id);

    // A viewer profile needs no username; password is optional.
    const kidId = await createAccountProfile(owner, {
      displayName: "Kid",
      avatarColor: "#22c55e",
    });

    const state = json<ProfileState>(
      await request(owner, { method: "GET", url: "/api/account/profiles" }),
    );
    expect(state.profiles).toHaveLength(2);
    expect(state.profiles[0]?.isDefault).toBe(true); // default first
    const kid = state.profiles.find((p) => p.id === kidId);
    expect(kid).toMatchObject({ displayName: "Kid", avatarColor: "#22c55e", isDefault: false });

    // bootstrap + session both echo the picker payload.
    const boot = json<{ profiles: ProfileState | null }>(
      await request(owner, { method: "GET", url: "/api/bootstrap" }),
    );
    expect(boot.profiles?.profiles).toHaveLength(2);
    const session = json<{ profiles: ProfileState }>(
      await request(owner, { method: "GET", url: "/api/auth/session" }),
    );
    expect(session.profiles.profiles).toHaveLength(2);
  });

  it("switching the active profile changes the data scope (watchlist differs per profile)", async () => {
    const owner = await setupOwner(app);
    const defaultId = json<ProfileState>(
      await request(owner, { method: "GET", url: "/api/account/profiles" }),
    ).activeProfileId;
    const kidId = await createAccountProfile(owner, { displayName: "Kid" });

    // Default profile adds an item.
    await request(owner, {
      method: "PUT",
      url: "/api/library/watchlist/tt-default",
      csrf: true,
      payload: { preview: { id: "tt-default", title: "Default pick" } },
    });

    // Switch to the kid profile - session + active scope follow it.
    const switched = json<{ session: { profileId: string }; profiles: ProfileState }>(
      await switchProfile(owner, kidId),
    );
    expect(switched.session.profileId).toBe(kidId);
    expect(switched.profiles.activeProfileId).toBe(kidId);

    // The kid profile starts empty (data is isolated by the active profile).
    const kidWatchlist = json<{ items: unknown[] }>(
      await request(owner, { method: "GET", url: "/api/library/watchlist" }),
    );
    expect(kidWatchlist.items).toHaveLength(0);

    await request(owner, {
      method: "PUT",
      url: "/api/library/watchlist/tt-kid",
      csrf: true,
      payload: { preview: { id: "tt-kid", title: "Kid pick" } },
    });
    const kidAfter = json<{ items: Array<{ mediaId: string }> }>(
      await request(owner, { method: "GET", url: "/api/library/watchlist" }),
    );
    expect(kidAfter.items.map((i) => i.mediaId)).toEqual(["tt-kid"]);

    // Switch back to the default - its original item is intact, the kid's is not.
    await switchProfile(owner, defaultId);
    const defaultAfter = json<{ items: Array<{ mediaId: string }> }>(
      await request(owner, { method: "GET", url: "/api/library/watchlist" }),
    );
    expect(defaultAfter.items.map((i) => i.mediaId)).toEqual(["tt-default"]);
  });

  it("renames, recolors, and deletes a sub-profile but keeps the default protected", async () => {
    const owner = await setupOwner(app);
    const defaultId = json<ProfileState>(
      await request(owner, { method: "GET", url: "/api/account/profiles" }),
    ).activeProfileId;
    const kidId = await createAccountProfile(owner, { displayName: "Kid" });

    // Rename + recolor.
    const patched = json<{ profiles: AccountProfile[] }>(
      await request(owner, {
        method: "PATCH",
        url: `/api/account/profiles/${kidId}`,
        csrf: true,
        payload: { displayName: "Teen", avatarColor: "#6366f1" },
      }),
    );
    expect(patched.profiles.find((p) => p.id === kidId)).toMatchObject({
      displayName: "Teen",
      avatarColor: "#6366f1",
    });

    // The default profile can never be deleted.
    const deleteDefault = await request(owner, {
      method: "DELETE",
      url: `/api/account/profiles/${defaultId}`,
      csrf: true,
    });
    expect(deleteDefault.statusCode).toBe(400);

    // A non-default sub-profile deletes cleanly.
    const deleteKid = await request(owner, {
      method: "DELETE",
      url: `/api/account/profiles/${kidId}`,
      csrf: true,
    });
    expect(deleteKid.statusCode).toBe(200);
    const remaining = json<{ profiles: AccountProfile[] }>(deleteKid);
    expect(remaining.profiles).toHaveLength(1);
    expect(remaining.profiles[0]?.id).toBe(defaultId);
  });

  it("a session whose active profile is deleted falls back to the default", async () => {
    const owner = await setupOwner(app);
    const defaultId = json<ProfileState>(
      await request(owner, { method: "GET", url: "/api/account/profiles" }),
    ).activeProfileId;
    const kidId = await createAccountProfile(owner, { displayName: "Kid" });

    await switchProfile(owner, kidId);
    expect(
      json<{ session: { profileId: string } }>(
        await request(owner, { method: "GET", url: "/api/auth/session" }),
      ).session.profileId,
    ).toBe(kidId);

    // Delete the active profile, then confirm the session degrades to default.
    await request(owner, {
      method: "DELETE",
      url: `/api/account/profiles/${kidId}`,
      csrf: true,
    });
    expect(
      json<{ session: { profileId: string } }>(
        await request(owner, { method: "GET", url: "/api/auth/session" }),
      ).session.profileId,
    ).toBe(defaultId);
  });

  it("cannot switch to, read, rename, or delete another account's profile (IDOR-safe)", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "bob", "bob-password");
    const bob = await login(app, "bob", "bob-password");

    // Owner creates a household sub-profile.
    const ownerKidId = await createAccountProfile(owner, { displayName: "Owner Kid" });

    // bob's list never includes the owner's profiles.
    const bobState = json<ProfileState>(
      await request(bob, { method: "GET", url: "/api/account/profiles" }),
    );
    expect(bobState.profiles.some((p) => p.id === ownerKidId)).toBe(false);

    // bob cannot switch to the owner's profile.
    expect((await switchProfile(bob, ownerKidId)).statusCode).toBe(404);
    // bob cannot rename it.
    expect(
      (
        await request(bob, {
          method: "PATCH",
          url: `/api/account/profiles/${ownerKidId}`,
          csrf: true,
          payload: { displayName: "hacked" },
        })
      ).statusCode,
    ).toBe(404);
    // bob cannot delete it.
    expect(
      (
        await request(bob, {
          method: "DELETE",
          url: `/api/account/profiles/${ownerKidId}`,
          csrf: true,
        })
      ).statusCode,
    ).toBe(404);

    // The owner's profile is untouched.
    const ownerState = json<ProfileState>(
      await request(owner, { method: "GET", url: "/api/account/profiles" }),
    );
    expect(ownerState.profiles.find((p) => p.id === ownerKidId)?.displayName).toBe("Owner Kid");
  });

  it("requires auth and CSRF for sub-profile mutations", async () => {
    const owner = await setupOwner(app);
    const kidId = await createAccountProfile(owner, { displayName: "Kid" });

    // Unauthenticated client.
    const anon: TestClient = { app, cookies: new Map() };
    expect(
      (await request(anon, { method: "GET", url: "/api/account/profiles" })).statusCode,
    ).toBe(401);

    // Authenticated but missing CSRF → 403 on every unsafe route.
    expect(
      (
        await request(owner, {
          method: "POST",
          url: "/api/account/profiles",
          payload: { displayName: "NoCsrf" },
        })
      ).statusCode,
    ).toBe(403);
    expect((await request(owner, { method: "POST", url: "/api/profiles/switch", payload: { profileId: kidId } })).statusCode).toBe(403);
    expect(
      (await request(owner, { method: "PATCH", url: `/api/account/profiles/${kidId}`, payload: { displayName: "x" } })).statusCode,
    ).toBe(403);
    expect(
      (await request(owner, { method: "DELETE", url: `/api/account/profiles/${kidId}` })).statusCode,
    ).toBe(403);
  });

  it("restricted role cannot create/manage household sub-profiles", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "limited", "limited-password", "restricted");
    const limited = await login(app, "limited", "limited-password");
    // A restricted account can switch among its own profiles (a viewing
    // convenience) but cannot create/rename/delete them (management).
    expect(
      (await request(limited, { method: "POST", url: "/api/account/profiles", csrf: true, payload: { displayName: "Kid" } })).statusCode,
    ).toBe(403);
  });

  it("sets and clears rolling household bandwidth caps without blocking stream sessions", async () => {
    const owner = await setupOwner(app);
    const kidId = await createAccountProfile(owner, { displayName: "Kid" });

    const set = await request(owner, {
      method: "POST",
      url: "/api/profiles/quota",
      csrf: true,
      payload: { profileId: kidId, capBytes: 1 },
    });
    expect(set.statusCode).toBe(200);
    expect(
      json<{
        profiles: ProfileState;
      }>(set).profiles.profiles.find((profile) => profile.id === kidId),
    ).toMatchObject({
      bandwidthCapBytes: 1,
      bandwidthUsageBytes: 0,
      bandwidthStatus: "ok",
    });

    upstream = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "video/mp4" });
      res.end("over-cap playback still works");
    });
    await new Promise<void>((resolve) => upstream?.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (address == null || typeof address === "string") throw new Error("Test server did not bind");
    const upstreamUrl = `http://127.0.0.1:${address.port}/video`;

    // Warn-only is intentional: this playback makes the profile over cap, and
    // a later stream is still proxied. Do not add a quota check to this path.
    await switchProfile(owner, kidId);
    const first = await request(owner, {
      method: "POST",
      url: "/api/streams/sessions/raw",
      csrf: true,
      payload: { upstreamUrl, contentType: "video/mp4" },
    });
    expect(first.statusCode).toBe(200);
    const firstSession = json<{ session: { id: string; playbackUrl: string } }>(first).session;
    expect((await request(owner, { method: "GET", url: firstSession.playbackUrl })).statusCode).toBe(200);

    const usage = await request(owner, { method: "GET", url: "/api/admin/usage/streams" });
    expect(usage.statusCode).toBe(200);
    expect(
      json<{
        profiles: Array<{
          profileId: string;
          bandwidthCapBytes: number | null;
          bandwidthStatus: string;
        }>;
      }>(
        usage,
      ).profiles.find((profile) => profile.profileId === kidId),
    ).toMatchObject({ bandwidthCapBytes: 1, bandwidthStatus: "over" });

    const second = await request(owner, {
      method: "POST",
      url: "/api/streams/sessions/raw",
      csrf: true,
      payload: { upstreamUrl, contentType: "video/mp4" },
    });
    expect(second.statusCode).toBe(200);
    const secondSession = json<{ session: { playbackUrl: string } }>(second).session;
    expect((await request(owner, { method: "GET", url: secondSession.playbackUrl })).statusCode).toBe(200);

    const clear = await request(owner, {
      method: "POST",
      url: "/api/profiles/quota",
      csrf: true,
      payload: { profileId: kidId, capBytes: null },
    });
    expect(clear.statusCode).toBe(200);
    expect(
      json<{ profiles: ProfileState }>(clear).profiles.profiles.find((profile) => profile.id === kidId),
    ).toMatchObject({ bandwidthCapBytes: null, bandwidthStatus: "ok" });
  });

  it("allows only owner/admin household managers to set bandwidth caps", async () => {
    const owner = await setupOwner(app);
    await createProfile(owner, "member", "member-password");
    const member = await login(app, "member", "member-password");
    const memberProfile = json<ProfileState>(
      await request(member, { method: "GET", url: "/api/account/profiles" }),
    ).activeProfileId;

    expect(
      (
        await request(member, {
          method: "POST",
          url: "/api/profiles/quota",
          csrf: true,
          payload: { profileId: memberProfile, capBytes: 1024 },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("never leaks or lets the client overwrite the protected sub-profile password hash", async () => {
    const owner = await setupOwner(app);
    // A household sub-profile created WITH a password stores a write-only hash.
    const sub = json<{ profile: { id: string } }>(
      await request(owner, {
        method: "POST",
        url: "/api/account/profiles",
        csrf: true,
        payload: { displayName: "Kid", password: "kid-pin-1234" },
      }),
    ).profile.id;
    // Switch to it so /api/settings/profile reads that profile's settings. The
    // profile was created with a password, which is now an enforced switch PIN,
    // so the switch must supply it (a profile with a PIN can no longer be
    // entered credential-free - that is the household gate).
    expect(
      (await request(owner, { method: "POST", url: "/api/profiles/switch", csrf: true, payload: { profileId: sub, password: "kid-pin-1234" } })).statusCode,
    ).toBe(200);
    const settings = json<{ settings: Record<string, string> }>(
      await request(owner, { method: "GET", url: "/api/settings/profile" }),
    ).settings;
    expect(settings.profile_password_hash).toBeUndefined(); // not leaked on read
    expect(settings.profile_gate_kind).toBeUndefined();
    // And the generic settings PUT cannot overwrite/delete the protected key.
    expect(
      (await request(owner, {
        method: "PUT",
        url: "/api/settings/profile",
        csrf: true,
        payload: { key: "profile_password_hash", value: "attacker" },
      })).statusCode,
    ).toBe(403);
    expect(
      (await request(owner, {
        method: "PUT",
        url: "/api/settings/profile",
        csrf: true,
        payload: { key: "profile_gate_kind", value: "none" },
      })).statusCode,
    ).toBe(403);
  });

  it("keeps Direct P2P explicit, range-safe, accounted, and releasable", async () => {
    await app.close();
    const hash = "d".repeat(40);
    const bytes = Buffer.from("0123456789");
    let opens = 0;
    let destroys = 0;
    let closes = 0;
    let delayNextOpen = false;
    const adapter: DirectTorrentAdapter = {
      async open(infoHash) {
        opens += 1;
        if (delayNextOpen) {
          delayNextOpen = false;
          await new Promise((resolve) => setTimeout(resolve, 1_100));
        }
        return {
          infoHash,
          files: [{
            name: "Bound.Movie.2026.1080p.mp4",
            length: bytes.length,
            createReadStream(options) {
              return Readable.from(bytes.subarray(options?.start ?? 0, (options?.end ?? bytes.length - 1) + 1));
            },
          }],
          async destroy() { destroys += 1; },
        };
      },
      async close() { closes += 1; },
    };
    app = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, allowRawStreamUrls: true,
        enableDirectTorrent: true,
      },
      directTorrentAdapter: adapter,
    });
    const owner = await setupOwner(app);
    expect(json<{ directTorrentAvailable: boolean }>(
      await request(owner, { method: "GET", url: "/api/bootstrap" }),
    ).directTorrentAvailable).toBe(true);
    const health = json<{
      config: { directTorrentEnabled: boolean };
      warnings: string[];
    }>(await request(owner, { method: "GET", url: "/api/admin/health" }));
    expect(health.config.directTorrentEnabled).toBe(true);
    expect(health.warnings).toContainEqual(expect.stringContaining("Direct P2P is enabled"));
    await request(owner, {
      method: "PUT", url: "/api/admin/credentials", csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });
    await request(owner, {
      method: "PUT", url: "/api/settings/profile", csrf: true,
      payload: { key: "built_in_indexers_enabled", value: "true" },
    });

    const originalFetch = globalThis.fetch;
    const j200 = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://api.themoviedb.org")) {
        const path = new URL(url).pathname;
        if (path.includes("/find/")) return j200({ movie_results: [{ id: 600 }], tv_results: [] });
        if (path.endsWith("/credits") || path.endsWith("/recommendations")) return j200({ cast: [], results: [] });
        if (/\/movie\/600$/.test(path)) return j200({ id: 600, title: "Bound Movie", genres: [], external_ids: { imdb_id: "tt0000600" } });
        return j200({ results: [] });
      }
      const host = new URL(url).hostname;
      if (host === "apibay.org") {
        return j200([{ id: "1", name: "Bound Movie 2026 1080p", info_hash: hash, leechers: "1", seeders: "5", size: String(bytes.length) }]);
      }
      if (host === "yts.torrentbay.st") return j200({ status: "ok", data: { movies: [] } });
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const payload = {
        infoHash: hash.toUpperCase(), backend: "direct_torrent",
        mediaId: "tmdb-600", mediaType: "movie",
      };
      expect((await request({ app, cookies: new Map() }, {
        method: "POST", url: "/api/streams/resolve", payload,
      })).statusCode).toBe(401);
      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { infoHash: hash },
      })).statusCode).toBe(400);
      expect(opens).toBe(0);
      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true, payload,
      })).statusCode).toBe(400);
      expect(opens).toBe(0);
      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: {
          ...payload,
          infoHash: "e".repeat(40),
          directTorrentAcknowledged: true,
        },
      })).statusCode).toBe(403);
      expect(opens).toBe(0);

      const resolved = await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, directTorrentAcknowledged: true },
      });
      expect(resolved.statusCode).toBe(200);
      const body = json<{
        stream: { streamURL: string; backend: string; playbackAuthorization: string };
        session: { id: string };
      }>(resolved);
      expect(body.stream.backend).toBe("direct_torrent");
      expect(opens).toBe(1);

      const head = await request(owner, {
        method: "HEAD", url: body.stream.streamURL, headers: { range: "bytes=2-5" },
      });
      expect(head.statusCode).toBe(206);
      expect(head.headers["content-range"]).toBe("bytes 2-5/10");
      expect(head.headers["content-length"]).toBe("4");
      expect(head.headers["content-type"]).toBe("video/mp4");
      const externalHead = await request({ app, cookies: new Map() }, {
        method: "HEAD",
        url: `/api/external-stream/${body.session.id}/${body.stream.playbackAuthorization.slice("Bearer ".length)}`,
      });
      expect(externalHead.statusCode).toBe(200);
      expect(json<{ streams: Array<{ id: string }> }>(
        await request(owner, { method: "GET", url: "/api/admin/streams/active" }),
      ).streams.some((stream) => stream.id === body.session.id)).toBe(true);
      const range = await request(owner, {
        method: "GET", url: body.stream.streamURL, headers: { range: "bytes=2-5" },
      });
      expect(range.statusCode).toBe(206);
      expect(range.body).toBe("2345");
      expect((await request(owner, {
        method: "GET", url: body.stream.streamURL, headers: { range: "bytes=0-1,4-5" },
      })).statusCode).toBe(416);
      expect(json<{ totalBytes: number }>(
        await request(owner, { method: "GET", url: "/api/usage/streams" }),
      ).totalBytes).toBe(4);

      expect((await request(owner, {
        method: "POST", url: `/api/admin/streams/${body.session.id}/revoke`, csrf: true,
      })).statusCode).toBe(200);
      expect(destroys).toBe(1);
      expect((await request(owner, { method: "GET", url: body.stream.streamURL })).statusCode).toBe(404);

      delayNextOpen = true;
      const expiring = await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, directTorrentAcknowledged: true, expiresInSeconds: 1 },
      });
      expect(expiring.statusCode).toBe(200);
      const expiringBody = json<{
        stream: { streamURL: string };
        session: { expiresAt: string };
      }>(expiring);
      expect(Date.parse(expiringBody.session.expiresAt) - Date.now()).toBeGreaterThan(500);
      expect((await request(owner, {
        method: "GET", url: expiringBody.stream.streamURL,
      })).statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      expect(destroys).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
    await app.close();
    expect(closes).toBe(1);
    app = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, allowRawStreamUrls: true,
      },
    });
  });

  it("binds acknowledged Direct P2P series playback through an episode-aware Stremio source", async () => {
    await app.close();
    const hash = "a".repeat(40);
    const unboundHash = "b".repeat(40);
    const wrongTaggedHash = "d".repeat(40);
    const missingEpisodeFileHash = "e".repeat(40);
    const openedHashes: string[] = [];
    const adapter: DirectTorrentAdapter = {
      async open(infoHash) {
        openedHashes.push(infoHash);
        return {
          infoHash,
          files: [{
            name: infoHash === missingEpisodeFileHash
              ? "Episode.Bound.Show.S02E08.mp4"
              : "Episode.Bound.Show.S02E07.mp4",
            length: 10,
            createReadStream() {
              return Readable.from("0123456789");
            },
          }],
          async destroy() {},
        };
      },
      async close() {},
    };
    app = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, allowRawStreamUrls: true,
        enableDirectTorrent: true, directTorrentMaxActive: 4,
        directTorrentMaxSessionsPerProfile: 4,
      },
      directTorrentAdapter: adapter,
    });
    const owner = await setupOwner(app);
    await request(owner, {
      method: "PUT", url: "/api/admin/credentials", csrf: true,
      payload: { provider: "tmdb", value: "tmdb-key", label: "TMDB" },
    });
    await request(owner, {
      method: "PUT", url: "/api/settings/profile", csrf: true,
      payload: {
        key: "server_indexer_configs",
        value: JSON.stringify([{
          id: "stremio", type: "stremio_addon", baseURL: "https://stremio.test",
          isActive: true,
        }]),
      },
    });
    await request(owner, {
      method: "PUT", url: "/api/settings/profile", csrf: true,
      payload: { key: "built_in_indexers_enabled", value: "true" },
    });

    const originalFetch = globalThis.fetch;
    const stremioURLs: string[] = [];
    const titleOnlyHash = "c".repeat(40);
    const j200 = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://api.themoviedb.org")) {
        const path = new URL(url).pathname;
        if (path.endsWith("/credits") || path.endsWith("/recommendations")) {
          return j200({ cast: [], results: [] });
        }
        if (/\/tv\/700$/.test(path)) {
          return j200({
            id: 700,
            name: "Episode Bound Show",
            genres: [],
            external_ids: { imdb_id: "tt0000700" },
          });
        }
        return j200({ results: [] });
      }
      if (url.startsWith("https://stremio.test/stream/")) {
        stremioURLs.push(url);
        return j200(url.includes("tt0000700%3A2%3A7")
          ? { streams: [
              { infoHash: hash, title: "Episode Bound Show S02E07 1080p" },
              { infoHash: wrongTaggedHash, title: "Episode Bound Show S02E08 1080p" },
              { infoHash: missingEpisodeFileHash, title: "Episode Bound Show S02E07 2160p" },
            ] }
          : { streams: [] });
      }
      if (new URL(url).hostname === "apibay.org") {
        return j200(new URL(url).searchParams.get("q") === "Episode Bound Show S02E07"
          ? [{
              id: "1",
              name: "Episode Bound Show S02E07 1080p",
              info_hash: titleOnlyHash,
              leechers: "1",
              seeders: "5",
              size: "10",
            }]
          : [{ name: "No results returned", id: "0", info_hash: "", seeders: "0", leechers: "0", size: "0" }]);
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const payload = {
        backend: "direct_torrent",
        directTorrentAcknowledged: true,
        mediaId: "tmdb-700",
        mediaType: "series",
        season: 2,
        episode: 7,
      };
      const displayed = json<{ rows: Array<{ result: { infoHash: string } }> }>(
        await request(owner, {
          method: "GET",
          url: "/api/streams/tt0000700?type=series&season=2&episode=7&title=Episode%20Bound%20Show",
        }),
      );
      expect(displayed.rows.some((row) => row.result.infoHash === titleOnlyHash)).toBe(true);
      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, infoHash: hash, episode: undefined },
      })).statusCode).toBe(400);
      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, infoHash: hash, season: undefined },
      })).statusCode).toBe(400);
      expect(openedHashes).toHaveLength(0);
      const resolved = await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, infoHash: hash },
      });
      expect(resolved.statusCode).toBe(200);
      expect(json<{ stream: { backend: string } }>(resolved).stream.backend).toBe("direct_torrent");
      expect(stremioURLs).toContain("https://stremio.test/stream/series/tt0000700%3A2%3A7.json");

      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, infoHash: titleOnlyHash },
      })).statusCode).toBe(200);

      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, infoHash: wrongTaggedHash },
      })).statusCode).toBe(403);
      expect(openedHashes).not.toContain(wrongTaggedHash);

      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, infoHash: missingEpisodeFileHash },
      })).statusCode).toBe(422);
      expect(openedHashes).toContain(missingEpisodeFileHash);

      expect((await request(owner, {
        method: "POST", url: "/api/streams/resolve", csrf: true,
        payload: { ...payload, infoHash: unboundHash },
      })).statusCode).toBe(403);
    } finally {
      globalThis.fetch = originalFetch;
    }
    await app.close();
    app = await buildApp({
      config: {
        databasePath: ":memory:", dataDir: ".test-data", secretKey: randomBytes(32),
        cookieSecure: false, logger: false, allowRawStreamUrls: true,
      },
    });
  });
});
