import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ORBIT_WEB_VERSION } from "@orbit-web/contracts";
import { orbitBuildOf, readerOf } from "./probe.js";

const agy = (version: string | null, state: "installed" | "not_installed" | "error" = "installed") => ({ runtime: "agy" as const, state, version });

test("who read a connection: this Orbit Web, the commit its image was built from, and the CLI that answered", () => {
  assert.equal(readerOf({ web: "0.8.1-rc03", commit: "0123456789abcdef0123" }, agy("1.5.21")), "orbit-web 0.8.1-rc03@0123456789ab · agy 1.5.21");
  assert.equal(readerOf({ web: "0.8.1-rc03", commit: null }, agy("1.5.21")), "orbit-web 0.8.1-rc03 · agy 1.5.21", "an image that names no commit: its version alone");
  assert.equal(readerOf({ web: "0.8.1-rc03", commit: null }, agy(null, "not_installed")), "orbit-web 0.8.1-rc03 · agy not_installed", "no CLI: why there is none");
});

test("another Orbit Web, another build of it or another version of the CLI is another reader", () => {
  const base = readerOf({ web: "0.8.1-rc03", commit: "aaaaaaaaaaaa" }, agy("1.5.21"));
  assert.notEqual(readerOf({ web: "0.8.1-rc02", commit: "aaaaaaaaaaaa" }, agy("1.5.21")), base, "Orbit Web's version");
  assert.notEqual(readerOf({ web: "0.8.1-rc03", commit: "bbbbbbbbbbbb" }, agy("1.5.21")), base, "the commit, under one version");
  assert.notEqual(readerOf({ web: "0.8.1-rc03", commit: "aaaaaaaaaaaa" }, agy("1.5.22")), base, "the CLI's version");
  assert.notEqual(readerOf({ web: "0.8.1-rc03", commit: "aaaaaaaaaaaa" }, { runtime: "codex", state: "installed", version: "1.5.21" }), base, "the runtime");
  assert.equal(readerOf({ web: "0.8.1-rc03", commit: "aaaaaaaaaaaa" }, agy("1.5.21")), base, "the same reader is the same");
});

test("this Orbit Web, as its image's build-info.json says -- or its own version when there is none", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbit-web-build-info-"));
  try {
    const file = join(dir, "build-info.json");
    assert.deepEqual(orbitBuildOf(file), { web: ORBIT_WEB_VERSION, commit: null }, "no file");
    writeFileSync(file, JSON.stringify({ web: "0.8.1-rc03", orbitCommit: "0123456789abcdef" }));
    assert.deepEqual(orbitBuildOf(file), { web: "0.8.1-rc03", commit: "0123456789abcdef" });
    writeFileSync(file, JSON.stringify({ orbitCommit: "" }));
    assert.deepEqual(orbitBuildOf(file), { web: ORBIT_WEB_VERSION, commit: null }, "an empty commit names none");
    writeFileSync(file, "{ not json");
    assert.deepEqual(orbitBuildOf(file), { web: ORBIT_WEB_VERSION, commit: null }, "a file Orbit cannot read");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
