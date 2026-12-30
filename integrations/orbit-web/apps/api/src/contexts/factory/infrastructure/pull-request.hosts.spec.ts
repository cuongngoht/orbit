// Opening a pull request, against transports that keep their one lane busy: what waited too long for its turn is never sent.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import { systemClock } from "../../../core/clock.js";
import { AzureDevOpsApi } from "../../../infra/providers/azure-devops.api.js";
import { GitHubApi } from "../../../infra/providers/github.api.js";
import { ProviderError, RequestLanes, type ProviderAnswer, type ProviderName, type ProviderRequest, type ProviderTransport } from "../../../infra/providers/transport.js";
import { PullRequestHosts, type RepositoryPlace } from "./pull-request.hosts.js";

const REPOSITORY = "278d5cd2-584d-4b63-824a-2ba458937249";
const PROJECT = "6ce954b1-ce1f-45d1-b94d-e6bf2464ba2c";

// One lane, and what was sent through it. A write is held there until the test lets it go.
class OneLane implements ProviderTransport {
  readonly sent: string[] = [];
  held: Promise<void> | null = null;
  private readonly lanes: RequestLanes;

  constructor(
    readonly provider: ProviderName,
    private readonly body: unknown,
  ) {
    this.lanes = new RequestLanes(provider, 1, systemClock);
  }

  send(profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    return this.lanes.run(profile, request, async () => {
      this.sent.push(`${request.method ?? "GET"} ${request.target}`);
      if (request.method === "POST") await this.held;
      return { status: 200, headers: new Map(), body: this.body, retryAfterMs: null };
    });
  }
}

const config = { data: { github: "/profiles/github", azure: "/profiles/azure" } } as unknown as AppConfig;
const P = { title: "Totals agree", headBranch: "feat/totals", baseBranch: "main", draft: false, description: "What it does." };

const PLACES: [string, ProviderName, unknown, RepositoryPlace][] = [
  ["GitHub", "github", { id: 7, name: "one", full_name: "octo/one", owner: { login: "octo" }, private: false, archived: false, default_branch: "main", permissions: { push: true } }, { connector: "github", owner: "octo", project: null, repository: "one", externalId: "octo/one" }],
  ["Azure Repos", "azure_devops", { id: REPOSITORY, name: "Web", project: { id: PROJECT, name: "Fiber" }, defaultBranch: "refs/heads/main" }, { connector: "azure", owner: "fabrikam", project: "Fiber", repository: "Web", externalId: `fabrikam/${REPOSITORY}` }],
];

describe("where the Factory's pull requests are opened", () => {
  // (The time a request is given keeps no process alive, as a server's own door does.)
  let alive: NodeJS.Timeout;
  before(() => void (alive = setInterval(() => undefined, 1000)));
  after(() => clearInterval(alive));

  for (const [name, provider, body, place] of PLACES) {
    test(`one that waited too long for its turn at ${name} is not sent, and that is known`, async () => {
      const lane = new OneLane(provider, body);
      const github = new GitHubApi(lane as unknown as ConstructorParameters<typeof GitHubApi>[0]);
      const azure = new AzureDevOpsApi(lane as unknown as ConstructorParameters<typeof AzureDevOpsApi>[0]);
      const hosts = new PullRequestHosts(config, github, azure);
      hosts.openMs = 20;
      const there = await hosts.repository(place);
      let goes = (): void => undefined;
      lane.held = new Promise((r) => (goes = r));
      const before = lane.sent.length;
      const somebody = lane.send("/profiles/other", { method: "POST", target: "somebody's" });
      await assert.rejects(there.open(P), (err) => err instanceof ProviderError && err.problem === "stopped" && !err.mayHaveHappened);
      goes();
      await somebody;
      assert.deepEqual(lane.sent.slice(before), ["POST somebody's"], "nothing of it went out");
    });
  }
});
