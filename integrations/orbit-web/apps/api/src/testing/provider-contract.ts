// WHAT ORBIT WEB TAKES FOR GRANTED OF GITHUB AND OF AZURE DEVOPS, asked of them with the very classes that ask them in an
// Orbit Web. The same questions are put to the tests' own providers with every change (tests/integration/
// provider-contract.spec.ts) and, by whoever has a repository for it, to the real ones (tests/live): what holds at one and not
// at the other is a fake that is not honest, or a provider that changed.
//
//   reads    a sign-in, one repository, and a project's board: nothing is changed there
//   writes   one branch and one pull request of a repository that was made for this, and says so itself (MARKER)
//
// What a run says is how many there were of something, and never what they are called.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { STREAMS_OF, type TodayStream } from "@orbit-web/contracts";
import type { AppConfig } from "../config/config.js";
import { systemClock } from "../core/clock.js";
import { CandidateGit, type GitRemote, type MadeCandidate } from "../contexts/factory/infrastructure/candidate-git.js";
import { CheckHosts, type LookedAt, type SeenDelivery } from "../contexts/factory/infrastructure/check.hosts.js";
import { PullRequestHosts, type NewPullRequest, type RepositoryPlace } from "../contexts/factory/infrastructure/pull-request.hosts.js";
import type { ProviderIdentity, ProviderScope, ScopeReader, ScopeRef, TodayProviderPort } from "../contexts/today/application/provider.port.js";
import { FACT_LENGTHS, type Observation } from "../contexts/today/domain/observation.js";
import { isScopeOf, objectKeyOf, objectNumberOf, sourceUrl } from "../contexts/today/domain/scopes.js";
import { AzureTodayAdapter } from "../contexts/today/infrastructure/azure.adapter.js";
import { GitHubTodayAdapter } from "../contexts/today/infrastructure/github.adapter.js";
import type { ProcessPort } from "../infra/process/process.port.js";
import { AzTransport } from "../infra/providers/az.transport.js";
import { AzureChecksApi } from "../infra/providers/azure-checks.api.js";
import { AzureDevOpsApi } from "../infra/providers/azure-devops.api.js";
import { GhTransport } from "../infra/providers/gh.transport.js";
import { GitHubChecksApi } from "../infra/providers/github-checks.api.js";
import { GitHubApi } from "../infra/providers/github.api.js";
import { ProviderProfiles } from "../infra/providers/profiles.js";
import { ProviderError } from "../infra/providers/transport.js";
import type { SourcesService } from "../modules/sources/sources.module.js";

// A file on the default branch of a repository that may be written to by this: whoever made the repository for it put it there.
export const MARKER = ".orbit-web-live-test";
// No repository, no issue and no work item has this name or this number.
const NOWHERE = "orbit-web-there-is-no-such-thing";
const NOBODYS = 2_000_000_011;
// So many pages of a list are read, and so many things asked for one by one.
const PAGES = 5;
const SAMPLE = 5;

// The classes an Orbit Web asks its providers with, on a configuration whose own sign-ins are the ones to ask with.
export interface Asking {
  readonly config: AppConfig;
  readonly process: ProcessPort;
  readonly github: GitHubTodayAdapter;
  readonly azure: AzureTodayAdapter;
  readonly azureApi: AzureDevOpsApi;
  readonly hosts: PullRequestHosts;
  readonly checks: CheckHosts;
  readonly git: CandidateGit;
  readonly gh: GhTransport;
  readonly az: AzTransport;
}

// `process`: what runs the CLIs and git: this machine's own, for the real providers, or the tests'. Named each time, so that no
// test asks a real provider for want of a word. `remote`: where git finds the repository a pull request is made in, and with
// whose sign-in.
export function asking(config: AppConfig, process: ProcessPort, remote: () => GitRemote): Asking {
  const [gh, az] = [new GhTransport(config, process, systemClock), new AzTransport(config, process, systemClock)];
  const [githubApi, azureApi] = [new GitHubApi(gh), new AzureDevOpsApi(az)];
  const profiles = new ProviderProfiles(config);
  const git = new CandidateGit(config, process);
  // (The one thing asked of it: where to find the repository.)
  const sources = { pushRemote: () => Promise.resolve({ ...remote() }) } as unknown as SourcesService;
  const checks = new CheckHosts(config, githubApi, new GitHubChecksApi(gh), azureApi, new AzureChecksApi(azureApi), sources, git);
  return { config, process, github: new GitHubTodayAdapter(config, githubApi, profiles), azure: new AzureTodayAdapter(config, azureApi, profiles), azureApi, hosts: new PullRequestHosts(config, githubApi, azureApi), checks, git, gh, az };
}

// ---- reading ------------------------------------------------------------------------------------------------------------------------

export interface Reads {
  readonly adapter: TodayProviderPort;
  // The sign-in, as the adapter is told of one.
  readonly profile: string;
  // What is read: each as a person would name it.
  readonly refs: readonly ScopeRef[];
}

// Every page there is of somebody's things in one list, up to a number of them.
async function everyPage(reader: ScopeReader, stream: TodayStream): Promise<{ found: Observation[]; etag: string | null }> {
  const found: Observation[] = [];
  let [cursor, etag]: [string | null, string | null] = [null, null];
  for (let n = 0; n < PAGES; n += 1) {
    const page = await reader.page(stream, { cursor, etag: null });
    assert.ok(page !== null, "a list nobody named is never the one that was read before");
    found.push(...page.found);
    if (n === 0) etag = page.etag;
    cursor = page.next;
    if (cursor === null) break;
  }
  return { found, etag };
}

function assertSays(o: Observation, scope: ProviderScope, host: string): void {
  assert.equal(o.objectKey, objectKeyOf(o.kind, scope.scopeKey, objectNumberOf(o.objectKey)), "it is named by its number in this very place");
  assert.equal(o.standing, "mine");
  const { facts } = o;
  assert.ok(facts.label.length > 1 && facts.title.length > 0 && facts.providerState.length > 0 && facts.revision.length > 0);
  assert.equal(new URL(facts.url).host, host);
  for (const [k, max] of Object.entries(FACT_LENGTHS)) assert.ok(String(facts[k as keyof typeof facts] ?? "").length <= max, `${k} is kept in ${max} characters`);
  for (const at of [facts.createdAt, facts.dueAt]) assert.ok(at === null || /T\d{2}:\d{2}:\d{2}/.test(at));
}

// `at` is asked for once each test runs: whoever registers them may still have to make it.
export function reads(name: string, at: () => Reads): void {
  let who: ProviderIdentity;
  let scopes: ProviderScope[];

  void test(`${name}: a sign-in is somebody, named by an id that stays theirs`, async () => {
    const { adapter, profile } = at();
    who = await adapter.identify(profile);
    assert.ok(who.key.length > who.login.length / 2 && who.login.length > 0);
    assert.equal((await adapter.identify(profile)).key, who.key);
  });

  void test(`${name}: what is read is found by its name, and again by its id; what is not there is said to be not there`, async () => {
    const { adapter, profile, refs } = at();
    const byName = await adapter.find(profile, refs);
    scopes = byName.map((f, i) => f.found ?? assert.fail(`${refs[i]?.kind} was not found: ${f.found === null ? f.why.code : ""}`));
    for (const [i, s] of scopes.entries()) assert.ok(s.kind === refs[i]?.kind && isScopeOf(s.kind, s.scopeKey));
    const again = await adapter.find(profile, scopes.map((s) => ({ kind: s.kind, organization: s.organization, project: s.project, name: s.name, scopeKey: s.scopeKey })));
    assert.deepEqual(again.map((f) => f.found?.scopeKey), scopes.map((s) => s.scopeKey));
    const [nowhere] = await adapter.find(profile, [{ ...(refs[0] as ScopeRef), name: NOWHERE, scopeKey: null }]);
    assert.ok(nowhere?.found === null && ["not_found", "access_refused"].includes(nowhere.why.code), JSON.stringify(nowhere));
  });

  void test(`${name}: every page of what is this person's there, each thing with what is kept of it; what its own answer says is what the list said`, async (t: TestContext) => {
    const { adapter, profile } = at();
    for (const scope of scopes) {
      const reader = await adapter.open(profile, scope, who);
      const host = new URL(sourceUrl(scope)).host;
      for (const stream of STREAMS_OF[scope.kind]) {
        const { found, etag } = await everyPage(reader, stream);
        t.diagnostic(`${scope.kind}, ${stream}: ${found.length}${etag === null ? "" : ", and the list is recognised"}`);
        for (const o of found) assertSays(o, scope, host);
        assert.equal(new Set(found.map((o) => o.objectKey)).size, found.length, "none is there twice");
        // The same list again is known to be the same, and is not read twice.
        if (etag !== null) assert.equal(await reader.page(stream, { cursor: null, etag }), null);

        const some = found.slice(0, SAMPLE);
        const settled = await reader.settle(stream, some.map((o) => ({ objectKey: o.objectKey, roundStartedAt: null })));
        assert.deepEqual(settled.map((s) => [s.objectKey, s.read?.standing, s.read?.facts.title]), some.map((o) => [o.objectKey, "mine", o.facts.title]));
        for (const [key, since] of await reader.since(stream, some)) assert.ok(some.some((o) => o.objectKey === key) && Date.parse(since.at) <= Date.now() + 60_000);
        // One that nobody ever made: gone, and never "nothing was concluded" -- nor closed.
        const kind = stream === "issues" ? "issue" : stream === "work_items" ? "work_item" : "pull_request";
        const [none] = await reader.settle(stream, [{ objectKey: objectKeyOf(kind, scope.scopeKey, NOBODYS), roundStartedAt: null }]);
        assert.ok(none?.read === null && none.gone === "access_lost", JSON.stringify(none));
      }
    }
  });
}

// ---- a delivery ------------------------------------------------------------------------------------------------------------------------

export interface Writes {
  readonly asking: Asking;
  readonly place: RepositoryPlace;
  readonly remote: GitRemote;
  // Closes the pull request, and takes its branch away (`tip`: where it stands): what an Orbit Web never does, and this does
  // to what it made alone.
  undo(o: { number: number | null; branch: string; tip: string | null }): Promise<void>;
  // How long to wait for a check there to end (0: nobody waits for one).
  readonly checksMs: number;
  // Something there checks the pull request that was opened. (A real provider does it by itself, where it was told to.)
  starts?(number: number): void;
}

const run = async (process: ProcessPort, cwd: string, remote: GitRemote, args: string[]): Promise<string> => {
  const r = await process.run("git", [...remote.helper, ...args], { cwd, env: remote.env, timeoutMs: 120_000 });
  assert.equal(r.code, 0, `git ${args[0]}: ${r.stderr.slice(0, 400)}`);
  return r.stdout;
};

// A change of one file nobody else has, as an engineer hands it in: its patch, and the tree it makes.
async function change(w: Writes, branch: string): Promise<{ baseBranch: string; baseCommit: string; tree: string; patch: string }> {
  const port = w.asking.process;
  const baseBranch = (await w.asking.git.tips(w.remote, [])).defaultBranch ?? assert.fail("the repository names no default branch");
  const dir = mkdtempSync(join(tmpdir(), "orbit-contract-"));
  try {
    await run(port, dir, w.remote, ["clone", "--quiet", "--depth=1", `--branch=${baseBranch}`, "--", w.remote.url, "."]);
    const marked = await port.run("git", ["cat-file", "-e", `HEAD:${MARKER}`], { cwd: dir, env: w.remote.env, timeoutMs: 10_000 });
    assert.equal(marked.code, 0, `nothing is written to a repository that does not say it is there for it: its default branch has no file ${MARKER}`);
    writeFileSync(join(dir, `${branch.replaceAll("/", "-")}.txt`), "Written by a test of Orbit Web, which takes it away again.\n");
    await run(port, dir, w.remote, ["add", "--all", "."]);
    const [patch, tree, baseCommit] = [await run(port, dir, w.remote, ["diff", "--cached", "--binary"]), await run(port, dir, w.remote, ["write-tree"]), await run(port, dir, w.remote, ["rev-parse", "HEAD"])];
    return { baseBranch, baseCommit: baseCommit.trim(), tree: tree.trim(), patch };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function writes(name: string, at: () => Writes): void {
  void test(`${name}: a change becomes one new branch and one pull request, at the very commit that was made; asked for again there is still one`, async (t: TestContext) => {
    const w = at();
    const { git, hosts, checks } = w.asking;
    const branch = `orbit-web-live/${randomUUID().slice(0, 8)}`;
    const c = await change(w, branch);
    const made = await git.make(w.remote, { ...c, message: "A test of Orbit Web", at: new Date().toISOString() });
    assert.ok(made.ok, made.ok ? "" : made.why);
    const there = await hosts.repository(w.place);
    assert.equal(there.closed, null);
    assert.equal(there.defaultBranch, c.baseBranch);
    let number: number | null = null;
    try {
      assert.deepEqual(await git.push(w.remote, made, branch), { what: "pushed" });
      assert.equal((await git.tips(w.remote, [branch])).at.get(branch), made.commit);
      // Sent a second time it is there already; another commit is not put in its place.
      assert.equal((await git.push(w.remote, made, branch)).what === "unknown", false);
      assert.deepEqual(await there.pulls(branch), []);

      const p: NewPullRequest = { title: "A test of Orbit Web", description: "Opened by a test, which closes it again.", headBranch: branch, baseBranch: c.baseBranch, draft: true };
      const opened = await there.open(p);
      number = opened.number;
      assert.deepEqual([opened.state, opened.headBranch, opened.baseBranch, opened.draft], ["open", branch, c.baseBranch, true]);
      const again = await there.open(p).then(() => null, (err: unknown) => err);
      assert.ok(again instanceof ProviderError && again.problem === "refused" && !again.mayHaveHappened, String(again));
      const seen = await there.pulls(branch);
      assert.deepEqual(seen.map((x) => [x.number, x.headBranch, x.url]), [[number, branch, opened.url]]);

      const look = (): Promise<SeenDelivery> => checked(w, { checks, made, branch, c, number: opened.number, repository: there.id });
      const first = await look();
      assert.deepEqual([first.state, first.draft, first.seenHead, first.goesOnto], ["open", true, made.commit, c.baseBranch]);
      w.starts?.(number);
      await waitForChecks(t, w, look, made.commit);
    } finally {
      await made.release();
      await w.undo({ number, branch, tip: made.commit });
    }
    const [closed] = await there.pulls(branch);
    assert.equal(closed?.state, "closed");
    assert.equal((await git.tips(w.remote, [branch])).at.has(branch), false, "nothing of it is left but a pull request that is closed");
  });
}

interface Checked {
  readonly checks: CheckHosts;
  readonly made: MadeCandidate;
  readonly branch: string;
  readonly c: { baseBranch: string; baseCommit: string; tree: string };
  readonly number: number;
  readonly repository: string;
}

// The pull request as the Factory looks at it: every workflow that is on there is one it asks for.
async function checked(w: Writes, o: Checked): Promise<SeenDelivery> {
  const signal = AbortSignal.timeout(120_000);
  // (By which name the company knows the repository is nothing to its provider.)
  const repositoryId = randomUUID();
  const required = (await o.checks.workflows(w.place, { signal })).filter((x) => x.enabled).map(({ provider, workflowId, name, path }) => ({ provider, repositoryId, workflowId, name, path, revision: null }));
  const at: LookedAt = { place: w.place, providerRepository: o.repository, number: o.number, headBranch: o.branch, baseBranch: o.c.baseBranch, delivered: { head: o.made.commit, base: o.c.baseCommit, tree: o.c.tree }, required, kept: [], mergedAs: null };
  return o.checks.look(at, { signal });
}

// What a check that ran there tested: the very commit, or its merge onto the one it was verified on.
async function waitForChecks(t: TestContext, w: Writes, look: () => Promise<SeenDelivery>, commit: string): Promise<void> {
  const until = Date.now() + w.checksMs;
  while (Date.now() < until) {
    const ended = (await look()).runs.filter((r) => r.outcome !== "running");
    if (ended.length > 0) {
      for (const r of ended) assert.ok(r.headCommit === commit && ["head", "merge"].includes(r.tested), `a check tested ${r.tested}: ${r.why ?? ""}`);
      return t.diagnostic(`${ended.length} check(s) ended: ${ended.map((r) => `${r.outcome}, tested the ${r.tested}`).join("; ")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  t.diagnostic("no check ended while this waited: what one tests was not seen");
}
