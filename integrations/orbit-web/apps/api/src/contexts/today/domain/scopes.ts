// WHO SOMEBODY IS AND WHAT IS WATCHED, by the providers' own ids (pure). Every key here is built from ids a provider never
// gives to anybody else; a name, an address or a title is only ever shown.
import type { TodayItemKind, TodayProvider, TodaySourceKind } from "@orbit-web/contracts";

export const githubIdentity = (userId: number): string => `github.com:${userId}`;
// A person's profile at Azure DevOps, in the Microsoft Entra tenant they signed in at: the same person signed in at
// another tenant reaches other organizations with other rights, and is another identity here.
export const azureIdentity = (tenant: string, profileId: string): string => `azure_devops:${tenant}:${profileId}`;
// GitHub's number of the person an identity is.
export const githubUserOf = (identityKey: string): number => Number(identityKey.slice("github.com:".length));

export const githubRepositoryScope = (id: number): string => `github:repo:${id}`;
export const azureProjectScope = (organizationId: string, projectId: string): string => `azure:project:${organizationId}:${projectId}`;
export const azureRepositoryScope = (organizationId: string, repositoryId: string): string => `azure:repo:${organizationId}:${repositoryId}`;

const PREFIX: Record<TodaySourceKind, string> = { github_repository: "github:repo:", azure_project: "azure:project:", azure_repository: "azure:repo:" };

// Whether a scope's key is of the kind it is said to be.
export const isScopeOf = (kind: TodaySourceKind, scopeKey: string): boolean => scopeKey.startsWith(PREFIX[kind]);

// The provider's id of the repository or project a scope is; at Azure DevOps, inside which organization.
export const scopeIdOf = (scopeKey: string): string => scopeKey.split(":").at(-1) as string;
export const organizationIdOf = (scopeKey: string): string => scopeKey.split(":").at(-2) as string;

// ONE OBJECT AT A PROVIDER, whichever source finds it: its own number inside the narrowest scope the provider never gives
// again. An issue and a pull request share GitHub's numbers, and two repositories have the same ones; a work item keeps
// its number when it moves to another project of its organization.
export function objectKeyOf(kind: TodayItemKind, scopeKey: string, number: number): string {
  if (kind === "work_item") return `azure:work_item:${organizationIdOf(scopeKey)}:${number}`;
  if (scopeKey.startsWith("azure:")) return `azure:pull:${organizationIdOf(scopeKey)}:${scopeIdOf(scopeKey)}:${number}`;
  return `github:${kind === "issue" ? "issue" : "pull"}:${scopeIdOf(scopeKey)}:${number}`;
}

export const objectNumberOf = (objectKey: string): number => Number(objectKey.split(":").at(-1));

export interface ScopeNames {
  kind: TodaySourceKind;
  organization: string;
  project: string | null;
  name: string;
}

const path = (...parts: string[]): string => parts.map(encodeURIComponent).join("/");

// Its page at the provider, built from its names (never an address a provider's answer gave).
export function sourceUrl(s: ScopeNames): string {
  if (s.kind === "github_repository") return `https://github.com/${path(s.organization, s.name)}`;
  if (s.kind === "azure_project") return `https://dev.azure.com/${path(s.organization, s.name)}`;
  return `https://dev.azure.com/${path(s.organization, s.project ?? "")}/_git/${path(s.name)}`;
}

// What a person calls it: owner/name, organization/project, organization/project/repository.
export const sourceTitle = (s: ScopeNames): string => [s.organization, ...(s.kind === "azure_repository" && s.project !== null ? [s.project] : []), s.name].join("/");

export const PROVIDER_LABELS: Record<TodayProvider, string> = { github: "GitHub", azure_devops: "Azure DevOps" };
