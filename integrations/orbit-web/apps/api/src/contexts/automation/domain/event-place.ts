// WHERE A PROVIDER'S EVENT HAPPENED (pure, 0.9.0): the ids of its repository and of its project as its body names them.
// Read from the body itself, before it is projected: a pull request's event says more about the request than a projection
// keeps, and the repository comes after it.
export interface EventPlace {
  // GitHub's number of the repository, or Azure DevOps's id of it (lower case).
  repositoryId: string | null;
  // Azure DevOps's id of the project.
  projectId: string | null;
}

const NOWHERE: EventPlace = { repositoryId: null, projectId: null };
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// What a body says at a path (undefined: nothing).
export const inside = (v: unknown, ...path: string[]): unknown => path.reduce<unknown>((at, key) => (typeof at === "object" && at !== null && !Array.isArray(at) && Object.hasOwn(at, key) ? (at as Record<string, unknown>)[key] : undefined), v);

function guidOf(v: unknown): string | null {
  const id = typeof v === "string" ? v.toLowerCase() : "";
  return GUID.test(id) ? id : null;
}

export function placeOf(provider: "github" | "azure_devops", body: unknown): EventPlace {
  if (provider === "azure_devops") return { repositoryId: guidOf(inside(body, "resource", "repository", "id")), projectId: guidOf(inside(body, "resourceContainers", "project", "id")) ?? guidOf(inside(body, "resource", "repository", "project", "id")) };
  const id = inside(body, "repository", "id");
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? { ...NOWHERE, repositoryId: String(id) } : NOWHERE;
}
