#!/usr/bin/env node
// One-time idempotent bootstrap for GitHub Actions OIDC -> Azure VM deployment (no static client secrets, no SSH key).
// Run from an operator shell signed in with `az login` to the subscription that hosts the Orbit Web Azure VM:
//
//   node integrations/orbit-web/scripts/setup-azure-oidc.mjs \
//     --subscription=<subscription-id> \
//     --resource-group=<rg> \
//     --vm-name=<vm> \
//     --repository=cuongngoht/orbit \
//     [--environment=orbit-web-azure] \
//     [--deploy-dir=/opt/orbit-web] \
//     [--runtime-security=false] \
//     [--apply-gh]
//
// What it sets up:
//   1. Entra ID application + service principal `orbit-web-github-deploy-<vm-name>` (reused if it already exists).
//   2. Federated Identity Credential trusting ONLY `repo:<owner>/<repo>:environment:<environment>`.
//   3. Least-privilege RBAC (`Virtual Machine Contributor`) scoped ONLY to that single VM resource.
//   4. With `--apply-gh`: configures the GitHub Environment secrets & variables via `gh`; otherwise prints exact commands.
import { spawnSync } from "node:child_process";

const opt = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const flag = (name) => process.argv.includes(`--${name}`);

function run(cmd, args, { allowFail = false, input } = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", input, maxBuffer: 8 * 1024 * 1024 });
  if (r.error) throw new Error(`could not run ${cmd}: ${r.error.message}`);
  if (r.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.slice(0, 4).join(" ")} failed (${r.status}): ${(r.stderr || r.stdout).trim()}`);
  }
  return r;
}

function azJson(args) {
  const r = run("az", [...args, "--output", "json"]);
  return JSON.parse(r.stdout);
}

const subscription = opt("subscription");
const resourceGroup = opt("resource-group");
const vmName = opt("vm-name");
const repository = opt("repository");
const environment = opt("environment") ?? "orbit-web-azure";
const deployDir = opt("deploy-dir") ?? "/opt/orbit-web";
const runtimeSecurity = opt("runtime-security") ?? "false";

if (!subscription || !resourceGroup || !vmName || !repository) {
  process.stderr.write(
    "usage: setup-azure-oidc.mjs --subscription=<id> --resource-group=<rg> --vm-name=<vm> --repository=<owner/repo> [--environment=orbit-web-azure] [--deploy-dir=/opt/orbit-web] [--runtime-security=false] [--apply-gh]\n",
  );
  process.exit(2);
}

const account = azJson(["account", "show", "--subscription", subscription]);
const tenantId = account.tenantId;
const vm = azJson(["vm", "show", "--subscription", subscription, "--resource-group", resourceGroup, "--name", vmName]);
const vmId = vm.id;
const appName = `orbit-web-github-deploy-${vmName}`;
const subject = `repo:${repository}:environment:${environment}`;
const credName = `github-env-${environment}`.replace(/[^A-Za-z0-9_-]/g, "-");

const existingApps = azJson(["ad", "app", "list", "--display-name", appName]);
const app = existingApps.length > 0 ? existingApps[0] : azJson(["ad", "app", "create", "--display-name", appName]);
const clientId = app.appId;
const appObjectId = app.id;

const existingSp = azJson(["ad", "sp", "list", "--filter", `appId eq '${clientId}'`]);
const sp = existingSp.length > 0 ? existingSp[0] : azJson(["ad", "sp", "create", "--id", clientId]);

const creds = azJson(["ad", "app", "federated-credential", "list", "--id", appObjectId]);
if (!creds.some((c) => c.subject === subject)) {
  const payload = JSON.stringify({
    name: credName,
    issuer: "https://token.actions.githubusercontent.com",
    subject,
    description: `GitHub Actions OIDC deploy for ${repository} environment ${environment}`,
    audiences: ["api://AzureADTokenExchange"],
  });
  run("az", ["ad", "app", "federated-credential", "create", "--id", appObjectId, "--parameters", payload]);
}

const assignments = azJson(["role", "assignment", "list", "--assignee", sp.id, "--scope", vmId, "--role", "Virtual Machine Contributor"]);
if (assignments.length === 0) {
  run("az", [
    "role",
    "assignment",
    "create",
    "--assignee-object-id",
    sp.id,
    "--assignee-principal-type",
    "ServicePrincipal",
    "--role",
    "Virtual Machine Contributor",
    "--scope",
    vmId,
  ]);
}

const secrets = {
  AZURE_CLIENT_ID: clientId,
  AZURE_TENANT_ID: tenantId,
  AZURE_SUBSCRIPTION_ID: subscription,
};
const variables = {
  AZURE_RESOURCE_GROUP: resourceGroup,
  AZURE_VM_NAME: vmName,
  AZURE_VM_DEPLOY_DIR: deployDir,
  AZURE_VM_RUNTIME_SECURITY: runtimeSecurity,
};

process.stdout.write(`Azure OIDC configured for ${repository} -> VM ${vmName} (${resourceGroup})\n`);
process.stdout.write(`  Federated subject : ${subject}\n`);
process.stdout.write(`  RBAC scope        : ${vmId} (Virtual Machine Contributor)\n\n`);

if (flag("apply-gh")) {
  run("gh", ["api", "-X", "PUT", `repos/${repository}/environments/${encodeURIComponent(environment)}`]);
  for (const [k, v] of Object.entries(secrets)) {
    run("gh", ["secret", "set", k, "--repo", repository, "--env", environment, "--body", v]);
  }
  for (const [k, v] of Object.entries(variables)) {
    run("gh", ["variable", "set", k, "--repo", repository, "--env", environment, "--body", v]);
  }
  process.stdout.write(`GitHub environment "${environment}" secrets and variables updated in ${repository}.\n`);
} else {
  process.stdout.write(`Configure GitHub environment "${environment}" in ${repository} (Settings -> Environments -> ${environment}):\n\n`);
  process.stdout.write("  # Secrets:\n");
  for (const [k, v] of Object.entries(secrets)) {
    process.stdout.write(`  gh secret set ${k} --repo ${repository} --env ${environment} --body "${v}"\n`);
  }
  process.stdout.write("\n  # Variables:\n");
  for (const [k, v] of Object.entries(variables)) {
    process.stdout.write(`  gh variable set ${k} --repo ${repository} --env ${environment} --body "${v}"\n`);
  }
}
