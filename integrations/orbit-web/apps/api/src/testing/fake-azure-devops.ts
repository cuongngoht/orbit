// AZURE DEVOPS FOR TESTS, as the Azure CLI 2.91 prints it: people, organizations, projects and repositories, what goes on in
// each (fake-azure-work.ts) and what runs on it (fake-azure-pipelines.ts), asked through `az rest --debug` and signed in to through `az login --use-device-code`.
// Who a request is from is read in the directory the call names (AZURE_CONFIG_DIR), from the files the CLI keeps its
// sign-in in. The answers are only in the debug output when Azure DevOps refuses, as they are with the real CLI.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AzurePipelines } from "./fake-azure-pipelines.js";
import { AzureWork } from "./fake-azure-work.js";
import { program, type Call, type FakeChild, type FakeProcessPort } from "./fake-process.js";
import { FakeProvider, type Asked, type Told, type WaitingSignIn } from "./fake-provider.js";
import type { GitThere } from "./git-repository.js";

export interface AzurePerson {
  // Their profile's id: the same in every organization.
  id: string;
  upn: string;
  name: string;
  tenant: string;
}

export interface AzureRepo {
  id: string;
  name: string;
  defaultBranch: string;
  disabled: boolean;
}

export interface AzureTeamProject {
  id: string;
  name: string;
  // The people who can see it, by profile id (null: every member of the organization).
  readers: Set<string> | null;
  repositories: AzureRepo[];
}

export interface AzureOrganization {
  id: string;
  name: string;
  tenant: string;
  // The id each person has inside the organization, by profile id.
  members: Map<string, string>;
  projects: AzureTeamProject[];
}

const INFO = "INFO: cli.azure.cli.core.util: ";
const NOT_SIGNED_IN = "Please run 'az login' to setup account.";

const option = (args: string[], name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

// A string as Python prints one.
const python = (s: string): string => (s.includes("'") ? `"${s}"` : `'${s}'`);

const refusal = (status: number, message: string, typeName: string): Told => ({ status, headers: { "content-type": "application/json; charset=utf-8" }, body: { $id: "1", innerException: null, message, typeName, typeKey: typeName.split(",")[0]?.split(".").at(-1), errorCode: 0, eventId: 3000 } });

// What a browser without a sign-in is shown: Azure DevOps answers a request of somebody it cannot place so too.
const SIGN_IN_PAGE: Told = { status: 203, headers: { "content-type": "text/html; charset=utf-8" }, body: "<html><head><title>Azure DevOps Services | Sign In</title></head></html>" };

export interface AzureContext {
  me: AzurePerson;
  organization: AzureOrganization;
  // The person's id inside the organization.
  member: string;
}

export type AzureRoute = (a: Asked, m: RegExpExecArray, c: AzureContext) => Told;

export class FakeAzureDevOps extends FakeProvider {
  readonly people = new Map<string, AzurePerson>();
  readonly organizations = new Map<string, AzureOrganization>();
  // The work items and the pull requests.
  readonly work: AzureWork = new AzureWork(this);
  // The pipelines and their runs.
  readonly pipelines: AzurePipelines = new AzurePipelines(this);
  // The real repository one of these stands before, in a test that has one: its branches and its commits are that one's.
  git: (r: AzureRepo) => GitThere | null = () => null;
  readonly secrets: string[] = [];
  private readonly tokens = new Map<string, { person: string; tenant: string }>();
  private readonly waiting = new Map<string, { child: FakeChild; call: Call }>();

  // Inside https://dev.azure.com/<organization>/, for a member.
  private readonly routes: [string, RegExp, AzureRoute][] = [
    ["GET", /^_apis\/projects$/, (a, _m, c) => this.listed(a, this.seen(c).map((p) => this.projectBody(c.organization, p)))],
    ["GET", /^_apis\/projects\/([^/]+)$/, (_a, m, c) => {
      const p = this.seen(c).find((x) => x.id === m[1] || x.name === m[1]);
      return p === undefined ? refusal(404, `TF200016: The following project does not exist: ${m[1]}. Verify that the name of the project is correct and that the project exists on the specified Azure DevOps Server.`, "Microsoft.TeamFoundation.Core.WebApi.ProjectDoesNotExistWithNameException, Microsoft.TeamFoundation.Core.WebApi") : { status: 200, body: this.projectBody(c.organization, p) };
    }],
    ["GET", /^_apis\/git\/repositories$/, (_a, _m, c) => this.values(this.seen(c).flatMap((p) => p.repositories.map((r) => this.repositoryBody(c.organization, p, r))))],
    ["GET", /^_apis\/git\/repositories\/([^/]+)$/, (_a, m, c) => {
      const [found] = this.seen(c).flatMap((p) => p.repositories.filter((r) => r.id === m[1]).map((r) => this.repositoryBody(c.organization, p, r)));
      return found === undefined ? refusal(404, `TF401019: The Git repository with name or identifier ${m[1]} does not exist or you do not have permissions for the operation you are attempting.`, "Microsoft.TeamFoundation.Git.Server.GitRepositoryNotFoundException, Microsoft.TeamFoundation.Git.Server") : { status: 200, body: found };
    }],
    ...this.work.routes,
    ...this.pipelines.routes,
  ];

  person(upn: string, name: string, o: Partial<AzurePerson> = {}): AzurePerson {
    const p: AzurePerson = { id: randomUUID(), upn, name, tenant: randomUUID(), ...o };
    this.people.set(p.id, p);
    return p;
  }

  organization(name: string, o: { tenant: string; members?: AzurePerson[] }): AzureOrganization {
    const org: AzureOrganization = { id: randomUUID(), name, tenant: o.tenant, members: new Map((o.members ?? []).map((p) => [p.id, randomUUID()])), projects: [] };
    this.organizations.set(name.toLowerCase(), org);
    return org;
  }

  project(org: AzureOrganization, name: string, o: { readers?: AzurePerson[]; repositories?: string[] } = {}): AzureTeamProject {
    const p: AzureTeamProject = { id: randomUUID(), name, readers: o.readers === undefined ? null : new Set(o.readers.map((x) => x.id)), repositories: (o.repositories ?? []).map((r) => ({ id: randomUUID(), name: r, defaultBranch: "main", disabled: false })) };
    org.projects.push(p);
    return p;
  }

  install(fake: FakeProcessPort): this {
    const own = (env: Record<string, string>): boolean => (env.AZURE_CONFIG_DIR ?? "").includes("/provider-profiles/");
    fake.on((file, args) => program("az", "rest")(file, args) && args.includes("--debug"), { run: (call) => this.rest(call) });
    fake.on((file, args, env) => program("az", "account", "show")(file, args) && own(env), { run: (call) => this.shown(call) });
    fake.on((file, args, env) => program("az", "login")(file, args) && own(env), { spawn: (child, call) => this.login(child, call) });
    return this;
  }

  // ---- signing in --------------------------------------------------------------------------------------------------

  signIns(): WaitingSignIn[] {
    return [...this.waiting].map(([code, w]) => ({ code, dir: String(w.call.env.AZURE_CONFIG_DIR), args: w.call.args }));
  }

  // A person enters the code at Microsoft: the CLI keeps the sign-in in its directory, for the tenant it was asked for (the
  // person's own unless it names another), and ends.
  approve(code: string, person: AzurePerson): string {
    const w = this.taken(code);
    const token = this.signedIn(String(w.call.env.AZURE_CONFIG_DIR), person, option(w.call.args, "--tenant") ?? person.tenant);
    w.child.exit(0);
    return token;
  }

  // The person's organization refuses the sign-in (a rule of Microsoft Entra), or nobody entered the code.
  refuse(code: string, message: string): void {
    const w = this.taken(code);
    w.child.stderr(`ERROR: ${message}\n`);
    w.child.exit(1);
  }

  signedIn(dir: string, person: AzurePerson, tenant = person.tenant): string {
    const token = `0.AXAA${randomBytes(24).toString("base64url")}`;
    this.secrets.push(token);
    this.tokens.set(token, { person: person.id, tenant });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "msal_token_cache.json"), JSON.stringify({ RefreshToken: { [`${person.id}.${tenant}`]: { secret: token } } }), { mode: 0o600 });
    writeFileSync(join(dir, "azureProfile.json"), JSON.stringify({ installationId: randomUUID(), subscriptions: [{ id: tenant, name: "N/A(tenant level account)", state: "Enabled", isDefault: true, tenantId: tenant, homeTenantId: tenant, environmentName: "AzureCloud", managedByTenants: [], user: { name: person.upn, type: "user" } }] }), { mode: 0o600 });
    return token;
  }

  // Microsoft no longer honours any sign-in of this person's.
  revoke(person: AzurePerson): void {
    for (const [token, t] of this.tokens) if (t.person === person.id) this.tokens.delete(token);
  }

  private login(child: FakeChild, call: Call): void {
    const code = randomBytes(5).toString("hex").toUpperCase().slice(0, 9);
    this.secrets.push(code);
    this.waiting.set(code, { child, call });
    child.onSignal((signal) => {
      this.waiting.delete(code);
      child.exit(null, signal);
    });
    child.stderr(`WARNING: To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code ${code} to authenticate.\n`);
  }

  private taken(code: string): { child: FakeChild; call: Call } {
    const w = this.waiting.get(code);
    if (w === undefined) throw new Error(`no sign-in at Microsoft waits for ${code}`);
    this.waiting.delete(code);
    return w;
  }

  // ---- az account show, az rest ------------------------------------------------------------------------------------

  private shown(call: Call): { code: number; stdout: string; stderr: string } {
    const file = join(String(call.env.AZURE_CONFIG_DIR), "azureProfile.json");
    const [account] = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { subscriptions: unknown[] }).subscriptions : [];
    return account === undefined ? { code: 1, stdout: "", stderr: `ERROR: ${NOT_SIGNED_IN}\n` } : { code: 0, stdout: `${JSON.stringify(account, null, 2)}\n`, stderr: "" };
  }

  private async rest(call: Call): Promise<{ code: number; stdout: string; stderr: string }> {
    const file = join(String(call.env.AZURE_CONFIG_DIR), "msal_token_cache.json");
    if (!existsSync(file)) return { code: 1, stdout: "", stderr: `ERROR: cli.azure.cli.core.azclierror: ${NOT_SIGNED_IN}\nERROR: az_command_data_logger: ${NOT_SIGNED_IN}\n` };
    const token = /"secret":"([^"]+)"/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
    const signedIn = this.tokens.get(token);
    if (signedIn === undefined) return { code: 1, stdout: "", stderr: "ERROR: cli.azure.cli.core.azclierror: AADSTS700082: The refresh token has expired due to inactivity. Interactive authentication is needed. Please run:\naz login\n" };
    const url = String(option(call.args, "--url"));
    const asked: Asked = { who: `${signedIn.person}@${signedIn.tenant}`, method: (option(call.args, "--method") ?? "get").toUpperCase(), url: new URL(url), headers: new Map(), body: call.input === undefined ? undefined : (JSON.parse(call.input) as unknown) };
    const sent = [`DEBUG: cli.knack.cli: Command arguments: [${call.args.map(python).join(", ")}]`, `${INFO}Request URL: '${url}'`, `${INFO}Request method: '${asked.method}'`, `${INFO}Request headers:`, `${INFO}    'Authorization': 'Bearer ${token.slice(0, 20)}...'`, `${INFO}Request body:`, `${INFO}${call.input ?? "None"}`].join("\n");
    const told = await this.exchange(asked);
    if (told === null) return { code: 1, stdout: "", stderr: `${sent}\nERROR: cli.azure.cli.core.azclierror: The command failed with an unexpected error. Here is the traceback:\nERROR: cli.azure.cli.core.azclierror: ('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))\n` };
    return this.printed(sent, told);
  }

  private printed(sent: string, told: Told): { code: number; stdout: string; stderr: string } {
    const { status, headers = {} } = told;
    const json = typeof told.body !== "string" && told.body !== undefined;
    const text = told.body === undefined ? "" : json ? JSON.stringify(told.body) : String(told.body);
    const all = { "content-type": json ? "application/json; charset=utf-8" : "text/html; charset=utf-8", ...headers, Date: new Date().toUTCString() };
    const stderr = [sent, `${INFO}Response status: ${status}`, `${INFO}Response headers:`, ...Object.entries(all).map(([k, v]) => `${INFO}    ${python(k)}: ${python(v)}`), `${INFO}Response content:`, `${INFO}${text}`, ""].join("\n");
    if (status >= 300) return { code: 1, stdout: "", stderr: `${stderr}ERROR: cli.azure.cli.core.azclierror: Refused(${text})\n` };
    return { code: 0, stdout: json ? `${JSON.stringify(told.body, null, 2)}\n` : text, stderr };
  }

  protected override readsWithPost(a: Asked): boolean {
    return AzureWork.reads(a);
  }

  protected answer(a: Asked): Told {
    const [personId, tenant] = String(a.who).split("@") as [string, string];
    const me = this.people.get(personId);
    if (me === undefined) return SIGN_IN_PAGE;
    if (a.url.host === "app.vssps.visualstudio.com") return this.profile(a, me, tenant);
    const [, name = "", rest = ""] = /^\/([^/]+)\/(.*)$/.exec(decodeURIComponent(a.url.pathname)) ?? [];
    const organization = this.organizations.get(name.toLowerCase());
    if (a.url.host !== "dev.azure.com" || organization === undefined) return refusal(404, "The resource cannot be found.", "System.Web.HttpException, System.Web");
    // An organization of another tenant does not know the sign-in at all.
    if (organization.tenant !== tenant) return SIGN_IN_PAGE;
    const member = organization.members.get(me.id);
    if (member === undefined) return refusal(401, `TF400813: The user '${me.id}' is not authorized to access this resource.`, "Microsoft.TeamFoundation.Framework.Server.UnauthorizedRequestException, Microsoft.TeamFoundation.Framework.Server");
    return this.inside(a, rest, { me, organization, member });
  }

  private profile(a: Asked, me: AzurePerson, tenant: string): Told {
    if (a.url.pathname === "/_apis/profile/profiles/me") return { status: 200, body: { displayName: me.name, publicAlias: me.id, emailAddress: me.upn, coreRevision: 1, id: me.id, revision: 1 } };
    if (a.url.pathname !== "/_apis/accounts" || a.url.searchParams.get("memberId") !== me.id) return refusal(404, "The resource cannot be found.", "System.Web.HttpException, System.Web");
    const mine = [...this.organizations.values()].filter((o) => o.tenant === tenant && o.members.has(me.id));
    return this.values(mine.map((o) => ({ accountId: o.id, accountUri: `https://vssps.dev.azure.com:443/${o.name}/`, accountName: o.name, properties: {} })));
  }

  private inside(a: Asked, rest: string, c: AzureContext): Told {
    if (a.method === "GET" && rest === "_apis/connectionData") {
      const identity = { id: c.member, descriptor: `Microsoft.IdentityModel.Claims.ClaimsIdentity;${c.organization.tenant}\\${c.me.upn}`, providerDisplayName: c.me.name, isActive: true, properties: {} };
      return { status: 200, body: { authenticatedUser: identity, authorizedUser: identity, instanceId: c.organization.id, deploymentId: randomUUID(), deploymentType: "hosted" } };
    }
    for (const [method, path, route] of this.routes) {
      const m = method === a.method ? path.exec(rest) : null;
      if (m !== null) return route(a, m, c);
    }
    return refusal(404, `The controller for path '/${rest}' was not found.`, "Microsoft.VisualStudio.Services.Common.VssServiceException, Microsoft.VisualStudio.Services.Common");
  }

  // ---- what the routes are made of ---------------------------------------------------------------------------------

  // The projects of the organization this person can see.
  seen(c: AzureContext): AzureTeamProject[] {
    return c.organization.projects.filter((p) => p.readers === null || p.readers.has(c.me.id));
  }

  values(value: unknown[]): Told {
    return { status: 200, body: { count: value.length, value } };
  }

  // One page of a list asked with $top and $skip.
  listed(a: Asked, list: unknown[]): Told {
    const skip = Number(a.url.searchParams.get("$skip") ?? 0);
    return this.values(list.slice(skip, skip + Number(a.url.searchParams.get("$top") ?? 100)));
  }

  private projectBody(org: AzureOrganization, p: AzureTeamProject): Record<string, unknown> {
    return { id: p.id, name: p.name, url: `https://dev.azure.com/${org.name}/_apis/projects/${p.id}`, state: "wellFormed", revision: 11, visibility: "private" };
  }

  repositoryBody(org: AzureOrganization, p: AzureTeamProject, r: AzureRepo): Record<string, unknown> {
    const web = `https://dev.azure.com/${encodeURIComponent(org.name)}/${encodeURIComponent(p.name)}/_git/${encodeURIComponent(r.name)}`;
    return { id: r.id, name: r.name, url: `https://dev.azure.com/${org.name}/${p.id}/_apis/git/repositories/${r.id}`, project: { id: p.id, name: p.name, state: "wellFormed", revision: 11, visibility: "private" }, defaultBranch: `refs/heads/${r.defaultBranch}`, size: 728, remoteUrl: web, webUrl: web, isDisabled: r.disabled, isInMaintenance: false };
  }
}
