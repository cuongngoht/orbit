// AZURE DEVOPS ITSELF (the live tier: live.ts says what it needs).
import { after, before, describe, test } from "node:test";
import { join } from "node:path";
import { isAzureOrganization } from "@orbit-web/contracts";
import { azureGitEnv } from "../../src/infra/process/env.js";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { organizationUrl, type AzureRepository } from "../../src/infra/providers/azure-devops.api.js";
import { asking, reads, writes } from "../../src/testing/provider-contract.js";
import { configured, named } from "./live.js";

const NONE = "0".repeat(40);

describe("Azure DevOps, as it is", { concurrency: false }, () => {
  const live = named("AZURE");
  if ("skip" in live) return void test("Azure DevOps", { skip: live.skip });
  const [organization, project, repository, ...more] = live.repository.split("/");
  if (!isAzureOrganization(organization) || !project || !repository || more.length > 0) throw new Error("ORBIT_WEB_LIVE_AZURE_REPOSITORY is not organization/project/repository");
  const made = configured({ azure: live.profile });
  after(made.gone);
  // (The credential helper is where the image has it, or else where this checkout does.)
  const azureGitHelper = process.env.ORBIT_WEB_AZURE_GIT_HELPER ?? join(import.meta.dirname, "..", "..", "..", "..", "..", "docker", "git-credential-azure-cli.mjs");
  const config = { ...made.config, binaries: { ...made.config.binaries, azureGitHelper } };
  const remote = { url: `https://dev.azure.com/${[organization, project, "_git", repository].map(encodeURIComponent).join("/")}`, env: azureGitEnv(config), helper: ["-c", "credential.helper=", "-c", `credential.helper=${azureGitHelper}`] };
  const a = asking(config, new NodeProcessPort(), () => remote);
  reads("Azure DevOps", () => ({
    adapter: a.azure,
    profile: live.profile,
    refs: [
      { kind: "azure_project", organization, project: null, name: project, scopeKey: null },
      { kind: "azure_repository", organization, project, name: repository, scopeKey: null },
    ],
  }));
  if (!live.writes) return void test("Azure DevOps: a branch and a pull request", { skip: "nobody named a repository that may be written to (ORBIT_WEB_LIVE_AZURE_WRITES)" });
  let there: AzureRepository;
  before(async () => {
    const found = (await a.azureApi.repositories(live.profile, organization)).find((r) => r.name === repository && r.project.name === project);
    if (found === undefined) throw new Error("the repository is not among those this sign-in may see");
    there = found;
  });
  const at = (path: string): string => organizationUrl(organization, `${there.project.id}/_apis/git/repositories/${there.id}/${path}`);
  writes("Azure DevOps", () => ({
    asking: a,
    place: { connector: "azure", owner: organization, project, repository, externalId: `${organization}/${there.id}` },
    remote,
    checksMs: live.checksMs,
    async undo(o) {
      if (o.number !== null) await a.az.send(live.profile, { method: "PATCH", target: at(`pullrequests/${o.number}`), body: { status: "abandoned" } });
      if (o.tip !== null) await a.az.send(live.profile, { method: "POST", target: at("refs"), body: [{ name: `refs/heads/${o.branch}`, oldObjectId: o.tip, newObjectId: NONE }] });
    },
  }));
});
