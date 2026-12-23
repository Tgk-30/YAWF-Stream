import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "yawf-ubuntu-install-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** Runs the real installer in a scratch folder with stand-ins for the commands
 * that would change this machine. Returns what it asked them to do. */
function runInstaller(name, nodeMajor) {
  const home = join(root, name);
  const checkout = join(home, "checkout");
  const bin = join(home, "bin");
  for (const dir of ["deploy/ubuntu", "deploy/compose", "deploy/systemd", "web/dist", "server/dist"]) {
    mkdirSync(join(checkout, dir), { recursive: true });
  }
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, "units"), { recursive: true });
  const calls = join(home, "calls.log");
  const source = readFileSync(new URL("../deploy/ubuntu/install.sh", import.meta.url), "utf8");
  const script = source
    .replace("if [[ ${EUID} -ne 0 ]]; then", "if false; then")
    .replace("PREFIX=/opt/", `PREFIX=${home}/opt/`)
    .replace("DATA_DIR=/var/lib/", `DATA_DIR=${home}/var/`)
    .replace("ENV_DIR=/etc/", `ENV_DIR=${home}/etc/`)
    .replace("/etc/systemd/system/", `${home}/units/`);
  assert.equal(/=\/(opt|var|etc)\//.test(script), false, "the test must not touch system folders");
  writeFileSync(join(checkout, "deploy/ubuntu/install.sh"), script);
  writeFileSync(join(checkout, "deploy/compose/.env.example"), "DS_SERVER_SECRET_KEY=\n");
  writeFileSync(join(checkout, "deploy/systemd/debridstreamer.service"), "[Service]\n");
  writeFileSync(join(checkout, "server/dist/index.cjs"), "server");
  writeFileSync(join(checkout, "web/dist/index.html"), "web");
  // An update keeps the settings file that is already there.
  mkdirSync(join(home, "etc/debridstreamer"), { recursive: true });
  writeFileSync(join(home, "etc/debridstreamer/debridstreamer.env"), "DS_SERVER_SECRET_KEY=keep-me\n");
  const stub = (command, body) => {
    writeFileSync(join(bin, command), `#!/bin/sh\necho "${command} $*" >> "${calls}"\n${body}\n`);
    chmodSync(join(bin, command), 0o755);
  };
  stub("node", `echo ${nodeMajor}`);
  stub("install", 'for a; do last=$a; case "$a" in /*) mkdir -p "$a";; esac; done');
  for (const command of ["npm", "ffmpeg", "systemctl", "useradd", "hostname"]) stub(command, "");
  stub("id", "exit 0");
  const result = spawnSync("bash", [join(checkout, "deploy/ubuntu/install.sh")], {
    encoding: "utf8",
    env: { PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root },
  });
  return { ...result, home, calls: existsSync(calls) ? readFileSync(calls, "utf8").split("\n") : [] };
}

test("the Ubuntu installer refuses Node older than the server needs", () => {
  for (const major of [20, 22, 23]) {
    const run = runInstaller(`old-${major}`, major);
    assert.notEqual(run.status, 0, `Node ${major} should be refused`);
    assert.match(run.stderr, /too old - install Node 24\+/);
    assert.equal(run.calls.some((line) => line.startsWith("npm")), false);
  }
});

test("running the Ubuntu installer again restarts a server that is already running", () => {
  const run = runInstaller("update", 24);
  assert.equal(run.status, 0, run.stderr);
  const service = run.calls.filter((line) => line.startsWith("systemctl")).map((line) => line.slice(10));
  assert.deepEqual(service.slice(0, 3), ["daemon-reload", "enable debridstreamer", "restart debridstreamer"]);
  assert.equal(readFileSync(join(run.home, "opt/debridstreamer/server/dist/index.cjs"), "utf8"), "server");
  assert.equal(readFileSync(join(run.home, "etc/debridstreamer/debridstreamer.env"), "utf8"), "DS_SERVER_SECRET_KEY=keep-me\n");
});
