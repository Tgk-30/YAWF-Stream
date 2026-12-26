import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { auditActionLabel } from "./auditActionLabel";

describe("auditActionLabel", () => {
  it("has a plain name for every action the server writes", () => {
    const actions = new Set<string>();
    for (const file of readdirSync("../server/src").filter((f) => f.endsWith(".ts"))) {
      const source = readFileSync(`../server/src/${file}`, "utf8");
      for (const call of source.matchAll(/\baudit\([^;]*?"([a-z_]+(?:\.[a-z_]+)+)"/g)) {
        actions.add(call[1]);
      }
    }
    expect(actions.size).toBeGreaterThan(50);
    // The fallback only spells the code out, so equal text means a missing name.
    const spelledOut = (action: string) => action.replace(/[._]+/g, " ");
    expect(
      [...actions].filter((a) => auditActionLabel(a).toLowerCase() === spelledOut(a)),
    ).toEqual([]);
  });

  it("spells out an action it does not know, without dots or underscores", () => {
    expect(auditActionLabel("backup_job.run")).toBe("Backup job run");
    // It limits how much is streamed in a month, not how many streams run.
    expect(auditActionLabel("account.profile.quota.set")).toBe("Monthly data cap set");
  });
});
