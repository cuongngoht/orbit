#!/usr/bin/env node
// Builds the unified Orbit Web image from the repository root (the plugin is `git archive` of ORBIT_REF, default HEAD).
//
//   node scripts/build-image.mjs [--tag=orbit-web:0.9.0-rc01] [--ref=<commit|tag>] [--ca-file=<pem>] [--platform=linux/amd64]
//
// One unified image serves Orbit Web, the allocator, session sandboxes, and AI employee planes & storage helper.
// --ca-file hands a TLS-inspecting proxy's CA to the download steps as a BuildKit secret; it is never kept in a layer.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(WEB, "..", "..");
const version = JSON.parse(readFileSync(join(WEB, "package.json"), "utf8")).version;
const opt = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

const target = opt("target");
if (target !== null) {
  process.stderr.write(`build-image: --target=${JSON.stringify(target)} is no longer used; Orbit Web now builds ONE unified image for every role\n`);
  process.exit(2);
}

const tag = opt("tag") ?? `orbit-web:${version}`;
const args = ["build", "-f", "integrations/orbit-web/docker/Dockerfile", "-t", tag, "--build-arg", `WEB_VERSION=${version}`];
if (opt("ref")) args.push("--build-arg", `ORBIT_REF=${opt("ref")}`);
if (opt("ca-file")) args.push("--secret", `id=ca,src=${opt("ca-file")}`);
if (opt("platform")) args.push("--platform", opt("platform"));
args.push(".");

process.stdout.write(`docker ${args.join(" ")}\n`);
const r = spawnSync("docker", args, { cwd: REPO, stdio: "inherit", env: { ...process.env, DOCKER_BUILDKIT: "1" } });
process.exit(r.status ?? 1);
