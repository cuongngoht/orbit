import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ENGINE_COMMAND_CATALOG,
  listEngineCommandViews,
  resolveEngineCommandCall,
  validateEngineAgentRequest,
  validateEngineSkillRequest,
  validatePluginRunRequest,
} from "./engine-catalog.js";

describe("factory pinned Orbit Engine catalog", () => {
  test("exposes all seven required categories with zero external effects", () => {
    const views = listEngineCommandViews();
    assert.equal(views.length, ENGINE_COMMAND_CATALOG.length);
    const categories = new Set(views.map((c) => c.category));
    for (const required of ["discovery", "requirements", "engineering", "qa", "skills", "evidence", "capability"]) {
      assert.ok(categories.has(required as never), `missing category ${required}`);
    }
    for (const c of views) {
      assert.equal(c.externalEffect, false);
    }
    // Verify real subcommands for architecture, intelligence, context, runtime, engineering & autonomous-engineering.
    assert.ok(views.some((c) => c.id === "engine.context.for_task" && c.readOnly === true));
    assert.ok(views.some((c) => c.id === "engine.architecture.ensure" && c.readOnly === true));
    assert.ok(views.some((c) => c.id === "engine.intelligence.ensure" && c.readOnly === true));
    assert.ok(views.some((c) => c.id === "engine.runtime.discover" && c.readOnly === true));
    assert.ok(views.some((c) => c.id === "engine.engineer.start" && c.readOnly === false));
    assert.ok(views.some((c) => c.id === "engine.engineer.step" && c.readOnly === false));
  });

  test("resolves pinned commands with exact version, typed params, and safe cwd under /work", () => {
    const dsl = resolveEngineCommandCall({ command_id: "engine.discovery.dsl", version: "1.0.0", cwd: "/work/repo" });
    assert.equal(dsl.ok, true);
    if (dsl.ok) {
      assert.equal(dsl.spec.script, "cli/query.mjs");
      assert.deepEqual(dsl.argvTail, ["dsl", "--json"]);
      assert.equal(dsl.cwd, "repo");
    }

    const ctx = resolveEngineCommandCall({ command_id: "engine.context.for_task", version: "1.0.0", cwd: "/work/repos/Coffee", params: { task: "Add freight pricing cronjob" } });
    assert.equal(ctx.ok, true);
    if (ctx.ok) {
      assert.equal(ctx.spec.script, "cli/context.mjs");
      assert.deepEqual(ctx.argvTail, ["--for=Add freight pricing cronjob", "--json"]);
      assert.equal(ctx.cwd, "repos/Coffee");
    }

    const step = resolveEngineCommandCall({
      command_id: "engine.engineer.step",
      version: "1.0.0",
      cwd: "/work/repos/Coffee",
      params: { taskId: "tsk-a1b2c3d4e5f6", decision: { action: "gather-context", expectedRevision: 1 } },
    });
    assert.equal(step.ok, true);
    if (step.ok) {
      assert.deepEqual(step.argvTail, ["step", "tsk-a1b2c3d4e5f6", "--json"]);
      assert.equal(step.stdin, JSON.stringify({ action: "gather-context", expectedRevision: 1 }));
    }
  });

  test("denies unknown commands, version mismatches, extra flags, path traversal, and direct engine push", () => {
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

    const pushStep = resolveEngineCommandCall({
      command_id: "engine.engineer.step",
      version: "1.0.0",
      cwd: "/work/repos/Coffee",
      params: { taskId: "tsk-a1b2c3d4e5f6", decision: { action: "push", expectedRevision: 5 } },
    });
    assert.equal(pushStep.ok, false);
    if (!pushStep.ok) assert.equal(pushStep.code, "forbidden_action");
  });

  test("validates orbit_engine_skill requests and blocks path traversal", () => {
    const ok = validateEngineSkillRequest({ skill: "orbit-engineer" });
    assert.deepEqual(ok, { ok: true, skill: "orbit-engineer", file: "SKILL.md" });

    const sub = validateEngineSkillRequest({ skill: "orbit-engineer", file: "protocol.md" });
    assert.deepEqual(sub, { ok: true, skill: "orbit-engineer", file: "protocol.md" });

    assert.equal(validateEngineSkillRequest({ skill: "../etc" }).ok, false);
    assert.equal(validateEngineSkillRequest({ skill: "orbit-engineer", file: "../../AGENTS.md" }).ok, false);
    assert.equal(validateEngineSkillRequest({ skill: "orbit-engineer", file: "script.mjs" }).ok, false);
  });

  test("validates orbit_plugin_run and orbit_engine_agent while blocking traversal and NUL bytes", () => {
    const run = validatePluginRunRequest({ script: "qa-plan.mjs", args: ["--json"], cwd: "/work/repos/Coffee", timeout_seconds: 60 });
    assert.deepEqual(run, { ok: true, script: "qa-plan.mjs", args: ["--json"], cwd: "repos/Coffee", timeoutMs: 60_000 });

    const withPrefix = validatePluginRunRequest({ script: "cli/orbit.mjs" });
    assert.deepEqual(withPrefix, { ok: true, script: "orbit.mjs", args: [], cwd: ".", timeoutMs: 120_000 });

    assert.equal(validatePluginRunRequest({ script: "../evil.mjs" }).ok, false);
    assert.equal(validatePluginRunRequest({ script: "script.sh" }).ok, false);
    assert.equal(validatePluginRunRequest({ script: "orbit.mjs", cwd: "/etc" }).ok, false);
    assert.equal(validatePluginRunRequest({ script: "orbit.mjs", args: ["bad\0arg"] }).ok, false);

    assert.deepEqual(validateEngineAgentRequest({ agent: "orbit-engineering-agent" }), { ok: true, file: "orbit-engineering-agent.md" });
    assert.deepEqual(validateEngineAgentRequest({ agent: "orbit-qa-agent.md" }), { ok: true, file: "orbit-qa-agent.md" });
    assert.equal(validateEngineAgentRequest({ agent: "../secret.md" }).ok, false);
  });
});
