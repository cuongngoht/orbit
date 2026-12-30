import assert from "node:assert/strict";
import test from "node:test";
import { buildRunCommandArgs, parseRunCommandResult, validateDeployOptions } from "./deploy-azure-vm.mjs";

const COMMIT = "62af3403ae3decd9f50a1108f3ca3e9bed687cf9";
const DIGEST = `sha256:${"a".repeat(64)}`;
const COMPOSE_SHA = "b".repeat(64);
const RS_SHA = "c".repeat(64);

test("validates Azure deploy options and refuses unsafe paths or unconfirmed DB resets", () => {
  const ok = validateDeployOptions({
    resourceGroup: "rg-orbit-prod",
    vmName: "vm-orbit-01",
    version: "0.9.0-rc01",
    repository: "cuongngoht/orbit",
    commit: COMMIT,
    digest: DIGEST,
    deployDir: "/opt/orbit-web",
    runtimeSecurity: "false",
    resetDb: "false",
    resetConfirm: "",
  });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.normalized.registry, "ghcr.io/cuongngoht");

  const bad = validateDeployOptions({
    resourceGroup: "rg;rm -rf /",
    vmName: "",
    version: "0.9.0+meta",
    repository: "invalid",
    commit: "not-a-sha",
    digest: "md5:123",
    deployDir: "/opt/../etc",
    runtimeSecurity: "maybe",
    resetDb: "true",
    resetConfirm: "",
  });
  assert.ok(bad.problems.length >= 9);
  assert.ok(bad.problems.some((p) => p.includes("--reset-confirm")));
});

test("builds az vm run-command invoke argv with parameters and optional runtime security / reset flags", () => {
  const { normalized } = validateDeployOptions({
    resourceGroup: "rg-orbit",
    vmName: "vm-orbit",
    version: "0.9.0-rc01",
    repository: "cuongngoht/orbit",
    commit: COMMIT,
    digest: DIGEST,
    deployDir: "/opt/orbit-web",
    runtimeSecurity: "true",
    resetDb: "true",
    resetConfirm: "orbit-web",
  });
  const args = buildRunCommandArgs(normalized, { composeSha256: COMPOSE_SHA, runtimeSecuritySha256: RS_SHA });
  assert.equal(args[0], "vm");
  assert.equal(args[1], "run-command");
  assert.equal(args[2], "invoke");
  assert.ok(args.includes(`ORBIT_DEPLOY_VERSION=0.9.0-rc01`));
  assert.ok(args.includes(`ORBIT_DEPLOY_REGISTRY=ghcr.io/cuongngoht`));
  assert.ok(args.includes(`ORBIT_DEPLOY_IMAGE_DIGEST=${DIGEST}`));
  assert.ok(args.includes(`ORBIT_DEPLOY_COMPOSE_SHA256=${COMPOSE_SHA}`));
  assert.ok(args.includes(`ORBIT_DEPLOY_RUNTIME_SECURITY=true`));
  assert.ok(args.includes(`ORBIT_DEPLOY_RS_SHA256=${RS_SHA}`));
  assert.ok(args.includes(`ORBIT_DEPLOY_RESET_DB=true`));
  assert.ok(args.includes(`ORBIT_DEPLOY_RESET_CONFIRM=orbit-web`));
});

test("treats az run-command output as success only when the remote sentinel matches version and commit", () => {
  const good = JSON.stringify({
    value: [{ code: "ProvisioningState/succeeded", message: `Enable succeeded:\n[stdout]\nORBIT_VM_DEPLOY_OK version=0.9.0-rc01 commit=${COMMIT}\n` }],
  });
  assert.equal(parseRunCommandResult(good, "0.9.0-rc01", COMMIT).ok, true);

  const failed = JSON.stringify({
    value: [{ code: "ProvisioningState/succeeded", message: "Enable succeeded:\n[stderr]\ndeploy: Orbit Web did not become healthy\n" }],
  });
  assert.equal(parseRunCommandResult(failed, "0.9.0-rc01", COMMIT).ok, false);
  assert.equal(parseRunCommandResult("not json", "0.9.0-rc01", COMMIT).ok, false);
});
