// REQUESTS THROUGH THE PROVIDERS' OWN CLIS: what `gh api --include` and `az rest --debug` print is read as they print it.
// The texts here are the real programs' (gh 2.89.0, azure-cli 2.91.0), captured against a local server: a status in a
// title, a quote in a header, a refusal whose headers are only in the debug output, a lost connection.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { loadConfig } from "../../config/config.js";
import { systemClock } from "../../core/clock.js";
import { FakeProcessPort, program } from "../../testing/fake-process.js";
import { NodeProcessPort } from "../process/node-process.js";
import type { RunResult } from "../process/process.port.js";
import { AzTransport, azNeedsSignIn, parseAzAccount, parseAzAnswer } from "./az.transport.js";
import { GhTransport, parseGhAnswer } from "./gh.transport.js";
import { ProviderError, RequestLanes, RequestMeter, retryAfter, type ProviderAnswer, type ProviderRequest, type ProviderTransport } from "./transport.js";

const root = mkdtempSync(join(tmpdir(), "orbit-web-providers-"));
after(() => rmSync(root, { recursive: true, force: true }));
const config = loadConfig({ ORBIT_WEB_DATA_DIR: root, ORBIT_WEB_DATABASE_URL: "postgres://nobody@127.0.0.1:1/none", GH_TOKEN: "ghp_never", AZURE_DEVOPS_EXT_PAT: "never" });

const refusal = async (t: ProviderTransport, request: ProviderRequest): Promise<ProviderError> => {
  const err = await t.send("/profile", request).then(() => null, (e: unknown) => e);
  assert.ok(err instanceof ProviderError, String(err));
  return err;
};

// ---- GitHub CLI --------------------------------------------------------------------------------------------------------

const GH_HEADERS = [
  "Access-Control-Allow-Origin: *",
  "Content-Type: application/json; charset=utf-8",
  'Etag: W/"ea040436f5d201a0dd991fd726f791b6188aeeea62fa396f1d76cdc0844935a2"',
  "X-Github-Api-Version-Selected: 2022-11-28",
  "X-Oauth-Scopes: gist, read:org, repo",
  "X-Ratelimit-Limit: 5000",
  "X-Ratelimit-Remaining: 4995",
  "X-Ratelimit-Reset: 1798249308",
].join("\r\n");

const gh = (status: string, body: string, more = ""): string => `HTTP/1.1 ${status}\n${GH_HEADERS}\r\n${more}\r\n${body}`;
const github = (r: Partial<RunResult>): { t: GhTransport; fake: FakeProcessPort } => {
  const fake = new FakeProcessPort().on(program("gh", "api"), { run: r });
  return { t: new GhTransport(config, fake, systemClock), fake };
};

describe("GitHub, through gh api", () => {
  test("an answer is its status, its headers and its JSON; the request names the version, the host and the sign-in's directory", async () => {
    const { t, fake } = github({ stdout: gh("200 OK", '[{"id":1,"title":"HTTP/1.1 500\\r\\n\\r\\nnot a header"}]', 'Link: <https://api.github.com/user/repos?per_page=100&page=2>; rel="next"\r\n') });
    const a = await t.send("/profile", { target: "user/repos?per_page=100", etag: 'W/"abc"' });
    assert.equal(a.status, 200);
    assert.deepEqual(a.body, [{ id: 1, title: "HTTP/1.1 500\r\n\r\nnot a header" }]);
    assert.match(a.headers.get("link") ?? "", /rel="next"/);
    assert.equal(a.headers.get("x-oauth-scopes"), "gist, read:org, repo");
    const call = fake.calls[0]!;
    assert.deepEqual(call.args, ["api", "--include", "--hostname", "github.com", "--method", "GET", "-H", "Accept: application/vnd.github+json", "-H", "X-GitHub-Api-Version: 2022-11-28", "-H", 'If-None-Match: W/"abc"', "user/repos?per_page=100"]);
    assert.equal(call.env.GH_CONFIG_DIR, "/profile");
    assert.equal(call.env.GH_TOKEN, undefined, "a token of the server's own never stands in for the sign-in");
  });

  test("an unchanged answer is 304 with no body, though gh exits 1", async () => {
    const { t } = github({ code: 1, stdout: `HTTP/1.1 304 Not Modified\n${GH_HEADERS}\r\n\r\n`, stderr: "gh: HTTP 304\n" });
    const a = await t.send("/profile", { target: "repos/octo/one/issues", etag: 'W/"abc"' });
    assert.deepEqual([a.status, a.body], [304, null]);
  });

  test("a body goes in on the standard input, never on the command line", async () => {
    const { t, fake } = github({ stdout: gh("201 Created", '{"number":7}') });
    await t.send("/profile", { method: "POST", target: "repos/octo/one/pulls", body: { title: "Sửa lỗi" } });
    assert.equal(fake.calls[0]!.input, '{"title":"Sửa lỗi"}');
    assert.deepEqual(fake.calls[0]!.args.slice(-3), ["--input", "-", "repos/octo/one/pulls"]);
  });

  test("each refusal says what is wrong, and a write that got a refusal did not happen", async () => {
    const not = (status: string, body: string, more = "") => refusal(github({ code: 1, stdout: gh(status, body, more), stderr: "gh: …" }).t, { method: "POST", target: "repos/octo/one/pulls", body: {} });
    assert.deepEqual([(await not("404 Not Found", '{"message":"Not Found","status":"404"}')).problem, (await not("401 Unauthorized", '{"message":"Bad credentials"}')).problem], ["not_found", "unauthorized"]);
    const sso = await not("403 Forbidden", '{"message":"Resource protected by organization SAML enforcement."}', "X-Github-Sso: required; url=https://github.com/orgs/x/sso\r\n");
    assert.deepEqual([sso.problem, sso.hint, sso.mayHaveHappened], ["forbidden", "sso_required", false]);
    const invalid = await not("422 Unprocessable Entity", '{"message":"Validation Failed","errors":[{"resource":"PullRequest","code":"custom","message":"A pull request already exists for octo:fix."},{"field":"base","code":"invalid"}]}');
    assert.deepEqual([invalid.problem, invalid.mayHaveHappened], ["refused", false]);
    assert.match(invalid.message, /Validation Failed: A pull request already exists for octo:fix\.$/, "what GitHub says of each thing is said, not only that something is wrong");
  });

  test("a limit is a wait: Retry-After when it is said, the reset of a spent quota, a minute when only the words say it", async () => {
    const limit = (body: string, more: string) => refusal(github({ code: 1, stdout: gh("403 Forbidden", body, more) }).t, { target: "user" });
    assert.equal((await limit('{"message":"You have exceeded a secondary rate limit."}', "Retry-After: 73\r\n")).retryAfterMs, 73_000);
    assert.equal((await limit('{"message":"You have exceeded a secondary rate limit."}', "")).retryAfterMs, 60_000);
    const spent = await refusal(github({ code: 1, stdout: `HTTP/1.1 403 Forbidden\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: ${Math.floor(Date.now() / 1000) + 900}\r\n\r\n{"message":"API rate limit exceeded"}` }).t, { target: "user" });
    assert.equal(spent.problem, "rate_limited");
    assert.ok(Math.abs((spent.retryAfterMs ?? 0) - 900_000) < 5_000, String(spent.retryAfterMs));
  });

  test("no status is no answer: whether a write happened is not known; nobody signed in is said as that", async () => {
    const lost = await refusal(github({ code: 1, stderr: "error connecting to api.github.com\n" }).t, { method: "POST", target: "repos/octo/one/pulls", body: {} });
    assert.deepEqual([lost.problem, lost.mayHaveHappened], ["unavailable", true]);
    const read = await refusal(github({ code: null, signal: "SIGTERM", timedOut: true }).t, { target: "user" });
    assert.deepEqual([read.problem, read.mayHaveHappened], ["unavailable", false]);
    const out = await refusal(github({ code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login\n" }).t, { target: "user" });
    assert.equal(out.problem, "unauthorized");
    const broken = await refusal(github({ code: 1, stdout: gh("502 Bad Gateway", "<html>Unicorn!</html>") }).t, { method: "POST", target: "repos/octo/one/pulls", body: {} });
    assert.deepEqual([broken.problem, broken.mayHaveHappened], ["unavailable", true]);
  });

  test("an answer cut short is refused, never half read", async () => {
    const e = await refusal(github({ stdout: gh("200 OK", '[{"id":1},{"id'), truncated: true }).t, { target: "user/repos" });
    assert.deepEqual([e.problem, e.mayHaveHappened], ["invalid_answer", false]);
    const made = await refusal(github({ stdout: gh("201 Created", '{"number":1,"ti'), truncated: true }).t, { method: "POST", target: "repos/octo/one/pulls", body: {} });
    assert.deepEqual([made.problem, made.mayHaveHappened], ["invalid_answer", true], "a write whose answer is too long to read may well have been made");
    assert.equal(parseGhAnswer("gh: something else entirely"), null);
  });
});

// ---- the Azure CLI -----------------------------------------------------------------------------------------------------

const LINE = "INFO: cli.azure.cli.core.util: ";
const REQUEST = [
  "DEBUG: cli.knack.cli: Command arguments: ['rest', '--debug', '--method', 'get', '--url', 'https://dev.azure.com/fabrikam/_apis/projects']",
  `${LINE}Request URL: 'https://dev.azure.com/fabrikam/_apis/projects'`,
  `${LINE}Request method: 'POST'`,
  `${LINE}Request headers:`,
  `${LINE}    'Authorization': 'Bearer eyJ0eXAiOiJKV...'`,
  `${LINE}Request body:`,
  `${LINE}{"title": "Response status: 200\\nResponse headers:\\n    'retry-after': '9'"}`,
  "DEBUG: urllib3.connectionpool: Starting new HTTPS connection (1): dev.azure.com:443",
].join("\n");
const az = (status: number, headers: string[], body: string): string => [REQUEST, `${LINE}Response status: ${status}`, `${LINE}Response headers:`, ...headers.map((h) => `${LINE}    ${h}`), `${LINE}Response content:`, `${LINE}${body}`, "DEBUG: cli.knack.cli: Event: CommandInvoker.OnTransformResult []", "INFO: cli.__main__: Command ran in 1.225 seconds (init: 1.071, invoke: 0.154)", ""].join("\n");
const azure = (r: Partial<RunResult>): { t: AzTransport; fake: FakeProcessPort } => {
  const fake = new FakeProcessPort().on(program("az"), { run: r });
  return { t: new AzTransport(config, fake, systemClock), fake };
};
const PROJECTS = "https://dev.azure.com/fabrikam/_apis/projects?api-version=7.1";

describe("Azure DevOps, through az rest", () => {
  test("an answer is its first status line, its headers and what the CLI printed; the token is the CLI's own business", async () => {
    const { t, fake } = azure({ stdout: '{\n  "count": 1,\n  "value": [\n    {\n      "title": "Response status: 500"\n    }\n  ]\n}\n', stderr: az(200, ["'content-type': 'application/json; charset=utf-8'", `'x-ms-continuationtoken': "abc'def"`, "'x-ratelimit-remaining': '17'"], '{"count":1,"value":[{"title":"Response status: 500\\nResponse headers:\\n    \'Retry-After\': \'9\'"}]}') });
    const a = await t.send("/profile", { target: PROJECTS });
    assert.deepEqual([a.status, a.body, a.retryAfterMs], [200, { count: 1, value: [{ title: "Response status: 500" }] }, null]);
    assert.equal(a.headers.get("x-ms-continuationtoken"), "abc'def");
    const call = fake.calls[0]!;
    assert.deepEqual(call.args, ["rest", "--debug", "--method", "get", "--url", PROJECTS, "--resource", "499b84ac-1321-427f-aa17-267ca6975798", "--output", "json"]);
    assert.equal(call.env.AZURE_CONFIG_DIR, "/profile");
    assert.equal(call.env.AZURE_LOGGING_ENABLE_LOG_FILE, "false", "the CLI keeps no log of what was asked");
    assert.equal(call.env.AZURE_DEVOPS_EXT_PAT, undefined);
  });

  test("a body goes in on the standard input; nothing at all came back from a 204", async () => {
    const { t, fake } = azure({ stderr: az(204, [], "") });
    const a = await t.send("/profile", { method: "POST", target: PROJECTS, body: { name: "x" } });
    assert.deepEqual([a.status, a.body], [204, null]);
    assert.equal(fake.calls[0]!.input, '{"name":"x"}');
    assert.deepEqual(fake.calls[0]!.args.slice(8), ["--body", "@-", "--headers", "Content-Type=application/json", "--output", "json"]);
  });

  test("a refusal is read from the debug output, where the CLI leaves it", async () => {
    const gone = await refusal(azure({ code: 1, stderr: `${az(404, ["'content-type': 'application/json'"], '{"message":"VS800075: The project does not exist."}')}ERROR: cli.azure.cli.core.azclierror: Not Found({"message":"VS800075: The project does not exist."})\n` }).t, { target: PROJECTS });
    assert.equal(gone.problem, "not_found");
    assert.match(gone.message, /VS800075/);
    const wait = await refusal(azure({ code: 1, stderr: az(429, ["'retry-after': '37'"], '{"message":"TF400733: The request has been canceled."}') }).t, { target: PROJECTS });
    assert.deepEqual([wait.problem, wait.retryAfterMs], ["rate_limited", 37_000]);
    const busy = await refusal(azure({ code: 1, stderr: az(503, ["'content-type': 'text/plain'"], "busy") }).t, { method: "POST", target: PROJECTS, body: {} });
    assert.deepEqual([busy.problem, busy.mayHaveHappened], ["unavailable", true]);
    const long = await refusal(azure({ stdout: '{"pullRequestId":1,"ti', stderr: az(201, [], '{"pullRequestId":1,"ti'), truncated: true }).t, { method: "POST", target: PROJECTS, body: {} });
    assert.deepEqual([long.problem, long.mayHaveHappened], ["invalid_answer", true]);
  });

  test("a page in the place of an answer asks for a sign-in", async () => {
    const page = "<html><title>Azure DevOps Services | Sign In</title></html>";
    const e = await refusal(azure({ stdout: page, stderr: az(203, ["'content-type': 'text/html; charset=utf-8'"], page) }).t, { target: PROJECTS });
    assert.equal(e.problem, "unauthorized");
  });

  test("a lost connection has no status: a write may have happened. No sign-in: nothing was sent", async () => {
    const lost = await refusal(azure({ code: 1, stderr: `${REQUEST}\nERROR: cli.azure.cli.core.azclierror: ('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))\n` }).t, { method: "POST", target: PROJECTS, body: {} });
    assert.deepEqual([lost.problem, lost.mayHaveHappened], ["unavailable", true]);
    const out = await refusal(azure({ code: 1, stderr: "ERROR: cli.azure.cli.core.azclierror: Please run 'az login' to setup account.\n" }).t, { method: "POST", target: PROJECTS, body: {} });
    assert.deepEqual([out.problem, out.mayHaveHappened], ["unauthorized", false]);
    assert.equal(azNeedsSignIn(`DEBUG: a request that says "az login"\n`), false, "the request's own words decide nothing");
    assert.equal(azNeedsSignIn("ERROR: cli.azure.cli.core.azclierror: AADSTS70043: The refresh token has expired or is invalid due to sign-in frequency checks.\n"), true);
    assert.equal(parseAzAnswer(REQUEST), null);
  });

  test("nothing of the debug output -- a header, a token, the request -- is in what a failure says", async () => {
    for (const r of [{ code: 1, stderr: REQUEST }, { code: 1, stderr: az(500, [], "{}") }]) {
      const e = await refusal(azure(r).t, { target: PROJECTS });
      assert.doesNotMatch(JSON.stringify([e.message, { ...e }]), /Bearer|eyJ|Response status|_apis/);
    }
  });

  test("whose sign-in a profile holds is the CLI's own word", async () => {
    const account = { id: "sub", name: "N/A(tenant level account)", tenantId: "72F988BF-86F1-41AF-91AB-2D7CD011DB47", user: { name: "ann@fabrikam.example", type: "user" } };
    const { t, fake } = azure({ stdout: JSON.stringify(account) });
    assert.deepEqual(await t.account("/profile"), { tenant: "72f988bf-86f1-41af-91ab-2d7cd011db47", user: "ann@fabrikam.example" });
    assert.equal(fake.calls[0]!.env.AZURE_CONFIG_DIR, "/profile");
    const none = await azure({ code: 1, stderr: "ERROR: Please run 'az login' to setup account.\n" }).t.account("/profile").then(() => null, (e: unknown) => e);
    assert.ok(none instanceof ProviderError && none.problem === "unauthorized", String(none));
    assert.equal(parseAzAccount('{"tenantId":"not-a-guid","user":{"name":"x"}}'), null);
  });
});

describe("a request nobody waits for any more", () => {
  test("is stopped: the program ends, and what it would have said is not used", async () => {
    const stop = new AbortController();
    const fake = new FakeProcessPort().on(program("gh", "api"), { run: () => new Promise(() => undefined) });
    const asked = refusal(new GhTransport(config, fake, systemClock), { target: "user", signal: stop.signal });
    stop.abort();
    assert.equal((await asked).problem, "stopped");
  });

  test("a real program gets the signal at once", async () => {
    const stop = new AbortController();
    const began = Date.now();
    const run = new NodeProcessPort().run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: root, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 30_000, signal: stop.signal });
    setTimeout(() => stop.abort(), 200);
    const r = await run;
    assert.equal(r.signal, "SIGTERM");
    assert.equal(r.timedOut, false);
    assert.ok(Date.now() - began < 5_000);
    const never = await new NodeProcessPort().run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: root, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 30_000, signal: AbortSignal.abort() });
    assert.equal(never.signal, "SIGTERM", "one stopped before it began ends as well");
  });
});

describe("how many are under way at once, and when to wait", () => {
  const answer = (retryAfterMs: number | null, body: unknown = null): ProviderAnswer => ({ status: 200, headers: new Map(), body, retryAfterMs });
  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  test("the pause a piece of work is told of -- with a refusal, or with an answer it was given -- is the longest one asked", () => {
    const m = new RequestMeter("azure_devops");
    m.next();
    m.heard(answer(null));
    assert.equal(m.pauseMs, null);
    m.next();
    m.heard(answer(30_000));
    m.heard(new ProviderError("azure_devops", "wait", { problem: "rate_limited", retryAfterMs: 12_000 }));
    assert.deepEqual([m.calls, m.pauseMs], [2, 30_000]);
    assert.deepEqual([m.pause().problem, m.pause().retryAfterMs], ["rate_limited", 30_000]);
  });

  test("a limit that says no time is a minute; any other refusal asks for no pause", () => {
    const m = new RequestMeter("github");
    m.heard(new ProviderError("github", "gone", { problem: "not_found" }));
    m.heard(new ProviderError("github", "down", { problem: "unavailable", retryAfterMs: 5_000 }));
    assert.equal(m.pauseMs, null);
    m.heard(new ProviderError("github", "slow down", { problem: "rate_limited" }));
    assert.equal(m.pauseMs, 60_000);
  });

  test("a sign-in that was asked to wait does, whoever asks with it and whatever for, and only until then; another's goes on", async () => {
    let now = Date.parse("2026-06-01T08:00:00.000Z");
    let says: Partial<RunResult> = { code: 1, stdout: gh("403 Forbidden", '{"message":"You have exceeded a secondary rate limit."}', "Retry-After: 90\r\n") };
    const fake = new FakeProcessPort().on(program("gh", "api"), { run: () => says });
    const t = new GhTransport(config, fake, { now: () => new Date(now) });
    const asks = (profile: string, meter?: RequestMeter): Promise<ProviderAnswer | ProviderError> => t.send(profile, { target: "user", ...(meter === undefined ? {} : { meter }) }).catch((err: ProviderError) => err);
    const left = async (profile: string, meter?: RequestMeter): Promise<unknown> => {
      const back = await asks(profile, meter);
      return back instanceof ProviderError ? [back.problem, back.retryAfterMs, back.mayHaveHappened, back.message] : back.status;
    };
    const waits = (ms: number): unknown[] => ["rate_limited", ms, false, "GitHub asks to wait before the next request: You have exceeded a secondary rate limit."];
    assert.deepEqual(await left("/ann"), waits(90_000));
    says = { stdout: gh("200 OK", "{}") };
    const meter = new RequestMeter("github");
    assert.deepEqual([await left("/ann", meter), meter.calls, meter.pauseMs, fake.calls.length], [waits(90_000), 0, 90_000, 1], "it is not sent, and whoever asked is told what GitHub said");
    assert.deepEqual([await left("/bob"), fake.calls.length], [200, 2]);
    now += 60_000;
    assert.deepEqual([await left("/ann"), fake.calls.length], [waits(30_000), 2], "asking meanwhile makes it no longer");
    now += 30_000;
    assert.deepEqual([await left("/ann"), await left("/ann"), fake.calls.length], [200, 200, 4]);
  });

  test("the longest wait that was asked for counts, and what waited for its place meanwhile goes unsent", async () => {
    const lanes = new RequestLanes("azure_devops", 2, systemClock);
    const sent: string[] = [];
    const ends = new Map<string, (back: ProviderAnswer | ProviderError) => void>();
    const send = (name: string): Promise<ProviderAnswer | ProviderError> =>
      lanes
        .run("/ann", { target: name }, async () => {
          sent.push(name);
          const back = await new Promise<ProviderAnswer | ProviderError>((resolve) => ends.set(name, resolve));
          if (back instanceof ProviderError) throw back;
          return back;
        })
        .catch((err: ProviderError) => err);
    const [a, b, c] = [send("a"), send("b"), send("c")];
    await turn();
    ends.get("a")?.(answer(600_000, "what a asked for"));
    ends.get("b")?.(new ProviderError("azure_devops", "slow down", { problem: "rate_limited", retryAfterMs: 5_000 }));
    const [first, second, third] = await Promise.all([a, b, c]);
    assert.equal(first instanceof ProviderError ? null : first.body, "what a asked for", "an answer that asks for it is an answer");
    assert.equal(second instanceof ProviderError && second.retryAfterMs, 5_000);
    assert.ok(third instanceof ProviderError && third.problem === "rate_limited" && (third.retryAfterMs ?? 0) > 590_000, String(third));
    assert.deepEqual(sent, ["a", "b"]);
  });

  test("a place is given in the order it was asked for; one nobody waits for any more goes unsent and takes nobody's", async () => {
    const lanes = new RequestLanes("github", 2, systemClock);
    const sent: string[] = [];
    const ends = new Map<string, () => void>();
    const send = async (name: string, signal?: AbortSignal): Promise<unknown> => {
      const back = await lanes.run("/ann", { target: name, ...(signal === undefined ? {} : { signal }) }, async () => {
        sent.push(name);
        await new Promise<void>((resolve) => ends.set(name, resolve));
        if (name === "b") throw new Error("b failed");
        return answer(null, name);
      });
      return back.body;
    };
    const stop = new AbortController();
    const [a, b, c, d, e] = [send("a"), send("b"), send("c"), send("d", stop.signal), send("e")];
    await turn();
    assert.deepEqual(sent, ["a", "b"]);
    stop.abort();
    const given = await d.then(() => null, (err: unknown) => err);
    assert.ok(given instanceof ProviderError && given.problem === "stopped" && !given.mayHaveHappened, String(given));
    // A failure gives its place back as an answer does.
    ends.get("b")?.();
    await assert.rejects(b, /b failed/);
    await turn();
    assert.deepEqual(sent, ["a", "b", "c"]);
    ends.get("a")?.();
    assert.equal(await a, "a");
    await turn();
    assert.deepEqual(sent, ["a", "b", "c", "e"]);
    for (const name of ["c", "e"]) ends.get(name)?.();
    assert.deepEqual(await Promise.all([c, e]), ["c", "e"]);
    await assert.rejects(send("f", AbortSignal.abort()), /stopped before it asked GitHub/);
    const g = send("g");
    await turn();
    ends.get("g")?.();
    assert.equal(await g, "g", "every place came back");
  });

  test("an answer that asks for a pause is given, and the next request of the same work is neither sent nor counted", async () => {
    const fake = new FakeProcessPort().on(program("gh", "api"), { run: { stdout: gh("200 OK", "{}", "Retry-After: 700\r\n") } });
    const t = new GhTransport(config, fake, { now: () => new Date("2026-06-01T08:00:00.000Z") });
    const meter = new RequestMeter("github");
    await t.send("/profile", { target: "user", meter });
    const refused = await refusal(t, { target: "user", meter });
    assert.deepEqual([refused.problem, refused.retryAfterMs, meter.calls, fake.calls.length], ["rate_limited", 700_000, 1, 1], "GitHub was not asked again");
  });
});

test("Retry-After is seconds or a date, and anything else says nothing", () => {
  assert.equal(retryAfter("120"), 120_000);
  assert.equal(retryAfter("Sat, 26 Dec 2026 01:01:00 GMT", Date.parse("2026-12-26T01:00:00Z")), 60_000);
  assert.equal(retryAfter("Sat, 26 Dec 2026 00:00:00 GMT", Date.parse("2026-12-26T01:00:00Z")), 0);
  assert.equal(retryAfter("soon"), null);
  assert.equal(retryAfter(undefined), null);
});
