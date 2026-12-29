// GITHUB FOR TESTS, as `gh` 2.89 prints it: people, repositories and who reads them, what goes on in each
// (fake-github-work.ts) and what runs on it (fake-github-actions.ts), asked through `gh api --include` and signed in to through `gh auth login --web`. Who a request is
// from is read in the directory the call names (GH_CONFIG_DIR), from the file gh keeps its sign-in in.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubActions } from "./fake-github-actions.js";
import { GitHubWork } from "./fake-github-work.js";
import { program, type Call, type FakeChild, type FakeProcessPort } from "./fake-process.js";
import { FakeProvider, type Asked, type Told, type WaitingSignIn } from "./fake-provider.js";
import type { GitThere } from "./git-repository.js";

export interface GitHubPerson {
  id: number;
  login: string;
  name: string | null;
  scopes: string[];
}

export interface GitHubRepo {
  id: number;
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  defaultBranch: string;
  // The people who may read it, by id (a public one: everybody), and those who may push.
  readers: Set<number>;
  writers: Set<number>;
}

const REASONS: Record<number, string> = { 200: "OK", 201: "Created", 204: "No Content", 301: "Moved Permanently", 304: "Not Modified", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 410: "Gone", 422: "Unprocessable Entity", 429: "Too Many Requests", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable" };

const NOT_FOUND: Told = { status: 404, body: { message: "Not Found", documentation_url: "https://docs.github.com/rest", status: "404" } };

const option = (args: string[], name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const headerPairs = (args: string[]): [string, string][] =>
  args.flatMap((a, i) => {
    if (a !== "-H") return [];
    const line = args[i + 1] ?? "";
    return [[line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()] as [string, string]];
  });

export type Route = (a: Asked, m: RegExpExecArray, person: GitHubPerson) => Told;

export class FakeGitHub extends FakeProvider {
  readonly people = new Map<number, GitHubPerson>();
  readonly repositories = new Map<number, GitHubRepo>();
  // The issues and the pull requests.
  readonly work: GitHubWork = new GitHubWork(this);
  // The workflows and their runs.
  readonly actions: GitHubActions = new GitHubActions(this);
  // The real repository one of these stands before, in a test that has one: its branches and its commits are that one's.
  git: (r: GitHubRepo) => GitThere | null = () => null;
  // The names repositories had before: GitHub answers under them until another repository takes one.
  private readonly formerly = new Map<string, GitHubRepo>();
  // How many of its answers said no more than that nothing is new since the last one.
  unchanged = 0;
  // Every token GitHub ever gave (a test asserts that none is found anywhere else), and whose each one still is.
  readonly secrets: string[] = [];
  private readonly tokens = new Map<string, number>();
  private readonly waiting = new Map<string, { child: FakeChild; call: Call }>();
  private serial = 1000;

  private readonly routes: [string, RegExp, Route][] = [
    ["GET", /^\/user$/, (_a, _m, me) => ({ status: 200, headers: { "X-Oauth-Scopes": me.scopes.join(", ") }, body: { login: me.login, id: me.id, node_id: `U_${me.id}`, type: "User", site_admin: false, name: me.name, email: null } })],
    ["GET", /^\/user\/repos$/, (a, _m, me) => this.paged(a, [...this.repositories.values()].filter((r) => r.readers.has(me.id)).sort((x, y) => `${x.owner}/${x.name}`.localeCompare(`${y.owner}/${y.name}`)).map((r) => this.repositoryBody(r, me)))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)$/, (_a, m, me) => this.inRepository(m, me, (r) => ({ status: 200, body: this.repositoryBody(r, me) }))],
    ...this.work.routes,
    ...this.actions.routes,
  ];

  person(login: string, o: Partial<GitHubPerson> = {}): GitHubPerson {
    const p: GitHubPerson = { id: this.next(), login, name: null, scopes: ["gist", "read:org", "repo"], ...o };
    this.people.set(p.id, p);
    return p;
  }

  repository(fullName: string, o: Partial<Omit<GitHubRepo, "readers" | "writers">> & { readers?: GitHubPerson[]; writers?: GitHubPerson[] } = {}): GitHubRepo {
    const [owner, name] = fullName.split("/") as [string, string];
    const { readers = [], writers = [], ...rest } = o;
    const r: GitHubRepo = { id: this.next(), owner, name, private: true, archived: false, defaultBranch: "main", ...rest, readers: new Set([...readers, ...writers].map((p) => p.id)), writers: new Set(writers.map((p) => p.id)) };
    this.repositories.set(r.id, r);
    return r;
  }

  rename(r: GitHubRepo, name: string): void {
    this.formerly.set(`${r.owner}/${r.name}`.toLowerCase(), r);
    r.name = name;
  }

  next(): number {
    this.serial += 1;
    return this.serial;
  }

  // Everything `gh` is asked for through a sign-in of its own: scripted on `fake`.
  install(fake: FakeProcessPort): this {
    fake.on((file, args) => program("gh", "api")(file, args) && args.includes("--include"), { run: (call) => this.api(call) });
    fake.on((file, args, env) => program("gh", "auth", "login")(file, args) && (env.GH_CONFIG_DIR ?? "").includes("/provider-profiles/"), { spawn: (child, call) => this.login(child, call) });
    return this;
  }

  // ---- signing in --------------------------------------------------------------------------------------------------

  // The sign-ins waiting at GitHub's page for their one-time code.
  signIns(): WaitingSignIn[] {
    return [...this.waiting].map(([code, w]) => ({ code, dir: String(w.call.env.GH_CONFIG_DIR), args: w.call.args }));
  }

  // A person enters the code at GitHub: gh keeps the sign-in in its directory, and ends.
  approve(code: string, person: GitHubPerson): string {
    const w = this.taken(code);
    const token = this.signedIn(String(w.call.env.GH_CONFIG_DIR), person);
    w.child.stderr(`✓ Authentication complete.\n- gh config set -h github.com git_protocol https\n✓ Configured git protocol\n✓ Logged in as ${person.login}\n`);
    w.child.exit(0);
    return token;
  }

  // Nobody entered it in time.
  expire(code: string): void {
    const w = this.taken(code);
    w.child.stderr("failed to authenticate via web browser: This 'device_code' has expired. (expired_token)\n");
    w.child.exit(1);
  }

  // A sign-in as gh keeps it in a directory of its own.
  signedIn(dir: string, person: GitHubPerson): string {
    const token = `gho_${randomBytes(18).toString("hex")}`;
    this.secrets.push(token);
    this.tokens.set(token, person.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "hosts.yml"), `github.com:\n    git_protocol: https\n    users:\n        ${person.login}:\n            oauth_token: ${token}\n    oauth_token: ${token}\n    user: ${person.login}\n`, { mode: 0o600 });
    return token;
  }

  // GitHub no longer honours any sign-in of this person's.
  revoke(person: GitHubPerson): void {
    for (const [token, id] of this.tokens) if (id === person.id) this.tokens.delete(token);
  }

  private login(child: FakeChild, call: Call): void {
    const code = `${randomBytes(2).toString("hex").toUpperCase()}-${randomBytes(2).toString("hex").toUpperCase()}`;
    this.secrets.push(code);
    this.waiting.set(code, { child, call });
    child.onSignal((signal) => {
      this.waiting.delete(code);
      child.exit(null, signal);
    });
    child.stderr(`! First copy your one-time code: ${code}\nOpen this URL to continue in your web browser: https://github.com/login/device\n`);
  }

  private taken(code: string): { child: FakeChild; call: Call } {
    const w = this.waiting.get(code);
    if (w === undefined) throw new Error(`no sign-in at GitHub waits for ${code}`);
    this.waiting.delete(code);
    return w;
  }

  // ---- gh api ------------------------------------------------------------------------------------------------------

  private async api(call: Call): Promise<{ code: number; stdout: string; stderr: string }> {
    const token = this.tokenIn(call.env.GH_CONFIG_DIR);
    if (token === null) return { code: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n" };
    const person = this.people.get(this.tokens.get(token) ?? 0) ?? null;
    const asked: Asked = {
      who: person?.login ?? null,
      method: option(call.args, "--method") ?? "GET",
      url: new URL(String(call.args.at(-1)), "https://api.github.com"),
      headers: new Map(headerPairs(call.args)),
      body: call.input === undefined ? undefined : (JSON.parse(call.input) as unknown),
    };
    const told = await this.exchange(asked);
    if (told === null) return { code: 1, stdout: "", stderr: "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n" };
    return this.printed(asked, told);
  }

  private tokenIn(dir: string | undefined): string | null {
    const file = join(dir ?? "", "hosts.yml");
    return dir !== undefined && existsSync(file) ? (/^ {4}oauth_token: (\S+)$/m.exec(readFileSync(file, "utf8"))?.[1] ?? null) : null;
  }

  // As `gh api --include` prints an answer; a list the caller has already is 304.
  private printed(a: Asked, told: Told): { code: number; stdout: string; stderr: string } {
    const text = told.body === undefined ? "" : typeof told.body === "string" ? told.body : JSON.stringify(told.body);
    const etag = `W/"${createHash("sha256").update(`${a.who}\n${text}\n${told.headers?.Link ?? ""}`).digest("hex")}"`;
    const same = told.status === 200 && a.headers.get("if-none-match") === etag;
    const status = same ? 304 : told.status;
    const headers = { "Content-Type": "application/json; charset=utf-8", Date: new Date().toUTCString(), ...(told.status === 200 ? { Etag: etag } : {}), "X-Github-Api-Version-Selected": a.headers.get("x-github-api-version") ?? "", "X-Ratelimit-Limit": "5000", "X-Ratelimit-Remaining": "4999", ...told.headers };
    const stdout = `HTTP/2.0 ${status} ${REASONS[status] ?? ""}\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n${same ? "" : text}`;
    const message = typeof told.body === "object" && told.body !== null ? String((told.body as { message?: unknown }).message ?? "") : "";
    if (same) {
      this.unchanged += 1;
      return { code: 1, stdout, stderr: "gh: HTTP 304\n" };
    }
    return status >= 300 ? { code: 1, stdout, stderr: `gh: ${message} (HTTP ${status})\n` } : { code: 0, stdout, stderr: "" };
  }

  protected answer(a: Asked): Told {
    const person = [...this.people.values()].find((p) => p.login === a.who);
    if (person === undefined) return { status: 401, body: { message: "Bad credentials", documentation_url: "https://docs.github.com/rest", status: "401" } };
    for (const [method, path, route] of this.routes) {
      const m = method === a.method ? path.exec(a.url.pathname) : null;
      if (m !== null) return route(a, m, person);
    }
    return NOT_FOUND;
  }

  // The repository a path names, for somebody who can read it; to anybody else it does not exist. (Under a name it had
  // before, GitHub redirects, and gh follows.)
  inRepository(m: RegExpExecArray, person: GitHubPerson, then: (r: GitHubRepo) => Told): Told {
    const [, owner, name] = m.map((s) => decodeURIComponent(s)) as [string, string, string];
    const path = `${owner}/${name}`.toLowerCase();
    const found = [...this.repositories.values()].find((r) => `${r.owner}/${r.name}`.toLowerCase() === path) ?? this.formerly.get(path);
    return found === undefined || (found.private && !found.readers.has(person.id)) ? NOT_FOUND : then(found);
  }

  // One page of a list, with GitHub's own Link header.
  paged(a: Asked, list: unknown[]): Told {
    const size = Number(a.url.searchParams.get("per_page") ?? 30);
    const page = Number(a.url.searchParams.get("page") ?? 1);
    const last = Math.max(1, Math.ceil(list.length / size));
    const at = (n: number): string => {
      const u = new URL(a.url);
      u.searchParams.set("page", String(n));
      return u.toString();
    };
    const links = page < last ? [`<${at(page + 1)}>; rel="next"`, `<${at(last)}>; rel="last"`] : [];
    return { status: 200, headers: links.length === 0 ? {} : { Link: links.join(", ") }, body: list.slice((page - 1) * size, page * size) };
  }

  private repositoryBody(r: GitHubRepo, me: GitHubPerson): Record<string, unknown> {
    const push = r.writers.has(me.id);
    return { id: r.id, node_id: `R_${r.id}`, name: r.name, full_name: `${r.owner}/${r.name}`, private: r.private, owner: { login: r.owner, id: 1, type: "Organization" }, html_url: `https://github.com/${r.owner}/${r.name}`, archived: r.archived, disabled: false, permissions: { admin: false, maintain: false, push, triage: push, pull: true }, default_branch: r.defaultBranch };
  }
}
