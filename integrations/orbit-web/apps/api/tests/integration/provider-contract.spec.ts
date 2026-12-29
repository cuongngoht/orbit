// THE TESTS' OWN GITHUB AND AZURE DEVOPS, asked what the real ones are (testing/provider-contract.ts; tests/live): each stands
// before a real repository, and what every other test builds on is that they answer as the real ones do.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe } from "node:test";
import { loadConfig } from "../../src/config/config.js";
import { ensureDataDirs } from "../../src/config/data-dirs.js";
import { azureGitEnv, githubGitEnv } from "../../src/infra/process/env.js";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { InAzureRepos, OnGitHub, type Place } from "../../src/testing/factory-office.js";
import { FakeAzureDevOps } from "../../src/testing/fake-azure-devops.js";
import { FakeGitHub } from "../../src/testing/fake-github.js";
import { FakeProcessPort } from "../../src/testing/fake-process.js";
import { asking, MARKER, reads, writes, type Writes } from "../../src/testing/provider-contract.js";

const root = mkdtempSync(join(tmpdir(), "orbit-contract-"));
const config = loadConfig({ ...process.env, ORBIT_WEB_DATA_DIR: root, ORBIT_WEB_DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" });
ensureDataDirs(config.data);
const fake = new FakeProcessPort(new NodeProcessPort());
const kit = { fake, github: new FakeGitHub(), azure: new FakeAzureDevOps() };
kit.github.install(fake);
kit.azure.install(fake);

// What a real one does by itself -- whatever is opened there is checked -- and what somebody does there who tidies up.
function happens(at: Place): Pick<Writes, "checksMs" | "starts" | "undo"> {
  const ci = at.check("CI");
  return {
    checksMs: 1000,
    starts: (number) => void at.ran(ci, { number }),
    undo: (o) => {
      if (o.number !== null) at.close(o.number);
      if (at.tip(o.branch) !== null) at.git.drop(o.branch);
      return Promise.resolve();
    },
  };
}

describe("what is taken for granted of a provider, asked of the tests' own", { concurrency: false }, () => {
  after(() => rmSync(root, { recursive: true, force: true }));
  const MARKED = { [MARKER]: "This repository is there for tests.\n" };

  const [hub, dev] = [new OnGitHub(kit), new InAzureRepos(kit)];
  for (const place of [hub, dev]) {
    place.install();
    place.signIn({ config });
  }

  hub.git.commit(hub.base, { ...MARKED, ".github/workflows/ci.yml": "name: CI\n" });
  const octo = kit.github.person("octo", { name: "Octo Cat" });
  const cara = kit.github.person("cara", { name: "Cara Diaz" });
  hub.there.readers.add(octo.id);
  for (let i = 1; i <= 120; i += 1) kit.github.work.issue(hub.there, `Issue ${i}`, { by: cara, assignees: [octo] });
  for (let i = 1; i <= 3; i += 1) kit.github.work.pullRequest(hub.there, `Change ${i}`, { by: cara, reviewers: [octo] });
  kit.github.work.issue(hub.there, "Somebody else's", { by: octo, assignees: [cara] });
  const atGitHub = join(root, "provider-profiles", "octo-at-github");
  kit.github.signedIn(atGitHub, octo);
  const remote = { url: hub.url, env: githubGitEnv(config), helper: [] };
  const a = asking(config, fake, () => remote);
  reads("GitHub", () => ({ adapter: a.github, profile: atGitHub, refs: [{ kind: "github_repository", organization: "acme", project: null, name: "tools", scopeKey: null }] }));
  const atHub = happens(hub);
  writes("GitHub", () => ({ asking: a, place: { connector: "github", owner: "acme", project: null, repository: "tools", externalId: "acme/tools" }, remote, ...atHub }));

  dev.git.commit(dev.base, { ...MARKED, "azure-pipelines.yml": "steps: []\n" });
  const { organization, project } = dev;
  const ann = kit.azure.person("ann@fabrikam.example", "Ann Example", { tenant: organization.tenant });
  organization.members.set(ann.id, randomUUID());
  project.readers?.add(ann.id);
  const by = kit.azure.person("bob@fabrikam.example", "Bob Example", { tenant: organization.tenant });
  organization.members.set(by.id, randomUUID());
  project.readers?.add(by.id);
  for (let i = 1; i <= 220; i += 1) kit.azure.work.item(organization, project, `Item ${i}`, { by, assignedTo: ann });
  for (let i = 1; i <= 3; i += 1) kit.azure.work.pullRequest(organization, project, "Web", `Change ${i}`, { by, reviewers: [ann] });
  kit.azure.work.item(organization, project, "Somebody else's", { by: ann, assignedTo: by });
  const inAzure = join(root, "provider-profiles", "ann-in-azure");
  kit.azure.signedIn(inAzure, ann);
  const there = { url: dev.url, env: azureGitEnv(config), helper: [] };
  const b = asking(config, fake, () => there);
  reads("Azure DevOps", () => ({
    adapter: b.azure,
    profile: inAzure,
    refs: [
      { kind: "azure_project", organization: organization.name, project: null, name: project.name, scopeKey: null },
      { kind: "azure_repository", organization: organization.name, project: project.name, name: "Web", scopeKey: null },
    ],
  }));
  const atDev = happens(dev);
  writes("Azure DevOps", () => ({ asking: b, place: { connector: "azure", owner: organization.name, project: project.name, repository: "Web", externalId: dev.registered.id }, remote: there, ...atDev }));
});
