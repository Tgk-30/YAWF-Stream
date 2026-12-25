import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { findLegacyNames, trackedTextFiles } from "./check_legacy_names.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = (path, text) => findLegacyNames([{ path, text }]);

test("the repository has no disallowed legacy names", () => {
  assert.deepEqual(findLegacyNames(trackedTextFiles(root)), []);
});

test("rejects the old product name in prose, in any spelling", () => {
  for (const text of [
    "Run DebridStreamer on a server.",
    "Welcome to Debrid Streamer",
    "debrid-streamer docs",
    "the debrid_streamer helper",
    "DEBRID STREAMER",
  ]) {
    assert.equal(check("docs/guide.md", text).length, 1, text);
  }
});

test("rejects the old name as a phrase too", () => {
  for (const text of ["Resolve the debrid stream.", "proxy debrid streams", "Debrid streaming", "debrid-stream URLs"]) {
    assert.equal(check("docs/guide.md", text).length, 1, text);
  }
  assert.deepEqual(check("docs/guide.md", "Resolve the provider stream from your debrid service."), []);
});

test("allows lowercase identifiers: paths, services, packages and storage keys", () => {
  const text = [
    "sudo systemctl restart debridstreamer",
    "/etc/debridstreamer/debridstreamer.env",
    "docker compose logs debridstreamer",
    "debridstreamer-server_2.3.8_all.deb",
    'localStorage.getItem("debridstreamer.settings.v1")',
    "com.tgk30.debridstreamer",
  ].join("\n");
  assert.deepEqual(check("docs/guide.md", text), []);
});

test("allows the server package and asset names in any case", () => {
  assert.deepEqual(check("scripts/release.test.mjs", '"DEBRIDSTREAMER-SERVER_SMOKE.JSON"'), []);
  assert.equal(check("docs/guide.md", "DEBRIDSTREAMER is great").length, 1);
});

test("rejects the old bootstrap globals, which were renamed", () => {
  assert.equal(check("web/src/app.ts", "globalThis.__DEBRIDSTREAMER_SERVER_URL__ = origin;").length, 1);
});

test("allows the pre-rename history marker only where it is read", () => {
  const line = 'const PRE_RENAME_NAVIGATION_MARKER = "debridStreamerNavigation";';
  assert.deepEqual(check("web/src/store/AppStore.tsx", line), []);
  assert.equal(check("web/src/screens/Settings.tsx", line).length, 1);
});

test("allows legacy environment names only in the code that reads them", () => {
  assert.equal(check("README.md", "VITE_DEBRIDSTREAMER_SERVER_URL=http://localhost npm run dev").length, 1);
  assert.equal(check("web/src/screens/Settings.tsx", "set DEBRIDSTREAMER_DESKTOP_SHARE_URL").length, 1);
  assert.deepEqual(check("web/src/lib/serverMode.ts", '"VITE_DEBRIDSTREAMER_SERVER_URL"'), []);
  assert.deepEqual(check("web/src-tauri/src/server_host.rs", 'format!("DEBRIDSTREAMER_{name}")'), []);
});

test("allows the capitalized name only at its documented compatibility sites", () => {
  const agent = '  private readonly agent = "DebridStreamer";';
  assert.deepEqual(check("web/src/services/debrid/AllDebridService.ts", agent), []);
  assert.equal(check("web/src/services/debrid/RealDebridService.ts", agent).length, 1);
  assert.equal(
    check("scripts/build_sign_install.sh", "<key>CFBundleIdentifier</key><string>com.tgk30.DebridStreamer</string>").length,
    1,
  );
});

test("reports each offending line once with its location", () => {
  const violations = check("docs/guide.md", "ok\nDebridStreamer and DebridStreamer again\n");
  assert.deepEqual(violations, [
    { path: "docs/guide.md", line: 2, text: "DebridStreamer and DebridStreamer again" },
  ]);
});
