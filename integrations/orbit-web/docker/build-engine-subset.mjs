import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";

const srcRoot = "/src/plugin";
const dstRoot = "/opt/orbit/engine";
const parts = [".claude-plugin/plugin.json", "package.json", "src", "cli", "catalog", "skills", "schemas", "templates"];
const excluded = ["hooks", "hooks.json", "control-server", "evaluator", "integrations", ".mcp.json"];
const skip = new Set(["node_modules", ".git", ...excluded]);

mkdirSync(dstRoot, { recursive: true });
const files = [];

function copyTree(rel) {
  const src = join(srcRoot, rel);
  if (!existsSync(src)) return;
  const st = lstatSync(src);
  if (st.isSymbolicLink()) return;
  const base = basename(rel);
  if (skip.has(base)) return;
  const dst = join(dstRoot, rel);
  if (st.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src).sort()) {
      if (skip.has(name)) continue;
      copyTree(posix.join(rel, name));
    }
    return;
  }
  if (st.isFile()) {
    mkdirSync(dirname(dst), { recursive: true });
    const bytes = readFileSync(src);
    writeFileSync(dst, bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    files.push({ path: rel, sha256, bytes: bytes.length });
  }
}

for (const part of parts) copyTree(part);
files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

const all = createHash("sha256");
for (const f of files) all.update(`${f.path}\0${f.sha256}\n`);

const pkg = JSON.parse(readFileSync(join(dstRoot, ".claude-plugin/plugin.json"), "utf8"));
const commit = readFileSync("/src/commit", "utf8").trim();
const manifest = {
  schemaVersion: 1,
  name: "orbit-engine-subset",
  version: pkg.version ?? null,
  commit,
  excluded,
  fileCount: files.length,
  digest: all.digest("hex"),
  files,
  generatedAt: new Date().toISOString(),
};
writeFileSync(join(dstRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log("orbit-engine-subset", manifest.version, manifest.fileCount, manifest.digest.slice(0, 12));
