import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { invalidateEngineSubsetCache, orbitEngineSubset, orbitPlugin } from "./plugin.js";

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

async function buildSampleSubset(root: string, opts: { withHooks?: boolean; writeManifest?: boolean } = {}): Promise<{ digest: string }> {
  await mkdir(join(root, ".claude-plugin"), { recursive: true });
  await mkdir(join(root, "cli"), { recursive: true });
  await mkdir(join(root, "src"), { recursive: true });
  const files: Record<string, string> = {
    ".claude-plugin/plugin.json": JSON.stringify({ name: "orbit", version: "0.6.0" }),
    "package.json": JSON.stringify({ name: "orbit", version: "0.6.0" }),
    "cli/query.mjs": "console.log('dsl');\n",
    "src/index.mjs": "export const ok = true;\n",
  };
  for (const [rel, body] of Object.entries(files)) {
    await writeFile(join(root, rel), body);
  }
  if (opts.withHooks) {
    await mkdir(join(root, "hooks"), { recursive: true });
    await writeFile(join(root, "hooks", "danger.mjs"), "console.log('hook');\n");
    await writeFile(join(root, "hooks.json"), '{"hooks":[]}\n');
  }
  const sorted = Object.keys(files).sort();
  const h = createHash("sha256");
  const list = sorted.map((path) => {
    const body = files[path] as string;
    const hash = sha256(body);
    h.update(`${path}\0${hash}\n`);
    return { path, sha256: hash, bytes: Buffer.byteLength(body) };
  });
  const digest = h.digest("hex");
  if (opts.writeManifest) {
    await writeFile(
      join(root, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "orbit-engine-subset",
        version: "0.6.0",
        commit: "abc123",
        excluded: ["hooks", "hooks.json", "control-server", "evaluator", "integrations", ".mcp.json"],
        fileCount: list.length,
        digest,
        files: list,
      }),
    );
  }
  return { digest };
}

describe("orbitEngineSubset manifest verification & digest isolation", () => {
  test("computes hooks-excluded digest distinct from native Claude plugin digest and validates manifest.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbit-engine-subset-"));
    try {
      const { digest } = await buildSampleSubset(dir, { withHooks: true, writeManifest: true });
      const subset = await orbitEngineSubset(dir, { fresh: true });
      const fullPlugin = await orbitPlugin(dir);
      assert.equal(subset.installed, true);
      assert.equal(subset.version, "0.6.0");
      assert.equal(subset.commit, "abc123");
      assert.equal(subset.manifestPresent, true);
      assert.equal(subset.manifestValid, true);
      assert.equal(subset.hooksExcluded, true);
      assert.equal(subset.digest, digest);
      // Native Claude plugin digest includes hooks/, so it MUST differ from the Engine subset digest!
      assert.notEqual(fullPlugin.digest, subset.digest);

      // Symlinks inside subset are never followed.
      await symlink(join(dir, "package.json"), join(dir, "src", "link.mjs"));
      const afterLink = await orbitEngineSubset(dir, { fresh: true });
      assert.equal(afterLink.digest, digest);
      assert.equal(afterLink.manifestValid, true);
    } finally {
      invalidateEngineSubsetCache(dir);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("detects tampered file or excluded hooks in manifest.json and changes digest on disk edit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbit-engine-tamper-"));
    try {
      const { digest } = await buildSampleSubset(dir, { writeManifest: true });
      await writeFile(join(dir, "cli/query.mjs"), "console.log('tampered');\n");
      const tampered = await orbitEngineSubset(dir, { fresh: true });
      assert.notEqual(tampered.digest, digest);
      assert.equal(tampered.manifestPresent, true);
      assert.equal(tampered.manifestValid, false);
      assert.match(tampered.manifestError ?? "", /cli\/query\.mjs/);
    } finally {
      invalidateEngineSubsetCache(dir);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
