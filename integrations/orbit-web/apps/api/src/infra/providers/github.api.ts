// GITHUB'S REST API, TYPED (version 2022-11-28): each method is one request (gh.transport.ts) with the sign-in of the
// profile it is given, and returns only the fields Orbit Web uses, each checked. An answer that does not hold what
// GitHub documents is refused (`invalid_answer`), never half read. People and repositories are told apart by GitHub's
// numeric ids: a login or a name may pass to somebody else.
import { Inject, Injectable } from "@nestjs/common";
import { isOwnerName, isRepoName } from "@orbit-web/contracts";
import { GhTransport } from "./gh.transport.js";
import { ProviderError, type ProviderAnswer, type ProviderRequest } from "./transport.js";

type Json = Record<string, unknown>;

export const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const id = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

const unreadable = (what: string): ProviderError => new ProviderError("github", `GitHub's answer about ${what} could not be read`, { problem: "invalid_answer" });

export interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  // What the sign-in was granted, as GitHub says it (null: GitHub does not say, as for a fine-grained token).
  scopes: string[] | null;
}

export interface GitHubRepository {
  id: number;
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  // Whether this sign-in's person may push there (null: not said).
  canPush: boolean | null;
  defaultBranch: string | null;
}

export interface GitHubPage<T> {
  values: T[];
  // The page after this one, or null at the end.
  next: number | null;
}

export function parseGitHubUser(body: unknown): Omit<GitHubUser, "scopes"> | null {
  if (!isRecord(body)) return null;
  const user = { id: id(body.id), login: text(body.login), name: text(body.name) };
  return user.id === null || user.login === null ? null : { id: user.id, login: user.login, name: user.name };
}

export function parseGitHubRepository(body: unknown): GitHubRepository | null {
  if (!isRecord(body) || !isRecord(body.owner)) return null;
  const key = id(body.id);
  const owner = text(body.owner.login);
  const name = text(body.name);
  if (key === null || owner === null || name === null) return null;
  return { id: key, owner, name, private: body.private === true, archived: body.archived === true, canPush: isRecord(body.permissions) ? body.permissions.push === true : null, defaultBranch: text(body.default_branch) };
}

// The page GitHub's Link header names as next.
export function nextPageOf(link: string | undefined): number | null {
  const next = (link ?? "").split(",").find((l) => /;\s*rel="next"/.test(l));
  const page = next === undefined ? null : /[?&]page=(\d+)/.exec(next);
  return page === null ? null : Number(page[1]);
}

// A list's page: every entry must be what it says it is.
export function pageOf<T>(answer: ProviderAnswer, what: string, parse: (v: unknown) => T | null): GitHubPage<T> {
  if (!Array.isArray(answer.body)) throw unreadable(what);
  const values = answer.body.map(parse);
  if (values.some((v) => v === null)) throw unreadable(what);
  return { values: values as T[], next: nextPageOf(answer.headers.get("link")) };
}

// repos/<owner>/<name>, of names GitHub could have given.
export function repositoryPath(owner: string, name: string): string {
  if (!isOwnerName(owner) || !isRepoName(name)) throw new ProviderError("github", `${owner}/${name} is not a GitHub repository's name`, { problem: "refused" });
  return `repos/${owner}/${name}`;
}

export type GitHubCall = Pick<ProviderRequest, "signal" | "timeoutMs">;

@Injectable()
export class GitHubApi {
  constructor(@Inject(GhTransport) readonly transport: GhTransport) {}

  // Who the sign-in is.
  async me(profile: string, o: GitHubCall = {}): Promise<GitHubUser> {
    const a = await this.transport.send(profile, { target: "user", ...o });
    const user = parseGitHubUser(a.body);
    if (user === null) throw unreadable("the signed-in user");
    const granted = a.headers.get("x-oauth-scopes");
    return { ...user, scopes: granted === undefined ? null : granted.split(",").map((s) => s.trim()).filter((s) => s !== "") };
  }

  // The repositories the person owns, collaborates on or reaches through an organization, a hundred a page.
  async repositories(profile: string, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubRepository>> {
    const a = await this.transport.send(profile, { target: `user/repos?affiliation=owner,collaborator,organization_member&sort=full_name&per_page=100&page=${page}`, ...o });
    return pageOf(a, "your repositories", parseGitHubRepository);
  }

  // One repository, by name. A renamed one answers under its new name: compare ids.
  async repository(profile: string, owner: string, name: string, o: GitHubCall = {}): Promise<GitHubRepository> {
    const a = await this.transport.send(profile, { target: repositoryPath(owner, name), ...o });
    const found = parseGitHubRepository(a.body);
    if (found === null) throw unreadable(`${owner}/${name}`);
    return found;
  }
}
