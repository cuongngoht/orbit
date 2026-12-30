#!/usr/bin/env node
// Unified version manager for Orbit (Engine Plugin + Orbit Web):
//
//   node integrations/orbit-web/scripts/set-version.mjs set <version>
//     Stamps <version> across ALL 7 Orbit Engine plugin manifests, ALL 17 Orbit Web manifests/Docker/compose/code/docs
//     files, and the top CHANGELOG.md heading.
//
//   node integrations/orbit-web/scripts/set-version.mjs next --ref=<git-ref> [--tag=<tag>]
//     Computes the next release version from git tags and integrations/orbit-web/package.json:
//       - Release branch (0.9.0, release-*, release/*, Release-*): <base>-rc01 -> <base>-rc02 -> ...
//       - main: drops -rcXX -> final <base> (skips cleanly if v<base> already exists).
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { versionKind } from "./release.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const WEB = join(SCRIPTS, "..");
const REPO = join(WEB, "..", "..");

const PLUGIN_MANIFESTS = [
  "package.json",
  "plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  "skills/orbit-api-test/extension.json",
  "skills/orbit-backend-test/extension.json",
];

const WEB_MANIFESTS = [
  "integrations/orbit-web/package.json",
  "integrations/orbit-web/packages/contracts/package.json",
  "integrations/orbit-web/packages/governance-core/package.json",
  "integrations/orbit-web/apps/api/package.json",
  "integrations/orbit-web/apps/web/package.json",
];

const RELEASE_BRANCH_RE = /^refs\/heads\/(?:\d+\.\d+\.\d+|release[-/].+|Release-.+)$/;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function baseVersionOf(version) {
  const m = /^(\d+\.\d+\.\d+)/.exec(String(version ?? "").trim());
  return m ? m[1] : null;
}

export function nextReleaseVersion({ ref, baseVersion, existingTags = [], explicitVersion = null }) {
  const base = baseVersionOf(baseVersion);
  if (!base) return { skip: true, version: null, kind: null, latest: false, reason: `invalid base version ${JSON.stringify(baseVersion)}` };

  if (explicitVersion) {
    const kind = versionKind(explicitVersion);
    if (!kind) return { skip: true, version: null, kind: null, latest: false, reason: `invalid explicit version ${JSON.stringify(explicitVersion)}` };
    return { skip: false, version: explicitVersion, kind, latest: kind === "release", reason: null };
  }

  if (ref && ref.startsWith("refs/tags/")) {
    const tag = ref.slice("refs/tags/".length);
    const stripped = tag.replace(/^(?:orbit-web-)?v/, "");
    const kind = versionKind(stripped);
    if (!kind) return { skip: true, version: null, kind: null, latest: false, reason: `tag ${tag} does not name a valid version` };
    return { skip: false, version: stripped, kind, latest: kind === "release", reason: null };
  }

  if (ref === "refs/heads/main") {
    const released = existingTags.some((t) => t === `v${base}` || t === `orbit-web-v${base}`);
    if (released) return { skip: true, version: base, kind: "release", latest: false, reason: `v${base} is already released; bump package.json for the next release` };
    return { skip: false, version: base, kind: "release", latest: true, reason: null };
  }

  if (RELEASE_BRANCH_RE.test(ref ?? "")) {
    const rcRe = new RegExp(`^(?:orbit-web-)?v${escapeRe(base)}-rc(\\d+)$`);
    let max = 0;
    for (const tag of existingTags) {
      const m = rcRe.exec(tag.trim());
      if (m) max = Math.max(max, Number(m[1]));
    }
    const next = `${base}-rc${String(max + 1).padStart(2, "0")}`;
    return { skip: false, version: next, kind: "prerelease", latest: false, reason: null };
  }

  return { skip: true, version: null, kind: null, latest: false, reason: `ref ${ref ?? "(none)"} is neither main nor a release branch` };
}

function writeIfChanged(absPath, next, rel, changed) {
  const prev = readFileSync(absPath, "utf8");
  if (prev === next) return;
  writeFileSync(absPath, next, "utf8");
  changed.push(rel);
}

function rewriteJsonFile(root, rel, mutate, changed) {
  const abs = join(root, rel);
  const raw = readFileSync(abs, "utf8");
  const trailing = raw.endsWith("\n") ? "\n" : "";
  const data = JSON.parse(raw);
  mutate(data);
  writeIfChanged(abs, `${JSON.stringify(data, null, 2)}${trailing}`, rel, changed);
}

function updateInternalPins(obj, version) {
  for (const field of ["dependencies", "devDependencies"]) {
    if (!obj[field]) continue;
    for (const name of Object.keys(obj[field])) {
      if (name.startsWith("@orbit-web/")) obj[field][name] = version;
    }
  }
}

export function applyVersion(repoRoot, version) {
  const kind = versionKind(version);
  if (!kind) throw new Error(`invalid version ${JSON.stringify(version)}`);
  const base = baseVersionOf(version);
  const changed = [];

  for (const rel of PLUGIN_MANIFESTS) {
    rewriteJsonFile(repoRoot, rel, (pkg) => {
      pkg.version = version;
    }, changed);
  }
  rewriteJsonFile(repoRoot, ".claude-plugin/marketplace.json", (mkt) => {
    for (const plugin of mkt.plugins ?? []) plugin.version = version;
  }, changed);

  for (const rel of WEB_MANIFESTS) {
    rewriteJsonFile(repoRoot, rel, (pkg) => {
      pkg.version = version;
      updateInternalPins(pkg, version);
    }, changed);
  }

  rewriteJsonFile(repoRoot, "integrations/orbit-web/package-lock.json", (lock) => {
    lock.version = version;
    for (const [path, entry] of Object.entries(lock.packages ?? {})) {
      if (path.includes("node_modules")) continue;
      entry.version = version;
      updateInternalPins(entry, version);
    }
  }, changed);

  const editText = (rel, fn) => {
    const abs = join(repoRoot, rel);
    writeIfChanged(abs, fn(readFileSync(abs, "utf8")), rel, changed);
  };

  editText("integrations/orbit-web/packages/contracts/src/index.ts", (t) =>
    t.replace(/export const ORBIT_WEB_VERSION = "[^"]+";/, `export const ORBIT_WEB_VERSION = "${version}";`),
  );

  editText("integrations/orbit-web/apps/api/src/bridge/main.ts", (t) =>
    t.replace(/serverInfo: \{ name: "orbit_tools", version: "[^"]+" \}/, `serverInfo: { name: "orbit_tools", version: "${version}" }`),
  );

  const replaceImageTags = (t) =>
    t
      .replace(/(ghcr\.io\/[^/\s]+\/orbit-web[a-z-]*\*?:)(\d[^\s"'`}$)*]*)/g, `$1${version}`)
      .replace(/(ORBIT_WEB_TAG(?::-|=))(\d[^}\s"'`]*)/g, `$1${version}`);

  editText("integrations/orbit-web/apps/api/src/config/sandbox-config.ts", replaceImageTags);
  editText("integrations/orbit-web/apps/api/tests/sandbox/harness.ts", replaceImageTags);

  editText("integrations/orbit-web/docker/Dockerfile", (t) =>
    t
      .replace(/^(# Orbit Web )\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(:)/m, `$1${version}$2`)
      .replace(/(-t orbit-web:)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g, `$1${version}`)
      .replace(/^(ARG WEB_VERSION=)\S+$/m, `$1${version}`),
  );

  for (const rel of [
    "integrations/orbit-web/docker/compose.yaml",
    "integrations/orbit-web/docker/compose.published.yaml",
    "integrations/orbit-web/docker/compose.governed.yaml",
  ]) {
    editText(rel, (t) =>
      replaceImageTags(t).replace(/^(# Orbit Web )\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?( for )/m, `$1${version}$2`),
    );
  }

  editText("integrations/orbit-web/README.md", (t) =>
    replaceImageTags(t)
      .replace(/^(# Orbit Web )\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/m, `$1${version}`)
      .replace(/^(\| Orbit Web \(NestJS API \+ React\/Fluent UI v9 app\) \| )\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?( \|)/m, `$1${version}$2`)
      .replace(/^(\| Orbit plugin \| the commit the image is built from \()\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?( today\) \|)/m, `$1${version}$2`),
  );

  editText("integrations/orbit-web/scripts/build-image.mjs", (t) =>
    t.replace(/(\[--tag=orbit-web:)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(\])/, `$1${version}$2`),
  );

  editText("integrations/orbit-web/tests/docker/smoke.mjs", (t) =>
    t.replace(/(\[--image=orbit-web:)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(\])/, `$1${version}$2`),
  );

  editText("CHANGELOG.md", (t) => {
    const headingRe = new RegExp(`^## Orbit Web ${escapeRe(base)}(?:-[0-9A-Za-z.-]+)?$`, "m");
    if (headingRe.test(t)) return t.replace(headingRe, `## Orbit Web ${version}`);
    return t;
  });

  return { changed };
}

function opt(name) {
  return process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
}

function main() {
  const cmd = process.argv[2];
  if (cmd === "set") {
    const version = process.argv[3] ?? opt("version");
    if (!version) {
      process.stderr.write("usage: set-version.mjs set <version>\n");
      process.exit(2);
    }
    const { changed } = applyVersion(REPO, version);
    process.stdout.write(`set-version: ${version} (${changed.length} file(s) updated)\n`);
    return;
  }
  if (cmd === "next") {
    const ref = opt("ref") ?? "";
    const explicitVersion = opt("version");
    const pkg = JSON.parse(readFileSync(join(WEB, "package.json"), "utf8"));
    const rawTags = execFileSync("git", ["-C", REPO, "tag", "-l"], { encoding: "utf8" });
    const existingTags = rawTags.split("\n").map((s) => s.trim()).filter(Boolean);
    const out = nextReleaseVersion({ ref, baseVersion: pkg.version, existingTags, explicitVersion: explicitVersion || null });
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return;
  }
  process.stderr.write("usage: set-version.mjs set <version> | next --ref=<git-ref> [--version=<v>]\n");
  process.exit(2);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
