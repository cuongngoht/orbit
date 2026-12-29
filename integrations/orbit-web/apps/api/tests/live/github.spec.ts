// GITHUB ITSELF (the live tier: live.ts says what it needs).
import { after, describe, test } from "node:test";
import { splitFullName } from "@orbit-web/contracts";
import { githubGitEnv } from "../../src/infra/process/env.js";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { asking, reads, writes } from "../../src/testing/provider-contract.js";
import { configured, named } from "./live.js";

describe("GitHub, as it is", { concurrency: false }, () => {
  const live = named("GITHUB");
  if ("skip" in live) return void test("GitHub", { skip: live.skip });
  const at = splitFullName(live.repository);
  if (at === null) throw new Error("ORBIT_WEB_LIVE_GITHUB_REPOSITORY is not owner/name");
  const { config, gone } = configured({ github: live.profile });
  after(gone);
  const remote = { url: `${config.githubUrl}/${at.owner}/${at.name}.git`, env: githubGitEnv(config), helper: [] };
  const a = asking(config, new NodeProcessPort(), () => remote);
  reads("GitHub", () => ({ adapter: a.github, profile: live.profile, refs: [{ kind: "github_repository", organization: at.owner, project: null, name: at.name, scopeKey: null }] }));
  if (!live.writes) return void test("GitHub: a branch and a pull request", { skip: "nobody named a repository that may be written to (ORBIT_WEB_LIVE_GITHUB_WRITES)" });
  const path = `repos/${at.owner}/${at.name}`;
  writes("GitHub", () => ({
    asking: a,
    place: { connector: "github", owner: at.owner, project: null, repository: at.name, externalId: live.repository },
    remote,
    checksMs: live.checksMs,
    async undo(o) {
      if (o.number !== null) await a.gh.send(live.profile, { method: "PATCH", target: `${path}/pulls/${o.number}`, body: { state: "closed" } });
      await a.gh.send(live.profile, { method: "DELETE", target: `${path}/git/refs/heads/${o.branch}` });
    },
  }));
});
