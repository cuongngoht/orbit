// ORBIT TODAY AT GITHUB: the person GitHub says signed in, the repositories they can read, and one repository by name --
// always with their own sign-in's directory.
import { Inject, Injectable } from "@nestjs/common";
import { isOwnerName, isRepoName } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { ghEnv } from "../../../infra/process/env.js";
import { GitHubApi, type GitHubRepository } from "../../../infra/providers/github.api.js";
import { readGhLogin } from "../../../modules/github/github-auth.service.js";
import type { AskOptions, FoundScope, ProviderIdentity, ProviderScope, ProviderScopePage, ScopeRef, SignInCommand, TodayProviderPort } from "../application/provider.port.js";
import { inParallel, refusalOf } from "../application/provider-refusals.js";
import { githubIdentity, githubRepositoryScope } from "../domain/scopes.js";

const PARALLEL = 4;

const scopeOf = (r: GitHubRepository): ProviderScope => ({ kind: "github_repository", scopeKey: githubRepositoryScope(r.id), organization: r.owner, project: null, name: r.name, archived: r.archived, member: null });

// `repo` and `public_repo` let a sign-in change repositories; a sign-in GitHub names no scopes for is not said to.
const canWrite = (scopes: string[] | null): boolean | null => (scopes === null ? null : scopes.some((s) => s === "repo" || s === "public_repo"));

@Injectable()
export class GitHubTodayAdapter implements TodayProviderPort {
  readonly provider = "github" as const;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(GitHubApi) private readonly api: GitHubApi,
  ) {}

  // GitHub CLI asks for the scopes it needs itself (repo, read:org, gist): it has no narrower sign-in to offer.
  signIn(profile: string): SignInCommand {
    return { file: this.config.binaries.gh, args: ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--skip-ssh-key", "--insecure-storage"], env: ghEnv(this.config, profile), read: readGhLogin };
  }

  async identify(profile: string, o: AskOptions = {}): Promise<ProviderIdentity> {
    const me = await this.api.me(profile, o);
    return { key: githubIdentity(me.id), login: me.login, displayName: me.name, tenant: null, canWrite: canWrite(me.scopes) };
  }

  async scopes(profile: string, at: { organization: string | null; cursor: string | null }, o: AskOptions = {}): Promise<ProviderScopePage> {
    const page = await this.api.repositories(profile, Number(at.cursor ?? "1"), o);
    return { organizations: [], organization: null, scopes: page.values.map(scopeOf), nextCursor: page.next === null ? null : String(page.next) };
  }

  find(profile: string, refs: readonly ScopeRef[], o: AskOptions = {}): Promise<FoundScope[]> {
    return inParallel(refs, PARALLEL, (ref) => this.one(profile, ref, o));
  }

  private async one(profile: string, ref: ScopeRef, o: AskOptions): Promise<FoundScope> {
    if (!isOwnerName(ref.organization) || !isRepoName(ref.name)) return { found: null, why: { code: "not_a_name", message: `${ref.organization}/${ref.name} is not a GitHub repository's name.` } };
    try {
      const found = scopeOf(await this.api.repository(profile, ref.organization, ref.name, o));
      if (ref.scopeKey === null || ref.scopeKey === found.scopeKey) return { found };
      return { found: null, why: { code: "scope_moved", message: `${ref.organization}/${ref.name} is another repository now: the one that was chosen is not under that name any more.` } };
    } catch (err) {
      return { found: null, why: refusalOf(err) };
    }
  }
}
