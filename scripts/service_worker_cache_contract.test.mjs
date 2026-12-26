import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../web/public/sw.js", import.meta.url), "utf8");

function loadWorker({ cachedPaths = [], fetchFailurePaths = [], fetchStatus = 200 } = {}) {
  const handlers = new Map();
  const operations = [];
  const response = (sourceName, status = 200) => ({
    source: sourceName,
    status,
    type: "basic",
    clone() { return this; },
  });
  const cached = new Set(cachedPaths);
  const failures = new Set(fetchFailurePaths);
  const context = {
    URL,
    Promise,
    caches: {
      async keys() {
        operations.push(["cache-keys"]);
        return ["debridstreamer-shell-v2", "debridstreamer-shell-v3", "yawf-stream-shell-v4", "unrelated-old-cache"];
      },
      async delete(key) {
        operations.push(["cache-delete", key]);
        return true;
      },
      async match(request) {
        const path = typeof request === "string" ? request : new URL(request.url).pathname;
        operations.push(["cache-match", path]);
        return cached.has(path) ? response("cache") : undefined;
      },
      async open(name) {
        operations.push(["cache-open", name]);
        return {
          async addAll(paths) {
            operations.push(["cache-add-all", ...paths]);
          },
          async put(request) {
            operations.push(["cache-put", new URL(request.url).pathname]);
          },
        };
      },
    },
    async fetch(request, options) {
      const path = new URL(request.url).pathname;
      operations.push(["fetch", path, options?.cache ?? null]);
      if (failures.has(path)) throw new Error("offline");
      return response("network", fetchStatus);
    },
    self: {
      location: { origin: "https://app.example" },
      clients: { claim() {} },
      skipWaiting() {},
      addEventListener(name, handler) {
        handlers.set(name, handler);
      },
    },
  };
  vm.runInNewContext(source, context, { filename: "sw.js" });
  return { handlers, operations };
}

async function dispatchFetch(worker, path, destination = "") {
  let handled;
  worker.handlers.get("fetch")({
    request: {
      method: "GET",
      mode: "no-cors",
      destination,
      headers: new Headers(),
      url: `https://app.example${path}`,
    },
    respondWith(promise) {
      handled = promise;
    },
  });
  assert.ok(handled, `expected ${path} to be handled`);
  return handled;
}

test("uses cache-first only for hashed build assets", async () => {
  const worker = loadWorker({ cachedPaths: ["/assets/index-AbCdEf12.js"] });
  const result = await dispatchFetch(worker, "/assets/index-AbCdEf12.js");
  assert.equal(result.source, "cache");
  assert.deepEqual(worker.operations, [["cache-match", "/assets/index-AbCdEf12.js"]]);

  const uncached = loadWorker();
  const fetched = await dispatchFetch(uncached, "/assets/index-AbCdEf12.js");
  assert.equal(fetched.source, "network");
  assert.deepEqual(uncached.operations.slice(0, 2), [
    ["cache-match", "/assets/index-AbCdEf12.js"],
    ["fetch", "/assets/index-AbCdEf12.js", null],
  ]);
});

test("uses network-first for stable icons and falls back to their cached bytes", async () => {
  const online = loadWorker({ cachedPaths: ["/icons/icon-192.png"] });
  const fresh = await dispatchFetch(online, "/icons/icon-192.png");
  assert.equal(fresh.source, "network");
  assert.deepEqual(online.operations[0], ["fetch", "/icons/icon-192.png", "no-cache"]);

  const offline = loadWorker({
    cachedPaths: ["/icons/icon-192.png"],
    fetchFailurePaths: ["/icons/icon-192.png"],
  });
  const fallback = await dispatchFetch(offline, "/icons/icon-192.png");
  assert.equal(fallback.source, "cache");
  assert.deepEqual(offline.operations.slice(0, 2), [
    ["fetch", "/icons/icon-192.png", "no-cache"],
    ["cache-match", "/icons/icon-192.png"],
  ]);
});

test("opens the server's app when the server can't be reached, not a new one", async () => {
  const cachedPaths = ["/", "/server-mode.js"];
  // Off, or a proxy in front of it answering "bad gateway".
  for (const away of [{ fetchFailurePaths: cachedPaths }, { fetchStatus: 502 }]) {
    const worker = loadWorker({ cachedPaths, ...away });
    assert.equal((await navigate(worker, "/")).source, "cache");
    assert.equal((await dispatchFetch(worker, "/server-mode.js")).source, "cache");
    assert.equal(worker.operations.some(([kind]) => kind === "cache-put"), false);
  }
  // While it can be reached, only its own answer counts.
  const online = loadWorker({ cachedPaths });
  assert.equal((await dispatchFetch(online, "/server-mode.js")).source, "network");
  // With nothing stored, the server's error is shown as it is.
  const unknown = await dispatchFetch(loadWorker({ fetchStatus: 502 }), "/icons/icon-192.png");
  assert.equal(unknown.status, 502);
});

test("stores the start page and its server file while installing", async () => {
  const worker = loadWorker();
  await new Promise((resolve) => {
    worker.handlers.get("install")({ waitUntil: (done) => resolve(done) });
  });
  const stored = worker.operations.find(([kind]) => kind === "cache-add-all");
  assert.ok(stored.includes("/") && stored.includes("/server-mode.js"));
  // Every icon the installed app can ask for is there without a network too.
  const manifest = JSON.parse(await readFile(new URL("../web/public/manifest.webmanifest", import.meta.url), "utf8"));
  for (const { src } of manifest.icons) assert.ok(stored.includes(src), src);
});

test("never answers a missing picture with the start page", async () => {
  const path = "/icons/icon-new.png";
  const offline = loadWorker({ cachedPaths: ["/"], fetchFailurePaths: [path] });
  assert.equal(await dispatchFetch(offline, path, "image"), undefined);
  const broken = loadWorker({ cachedPaths: ["/"], fetchStatus: 502 });
  assert.equal((await dispatchFetch(broken, path, "image")).status, 502);
});

test("activating v4 deletes the older shell caches, including those named before the rename", async () => {
  const worker = loadWorker();
  let activation;
  worker.handlers.get("activate")({
    waitUntil(promise) {
      activation = promise;
    },
  });
  await activation;
  assert.deepEqual(
    worker.operations.filter(([operation]) => operation === "cache-delete"),
    [
      ["cache-delete", "debridstreamer-shell-v2"],
      ["cache-delete", "debridstreamer-shell-v3"],
      ["cache-delete", "unrelated-old-cache"],
    ],
  );
});

function navigate(worker, pathAndQuery) {
  let handled;
  worker.handlers.get("fetch")({
    request: { method: "GET", mode: "navigate", destination: "document", headers: new Headers(), url: `https://app.example${pathAndQuery}` },
    respondWith(promise) {
      handled = promise;
    },
    waitUntil() {},
  });
  return handled;
}

test("leaves only the native TV app's first document to the network", async () => {
  const native = loadWorker();
  assert.equal(navigate(native, "/tv?native_tv=1"), undefined);
  assert.deepEqual(native.operations, []);

  // A browser opening /tv, or any other query, keeps the offline shell.
  for (const path of ["/tv", "/tv?native_tv=0", "/tv?native_tv=1&x=1", "/?native_tv=1"]) {
    const browser = loadWorker();
    const handled = navigate(browser, path);
    assert.ok(handled, `expected ${path} to be handled`);
    assert.equal((await handled).source, "network");
  }
});

test("leaves videos to the browser, which asks for them in parts", () => {
  const url = "https://app.example/videos/aurora.mp4";
  for (const request of [
    { destination: "video", headers: new Headers() },
    { destination: "", headers: new Headers({ range: "bytes=0-1" }) },
  ]) {
    const worker = loadWorker();
    worker.handlers.get("fetch")({
      request: { method: "GET", mode: "no-cors", url, ...request },
      respondWith() { assert.fail("the worker must not answer for a video"); },
    });
    assert.deepEqual(worker.operations, []);
  }
});

test("sends the stop-converting request for a page that is closing, and nothing else", async () => {
  const sent = [];
  const send = async (data) => {
    const handlers = new Map();
    let pending;
    vm.runInNewContext(source, {
      URL,
      Promise,
      caches: {},
      fetch: async (url, options) => { sent.push([url, options]); throw new Error("offline"); },
      self: {
        location: { origin: "https://app.example" },
        addEventListener(name, handler) { handlers.set(name, handler); },
      },
    }, { filename: "sw.js" });
    handlers.get("message")({ data, waitUntil(promise) { pending = promise; } });
    await pending;
  };
  const stop = { type: "yawf:stop-converting", url: "https://app.example/api/stream/film-1/transcode/release", generation: "transcode-a1", csrf: "token" };

  await send(stop); // a failed request must not surface as a worker error
  assert.equal(sent.length, 1);
  const [url, options] = sent[0];
  assert.equal(url, stop.url);
  assert.equal(options.method, "POST");
  assert.equal(options.credentials, "include");
  assert.equal(options.redirect, "error");
  assert.equal(options.headers["x-csrf-token"], "token");
  assert.equal(options.body, '{"generation":"transcode-a1","closed":true}');

  for (const other of [
    null,
    "yawf:stop-converting",
    { ...stop, type: "something-else" },
    { ...stop, url: "https://elsewhere.example/api/stream/film-1/transcode/release" },
    { ...stop, url: "https://app.example/api/auth/logout" },
    { ...stop, url: "https://app.example/api/stream/film-1/transcode/release?x=1" },
  ]) await send(other);
  assert.equal(sent.length, 1);
});
