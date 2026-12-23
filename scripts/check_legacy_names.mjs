#!/usr/bin/env node
// Fails when the pre-rename product name (DebridStreamer), or the phrase
// "debrid stream", shows up outside the compatibility identifiers that must
// keep the old name. docs/LEGACY_NAMES.md explains each retained name; add new
// exceptions there and here together.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LEGACY = /debrid(?:[\s_-]?streamer|[\s_-]+stream)/gi;

// Files that document or enforce the rename and so must name the old forms.
const ALLOWED_FILES = new Set([
  "docs/LEGACY_NAMES.md",
  "issues.md",
  "scripts/check_legacy_names.mjs",
  "scripts/check_legacy_names.test.mjs",
]);

// Pre-rename identifiers that are still read so data saved by older builds
// keeps working, allowed only in the code that reads them and its tests.
const PRE_RENAME_TOKENS = new Map([
  // history.state marker; a tab open across an update still holds such entries.
  ["debridStreamerNavigation", new Set(["web/src/store/AppStore.tsx", "web/src/store/AppStore.test.tsx"])],
]);

// Legacy environment variable names are still read as fallbacks, but only the
// code that reads them (and its tests) may mention them. Docs and UI must use
// the YAWF_ names.
const LEGACY_ENV_FILES = new Set([
  "web/src/lib/serverMode.ts",
  "web/src/lib/serverMode.test.ts",
  "web/src/lib/serverMode.androidRecovery.test.ts",
  "web/src-tauri/src/server_host.rs",
]);

// The capitalized form is a product name, so it is allowed only at these
// specific compatibility sites.
const CAPITALIZED_SNIPPETS = new Map([
  // The legacy Swift app's pre-rename data folder, moved on first launch.
  ["Sources/YAWFStream/Services/Database/DatabaseManager.swift", ['preRenameDataDirectoryName = "DebridStreamer"']],
  ["Tests/YAWFStreamTests/Services/Database/DataDirectoryTests.swift", ['appendingPathComponent("DebridStreamer"']],
  // The client name AllDebrid has seen existing users' keys used with.
  ["Sources/YAWFStream/Services/Debrid/AllDebridService.swift", ['agent = "DebridStreamer"']],
  ["web/src/services/debrid/AllDebridService.ts", ['agent = "DebridStreamer"']],
  ["web/src/services/debrid/AllDebridService.test.ts", ['.toBe("DebridStreamer")']],
  // The legacy Swift app's install path before the rename, removed on reinstall.
  ["scripts/build_sign_install.sh", ["INSTALLED_BEFORE_RENAME=/Applications/DebridStreamer.app"]],
]);

function tokenAround(line, start, end) {
  let from = start;
  let to = end;
  while (from > 0 && /\w/.test(line[from - 1])) from -= 1;
  while (to < line.length && /\w/.test(line[to])) to += 1;
  return line.slice(from, to);
}

function isAllowed(path, line, match, token, after) {
  if (match === "debridstreamer") return true; // identifiers: paths, packages, services, storage keys
  // The server package and its release assets, which release tooling matches in any case.
  if (match.toLowerCase() === "debridstreamer" && /^-server/i.test(after)) return true;
  if (PRE_RENAME_TOKENS.has(token)) return PRE_RENAME_TOKENS.get(token).has(path);
  if (/^(VITE_)?DEBRIDSTREAMER_/.test(token)) return LEGACY_ENV_FILES.has(path);
  if (match === "DebridStreamer") {
    return (CAPITALIZED_SNIPPETS.get(path) ?? []).some((snippet) => line.includes(snippet));
  }
  return false;
}

/** Returns `{ path, line, text }` for every disallowed legacy name. */
export function findLegacyNames(files) {
  const violations = [];
  for (const { path, text } of files) {
    if (ALLOWED_FILES.has(path)) continue;
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      for (const found of line.matchAll(LEGACY)) {
        const token = tokenAround(line, found.index, found.index + found[0].length);
        const after = line.slice(found.index + found[0].length);
        if (!isAllowed(path, line, found[0], token, after)) {
          violations.push({ path, line: index + 1, text: line.trim().slice(0, 160) });
          break;
        }
      }
    });
  }
  return violations;
}

export function trackedTextFiles(root) {
  const paths = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const files = [];
  for (const path of paths) {
    let buffer;
    try {
      buffer = readFileSync(join(root, path));
    } catch {
      continue; // deleted in the working tree, or a directory entry
    }
    if (buffer.includes(0)) continue; // binary
    files.push({ path, text: buffer.toString("utf8") });
  }
  return files;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const violations = findLegacyNames(trackedTextFiles(root));
  if (violations.length > 0) {
    for (const v of violations) console.error(`${v.path}:${v.line}: ${v.text}`);
    console.error(
      `\n${violations.length} line(s) use the old DebridStreamer name. Use "YAWF Stream" ` +
        "(or yawf-stream / YAWF_ in identifiers), or add a documented exception to " +
        "docs/LEGACY_NAMES.md and scripts/check_legacy_names.mjs.",
    );
    process.exitCode = 1;
  } else {
    console.log("Legacy name check passed.");
  }
}
