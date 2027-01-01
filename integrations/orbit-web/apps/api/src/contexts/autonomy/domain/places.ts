// WHICH OF THE COMPANY'S REPOSITORIES SOMETHING OUTSIDE IS ABOUT (pure). A responsibility names repositories by what they are
// to the company; what happens outside says where by its provider's own names. An Azure DevOps project's work items go with
// its repositories: they are about all of them that are named, since none of them says which.
import type { RepositoryCatalogEntry } from "@orbit-web/contracts";
import { areaNamed, type ProviderNews } from "../../automation/domain/provider-news.js";

export type Repository = Pick<RepositoryCatalogEntry, "id" | "source" | "externalId" | "fullName" | "owner" | "project" | "name">;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const areaOf = (r: Repository): string => (r.source === "github" ? areaNamed("github", r.owner, r.name) : areaNamed("azure_devops", r.owner, r.project ?? ""));
export const areasOf = (of: readonly Repository[]): string[] => [...new Set(of.map(areaOf))];

// Where one of the company's is, as the company names a place.
export interface Place {
  connector: Repository["source"];
  owner: string;
  project: string | null;
  // (None: an Azure DevOps project as a whole.)
  name?: string;
}
export const repositoriesIn = (of: readonly Repository[], p: Place): Repository[] =>
  of.filter((r) => r.source === p.connector && same(r.owner, p.owner) && same(r.project ?? "", p.project ?? "") && (p.name === undefined || same(r.name, p.name)));

// (null: it does not say where it happened.)
export function repositoriesAt(of: readonly Repository[], n: Pick<ProviderNews, "thing" | "kind" | "place">): Repository[] | null {
  const { owner, project, repository, repositoryId } = n.place;
  const there = of.filter((r) => same(r.owner, owner));
  if (n.thing.startsWith("github:")) return there.filter((r) => r.source === "github" && same(r.name, repository ?? ""));
  const azures = there.filter((r) => r.source === "azure");
  if (n.kind === "work_item") return project === null ? null : azures.filter((r) => same(r.project ?? "", project));
  if (repositoryId !== null) return azures.filter((r) => same(r.externalId, `${owner}/${repositoryId}`));
  // (A pipeline may build a repository that is another provider's: that is none of these.)
  return repository === null ? null : [];
}

// Their names, as one clause (never more than a line takes).
export function namesOf(of: readonly { fullName: string }[]): string {
  const [shown, more] = [of.slice(0, 3).map((r) => r.fullName.slice(0, 60)), of.length - 3];
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}
