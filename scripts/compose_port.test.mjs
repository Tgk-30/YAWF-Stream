import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// PORT in .env is the port people open. If it also moved the server inside the
// container, the published port would lead nowhere.
for (const name of ["docker-compose.yml", "docker-compose.ghcr.yml"]) {
  test(`${name} keeps the inside port still when PORT changes`, () => {
    const file = readFileSync(new URL(`../deploy/compose/${name}`, import.meta.url), "utf8");
    const inside = /^\s+PORT: "?(\d+)"?$/m.exec(file)?.[1];
    assert.equal(inside, "43110");
    assert.match(file, new RegExp(`- "\\$\\{PORT:-43110\\}:${inside}"`));
  });
}
