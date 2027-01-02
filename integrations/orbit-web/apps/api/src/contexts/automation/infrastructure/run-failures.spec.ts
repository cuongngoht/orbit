import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import { AzureChecksApi } from "../../../infra/providers/azure-checks.api.js";
import { AzureDevOpsApi } from "../../../infra/providers/azure-devops.api.js";
import { GitHubChecksApi } from "../../../infra/providers/github-checks.api.js";
import { ProviderError, type ProviderAnswer, type ProviderProblem, type ProviderRequest } from "../../../infra/providers/transport.js";
import { logOf } from "../../../testing/fake-github-actions.js";
import { RunFailures } from "./run-failures.js";

// What a provider answers by what it is asked for: a body, or why not. What nobody scripted is not there.
type Said = unknown;
class Provider {
  readonly asked: ProviderRequest[] = [];
  constructor(private readonly says: readonly (readonly [RegExp, Said])[]) {}
  send(_profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    this.asked.push(request);
    const said = this.says.find(([at]) => at.test(request.target))?.[1];
    if (said === undefined) return Promise.reject(refused("not_found"));
    return said instanceof ProviderError ? Promise.reject(said) : Promise.resolve({ status: 200, headers: new Map(), body: said, retryAfterMs: null });
  }
}
const refused = (problem: ProviderProblem): ProviderError => new ProviderError("github", `it is ${problem}`, { problem });
const config = { data: { github: "/github", azure: "/azure" } } as unknown as AppConfig;
const reading = (p: Provider): RunFailures => new RunFailures(config, new GitHubChecksApi(p as never), new AzureChecksApi(new AzureDevOpsApi(p as never)));

const job = (id: number, name: string, conclusion: string, steps: [string, string][] = []): Record<string, unknown> => ({ id, name, status: "completed", conclusion, steps: steps.map(([n, c]) => ({ name: n, conclusion: c })) });
const SPENT = { path: ".github", start_line: 9, annotation_level: "failure", message: "Process completed with exit code 1.", title: "" };
const AT = "2027-01-04T02:10:11Z";
const RUN = { provider: "github", owner: "acme", name: "tools", run: 88 } as const;

describe("what a run came to, asked of where it ran", () => {
  test("a run of a workflow: each job that failed, with its step, what it said and the end of its log", async () => {
    const p = new Provider([
      [/actions\/runs\/88\/jobs/, { total_count: 3, jobs: [job(1, "lint", "success"), job(2, "test (20.x)", "failure", [["Set up job", "success"], ["Run npm test", "failure"], ["Post", "skipped"]]), job(3, "pack", "cancelled")] }],
      [/check-runs\/2\/annotations/, [SPENT, { ...SPENT, path: "src/rounding.ts", start_line: 4, message: "12.49 is not 12.50" }, { ...SPENT, annotation_level: "warning", message: "Node 16 is old" }]],
      [/actions\/jobs\/2\/logs/, logOf(AT, "Run npm test", ["✖ rounds to cents", "ok so far"])],
    ]);
    const [failed, ...others] = await reading(p).of(RUN);
    assert.deepEqual([failed?.job, failed?.step, failed?.says, others], ["test (20.x)", "Run npm test", ["src/rounding.ts:4 12.49 is not 12.50", "✖ rounds to cents"], []]);
    assert.deepEqual(failed?.end.slice(-3), ["✖ rounds to cents", "ok so far", "##[error]Process completed with exit code 1."]);
    assert.deepEqual(p.asked.map((a) => [a.target.replace(/^repos\/acme\/tools\//, ""), a.text === true]), [["actions/runs/88/jobs?filter=latest&per_page=100&page=1", false], ["check-runs/2/annotations?per_page=50", false], ["actions/jobs/2/logs", true]]);
  });

  test("a check is a job where GitHub Actions ran it; of another system's its own summary is what there is", async () => {
    const check = (by: string): Record<string, unknown> => ({ id: 7, name: "quality", status: "completed", conclusion: "failure", html_url: "https://ci.example/7", app: { slug: by }, output: { title: "3 new issues", summary: "Two are critical." } });
    const AT7 = { provider: "github", owner: "acme", name: "tools", check: 7 } as const;
    const theirs = await reading(new Provider([[/check-runs\/7$/, check("sonar")]])).of(AT7);
    assert.deepEqual(theirs, [{ job: "quality", step: null, says: ["3 new issues: Two are critical."], end: [] }]);
    const own = await reading(new Provider([[/check-runs\/7$/, check("github-actions")], [/check-runs\/7\/annotations/, [SPENT]], [/actions\/jobs\/7$/, job(7, "quality", "failure", [["Run eslint", "failure"]])], [/actions\/jobs\/7\/logs/, logOf(AT, "Run eslint", ["  4:1  error  unexpected any"])]])).of(AT7);
    assert.deepEqual([own[0]?.step, own[0]?.says], ["Run eslint", ["4:1 error unexpected any"]]);
  });

  test("what its provider does not have or give any more is an answer; what it could not say now is none", async () => {
    const jobs: [RegExp, Said] = [/actions\/runs\/88\/jobs/, { jobs: [job(2, "test", "failure", [["Run npm test", "failure"]])] }];
    assert.deepEqual(await reading(new Provider([])).of(RUN), [], "the run is gone");
    for (const problem of ["not_found", "forbidden", "invalid_answer"] as const) assert.deepEqual(await reading(new Provider([jobs, [/annotations/, [SPENT]], [/logs/, refused(problem)]])).of(RUN), [{ job: "test", step: "Run npm test", says: [SPENT.message], end: [] }], problem);
    for (const problem of ["rate_limited", "unavailable", "unauthorized"] as const) await assert.rejects(reading(new Provider([jobs, [/annotations/, [SPENT]], [/logs/, refused(problem)]])).of(RUN), { problem });
    await assert.rejects(reading(new Provider([[/jobs/, refused("forbidden")]])).of(RUN), { problem: "forbidden" });
  });

  test("of a run of Azure Pipelines each task that failed, by its job; or the job alone, where no task says so", async () => {
    const BUILD = { provider: "azure", organization: "Fabrikam", project: "Fiber Web", build: 501 } as const;
    const record = (id: string, type: string, name: string, result: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ id, type, name, result, attempt: 1, ...more });
    const timeline = { records: [record("s", "Stage", "Build", "failed"), record("j", "Job", "Linux", "failed", { parentId: "s" }), record("t", "Task", "npm test", "failed", { parentId: "j", log: { id: 9 }, issues: [{ type: "warning", message: "old" }, { type: "error", message: "Bash exited with code '1'." }] }), record("u", "Task", "npm ci", "succeeded", { parentId: "j", log: { id: 8 } })] };
    const p = new Provider([[/builds\/501\/timeline/, timeline], [/builds\/501\/logs\/9/, { count: 2, value: [`${AT} ✖ rounds to cents`, `${AT} ##[error]Bash exited with code '1'.`] }]]);
    assert.deepEqual((await reading(p).of(BUILD)).map(({ job: j, step, says }) => [j, step, says]), [["Linux", "npm test", ["✖ rounds to cents"]]]);
    assert.ok(p.asked.every((a) => a.target.startsWith("https://dev.azure.com/Fabrikam/Fiber%20Web/_apis/build/builds/501/")), p.asked.map((a) => a.target).join());
    const jobAlone = await reading(new Provider([[/timeline/, { records: [record("j", "Job", "Linux", "failed", { issues: [{ type: "error", message: "No agent took it." }] })] }]])).of(BUILD);
    assert.deepEqual(jobAlone, [{ job: "Linux", step: null, says: ["No agent took it."], end: [] }]);
  });
});
