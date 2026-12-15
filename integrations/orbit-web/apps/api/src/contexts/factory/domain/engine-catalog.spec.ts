import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ENGINE_COMMAND_CATALOG, listEngineCommandViews, resolveEngineCommandCall } from "./engine-catalog.js";

describe("factory pinned Orbit Engine catalog", () => {
  test("exposes all seven required categories as read-only commands with zero external effect", () => {
    const views = listEngineCommandViews();
    assert.equal(views.length, ENGINE_COMMAND_CATALOG.length);
    const categories = new Set(views.map((c) => c.category));
    for (const required of ["discovery", "requirements", "engineering", "qa", "skills", "evidence", "capability"]) {
      assert.ok(categories.has(required as never), `missing category ${required}`);
    }
    for (const c of views) {
      assert.equal(c.readOnly, true);
      assert.equal(c.externalEffect, false);
    }
  });

  test("resolves pinned command with exact version and safe cwd under /work", () => {
    const ok = resolveEngineCommandCall({ command_id: "engine.discovery.dsl", version: "1.0.0", cwd: "/work/repo" });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.spec.script, "cli/query.mjs");
      assert.deepEqual([...ok.spec.fixedArgs], ["dsl", "--json"]);
      assert.equal(ok.cwd, "repo");
    }
  });

  test("denies unknown commands, version mismatches, extra flags and path traversal", () => {
    const unknown = resolveEngineCommandCall({ command_id: "engine.arbitrary.shell", version: "1.0.0" });
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.equal(unknown.code, "unknown_command");

    const badVersion = resolveEngineCommandCall({ command_id: "engine.discovery.dsl", version: "9.9.9" });
    assert.equal(badVersion.ok, false);
    if (!badVersion.ok) assert.equal(badVersion.code, "version_mismatch");

    const extraArg = resolveEngineCommandCall({ command_id: "engine.discovery.dsl", version: "1.0.0", flags: ["--force"] });
    assert.equal(extraArg.ok, false);
    if (!extraArg.ok) assert.equal(extraArg.code, "invalid_arguments");

    const traversal = resolveEngineCommandCall({ command_id: "engine.discovery.dsl", version: "1.0.0", cwd: "/work/../etc" });
    assert.equal(traversal.ok, false);
    if (!traversal.ok) assert.equal(traversal.code, "invalid_arguments");

    const outside = resolveEngineCommandCall({ command_id: "engine.discovery.dsl", version: "1.0.0", cwd: "/etc" });
    assert.equal(outside.ok, false);
    if (!outside.ok) assert.equal(outside.code, "invalid_arguments");
  });
});
