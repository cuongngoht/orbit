#!/usr/bin/env node
// Deploys a published Orbit Web image from GHCR to a Linux Azure VM via `az vm run-command invoke` (no SSH port
// required; works identically in GitHub Actions with Azure OIDC and in any operator shell signed in with `az`).
//
//   node integrations/orbit-web/scripts/deploy-azure-vm.mjs \
//     --resource-group=<rg> --vm-name=<vm> --version=0.9.0-rc01 \
//     --repository=cuongngoht/orbit --commit=<40-hex sha> \
//     [--registry=ghcr.io/cuongngoht] [--digest=sha256:...] \
//     [--deploy-dir=/opt/orbit-web] [--runtime-security=false|true] \
//     [--reset-db=false|true --reset-confirm=orbit-web] [--dry-run]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { versionKind } from "./release.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const WEB = join(SCRIPTS, "..");
const DOCKER_DIR = join(WEB, "docker");
const VM_SCRIPT = join(SCRIPTS, "vm-deploy.sh");

const AZ_NAME = /^[A-Za-z0-9._()-]{1,90}$/;
const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA40 = /^[0-9a-f]{40}$/;
const REGISTRY_RE = /^[a-z0-9][a-z0-9._/-]*$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const DEPLOY_DIR_RE = /^\/[A-Za-z0-9._/-]+$/;
const DOCKER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function validateDeployOptions(opts) {
  const problems = [];
  if (!AZ_NAME.test(opts.resourceGroup ?? "")) problems.push("--resource-group must be a valid Azure resource group name");
  if (!AZ_NAME.test(opts.vmName ?? "")) problems.push("--vm-name must be a valid Azure VM name");
  if (versionKind(opts.version) === null) problems.push(`--version must be a release (x.y.z) or prerelease (x.y.z-rc01), not ${JSON.stringify(opts.version)}`);
  if (!REPO_NAME.test(opts.repository ?? "")) problems.push("--repository must be <owner>/<repo>");
  if (!SHA40.test(opts.commit ?? "")) problems.push("--commit must be a 40-character lowercase git SHA");
  const registry = opts.registry ?? (opts.repository ? `ghcr.io/${opts.repository.split("/")[0].toLowerCase()}` : "");
  if (!REGISTRY_RE.test(registry)) problems.push(`--registry must be a container registry prefix, not ${JSON.stringify(registry)}`);
  if (opts.digest && !DIGEST_RE.test(opts.digest)) problems.push("--digest must be sha256:<64 hex chars>");
  const deployDir = opts.deployDir ?? "/opt/orbit-web";
  if (!DEPLOY_DIR_RE.test(deployDir) || deployDir.includes("..")) problems.push(`--deploy-dir must be a clean absolute path, not ${JSON.stringify(deployDir)}`);
  const runtimeSecurity = opts.runtimeSecurity ?? "false";
  if (runtimeSecurity !== "true" && runtimeSecurity !== "false") problems.push("--runtime-security must be true or false");
  const resetDb = opts.resetDb ?? "false";
  if (resetDb !== "true" && resetDb !== "false") problems.push("--reset-db must be true or false");
  if (resetDb === "true" && !DOCKER_NAME.test(opts.resetConfirm ?? "")) {
    problems.push("--reset-db=true requires --reset-confirm=<ORBIT_WEB_NAME> (for example orbit-web)");
  }
  return { problems, normalized: { ...opts, registry, deployDir, runtimeSecurity, resetDb, resetConfirm: opts.resetConfirm ?? "" } };
}

export function buildRunCommandArgs(opts, hashes) {
  const params = [
    `ORBIT_DEPLOY_VERSION=${opts.version}`,
    `ORBIT_DEPLOY_REGISTRY=${opts.registry}`,
    `ORBIT_DEPLOY_REPOSITORY=${opts.repository}`,
    `ORBIT_DEPLOY_COMMIT=${opts.commit}`,
    `ORBIT_DEPLOY_DIR=${opts.deployDir}`,
    `ORBIT_DEPLOY_COMPOSE_SHA256=${hashes.composeSha256}`,
    `ORBIT_DEPLOY_RUNTIME_SECURITY=${opts.runtimeSecurity}`,
    `ORBIT_DEPLOY_RESET_DB=${opts.resetDb}`,
  ];
  if (opts.digest) params.push(`ORBIT_DEPLOY_IMAGE_DIGEST=${opts.digest}`);
  if (opts.runtimeSecurity === "true" && hashes.runtimeSecuritySha256) {
    params.push(`ORBIT_DEPLOY_RS_SHA256=${hashes.runtimeSecuritySha256}`);
  }
  if (hashes.pgInitSha256) {
    params.push(`ORBIT_DEPLOY_PGINIT_SHA256=${hashes.pgInitSha256}`);
  }
  if (opts.resetDb === "true" && opts.resetConfirm) {
    params.push(`ORBIT_DEPLOY_RESET_CONFIRM=${opts.resetConfirm}`);
  }
  return [
    "vm",
    "run-command",
    "invoke",
    "--resource-group",
    opts.resourceGroup,
    "--name",
    opts.vmName,
    "--command-id",
    "RunShellScript",
    "--scripts",
    `@${VM_SCRIPT}`,
    "--parameters",
    ...params,
    "--output",
    "json",
  ];
}

// Azure RunCommand returns JSON with value[].message containing [stdout] and [stderr] blocks and may exit 0 even when
// the remote script fails; success requires the exact sentinel line emitted at the end of vm-deploy.sh.
export function parseRunCommandResult(rawJson, expectedVersion, expectedCommit) {
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, message: rawJson.trim(), reason: "az vm run-command did not return JSON" };
  }
  const message = (parsed.value ?? []).map((entry) => entry.message ?? "").join("\n").trim();
  const sentinel = `ORBIT_VM_DEPLOY_OK version=${expectedVersion} commit=${expectedCommit}`;
  if (!message.includes(sentinel)) {
    return { ok: false, message, reason: `remote deploy script did not finish cleanly (missing "${sentinel}")` };
  }
  return { ok: true, message, reason: null };
}

function opt(name) {
  return process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
}

function main() {
  const { problems, normalized } = validateDeployOptions({
    resourceGroup: opt("resource-group"),
    vmName: opt("vm-name"),
    version: opt("version"),
    repository: opt("repository"),
    commit: opt("commit"),
    registry: opt("registry"),
    digest: opt("digest"),
    deployDir: opt("deploy-dir") ?? "/opt/orbit-web",
    runtimeSecurity: opt("runtime-security") ?? "false",
    resetDb: opt("reset-db") ?? "false",
    resetConfirm: opt("reset-confirm") ?? "",
  });
  if (problems.length > 0) {
    for (const p of problems) process.stderr.write(`deploy-azure-vm: ${p}\n`);
    process.exit(2);
  }
  const hashes = {
    composeSha256: sha256File(join(DOCKER_DIR, "compose.published.yaml")),
    runtimeSecuritySha256: normalized.runtimeSecurity === "true" ? sha256File(join(DOCKER_DIR, "compose.runtime-security.yaml")) : null,
    pgInitSha256: sha256File(join(DOCKER_DIR, "postgres/init/10-orbit.sh")),
  };
  const args = buildRunCommandArgs(normalized, hashes);
  if (process.argv.includes("--dry-run")) {
    process.stdout.write(`az ${args.join(" ")}\n`);
    return;
  }
  process.stdout.write(`deploy-azure-vm: deploying Orbit Web ${normalized.version} to VM ${normalized.vmName} (${normalized.resourceGroup})\n`);
  const r = spawnSync("az", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (r.error) {
    process.stderr.write(`deploy-azure-vm: could not run az: ${r.error.message}\n`);
    process.exit(1);
  }
  if (r.status !== 0) {
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    process.exit(r.status ?? 1);
  }
  const result = parseRunCommandResult(r.stdout ?? "", normalized.version, normalized.commit);
  if (result.message) process.stdout.write(`${result.message}\n`);
  if (!result.ok) {
    process.stderr.write(`deploy-azure-vm: ${result.reason}\n`);
    process.exit(1);
  }
  process.stdout.write(`deploy-azure-vm: Orbit Web ${normalized.version} deployed and verified healthy on ${normalized.vmName}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
