// WHAT A PERSON'S YES LETS THE WORK DO THAT BEGAN UNDER IT (pure). Work an employee began by itself is held to the yes it
// began under, whoever of the company works at it: to the actions that named, to where -- the repositories, servers,
// mailboxes and accounts, and the departments a part of it may go to -- and to whom it may write, for as long as it holds. It
// narrows, and adds nothing: what it lets, the employee's access and the account's policy still have to let as well
// (governance-core: EvaluationFacts.yes).
//
// IT IS READ AS IT STANDS NOW. One that was taken back, or ran out, lets nothing more. Where a person said yes again since, to
// what the responsibility says now, what began before goes on with what BOTH let: what was taken out of it is gone at once,
// and what was added to it nobody said yes to for this.
//
// Three things ask for less. Handing in what was made is always let: it is how its owner learns of it. An attempt starting,
// and the line from an employee's AI to its own provider while it only answers a question, need a yes that holds and name
// nothing.
//
// A COLLEAGUE WHO CHECKS WHAT CAME OF IT READS UNDER THE SAME YES, and no more than reads: nothing is written anywhere, sent to
// anybody, or given away, whatever that names.
import { isOutsideAction, isTeamsRecipient, modeReaches, RESPONSIBILITY_ACTIONS, type AutonomyMode, type ResponsibilityAction, type ResponsibilityResources } from "@orbit-web/contracts";
import type { OwnWorkReason } from "@orbit-web/governance-core";
import { recipientsIn } from "../../email/domain/outbound.js";

// ---- the yes -------------------------------------------------------------------------------------------------------

export interface Yes {
  id: string;
  // For one piece of work alone: a person had it run once.
  once: boolean;
  employeeId: string;
  digest: string;
  actions: readonly ResponsibilityAction[];
  // (`until`: when what it is to ends, whatever the yes says.)
  scope: { resources: ResponsibilityResources; until?: string | null };
  expiresAt: string | null;
  endedAt: string | null;
}

// What a piece of work began under, and the yes its responsibility has now (null: none). `stopped`: everything that employees
// do by themselves is stopped in this company.
export interface Under<Y extends Yes = Yes> {
  began: Y | null;
  standing: Y | null;
  stopped: boolean;
}

const past = (t: string | null | undefined, now: number): boolean => typeof t === "string" && !(Date.parse(t) > now);
const holds = (y: Yes, now: number): boolean => y.endedAt === null && !past(y.expiresAt, now) && !past(y.scope.until, now);

// The yes it goes on under -- or the two that both have to let something -- or why it has none any more.
export function inForce<Y extends Yes>({ began, standing }: Under<Y>, now: number): { by: readonly [Y] | readonly [Y, Y] } | { why: OwnWorkReason } {
  if (began === null) return { why: "RESPONSIBILITY_GRANT_ENDED" };
  if (holds(began, now)) return { by: [began] };
  // (What was handed to somebody else since is not this employee's any more.)
  const since = standing !== null && standing.id !== began.id && standing.employeeId === began.employeeId ? standing : null;
  if (since !== null && holds(since, now)) return { by: since.digest === began.digest ? [since] : [began, since] };
  return { why: began.endedAt !== null && since === null ? "RESPONSIBILITY_GRANT_ENDED" : "RESPONSIBILITY_GRANT_EXPIRED" };
}

// ---- what is asked -------------------------------------------------------------------------------------------------

export interface Asked {
  action: string;
  resource: string;
  params: Readonly<Record<string, unknown>>;
  // An employee's AI is asked a question, and has no tool.
  answering: boolean;
  // It is asked for a check of what the work came to.
  checking: boolean;
}

// Where it is asked for, as the policy is asked about it (null: nowhere that can be told).
export type Place =
  // (`name` null: an Azure DevOps project as a whole.)
  | { of: "repository"; connector: "github" | "azure"; owner: string; project: string | null; name: string | null }
  | { of: "mcp_server"; slug: string }
  | { of: "mailbox"; id: string; to: readonly string[] }
  | { of: "teams_account"; id: string; to: readonly string[] }
  // (Whoever a part of the work is given to: known by the department they are in.)
  | { of: "colleague"; id: string }
  | { of: "department"; id: string };

// The two halves of `a/b` (null: it has no two).
function halves(s: string): [string, string] | null {
  const i = s.indexOf("/");
  return i < 1 || i === s.length - 1 ? null : [s.slice(0, i), s.slice(i + 1)];
}

function repositoryIn(resource: string, params: Asked["params"]): Place | null {
  const [kind, rest] = [resource.slice(0, resource.indexOf(":")), halves(resource.slice(resource.indexOf(":") + 1))];
  if (rest === null) return null;
  if (kind === "github") return { of: "repository", connector: "github", owner: rest[0], project: null, name: rest[1] };
  if (kind !== "azure-devops") return null;
  return { of: "repository", connector: "azure", owner: rest[0], project: rest[1], name: typeof params.repository === "string" ? params.repository : null };
}

const PLACES: Partial<Record<ResponsibilityAction, (a: Asked) => Place | null>> = {
  "repository.read": (a) => repositoryIn(a.resource, a.params),
  "connector.write": (a) => repositoryIn(a.resource, a.params),
  "tool.connector": (a) => {
    if (!a.resource.startsWith("mcp:")) return repositoryIn(a.resource, a.params);
    const slug = halves(a.resource.slice("mcp:".length))?.[0];
    return slug === undefined ? null : { of: "mcp_server", slug };
  },
  "email.read": (a) => {
    const id = a.resource.startsWith("email:") ? halves(a.resource.slice("email:".length))?.[0] : undefined;
    return id === undefined ? null : { of: "mailbox", id, to: [] };
  },
  "email.send": (a) => {
    const id = a.resource.startsWith("email:") ? halves(a.resource.slice("email:".length))?.[0] : undefined;
    const to = typeof a.params.recipients === "string" ? recipientsIn(a.params.recipients) : null;
    return id === undefined || to === null || to.length === 0 ? null : { of: "mailbox", id, to: to.map((x) => x.toLowerCase()) };
  },
  "teams.read": (a) => {
    const of = a.resource.startsWith("teams:") ? halves(a.resource.slice("teams:".length)) : null;
    return of === null ? null : { of: "teams_account", id: of[0], to: [] };
  },
  "teams.send": (a) => {
    const of = a.resource.startsWith("teams:") ? halves(a.resource.slice("teams:".length)) : null;
    return of === null || !isTeamsRecipient(of[1]) ? null : { of: "teams_account", id: of[0], to: [of[1]] };
  },
  "work.delegate": (a) => (a.resource.startsWith(DEPARTMENT) ? { of: "department", id: a.resource.slice(DEPARTMENT.length) } : { of: "colleague", id: a.resource }),
};
const DEPARTMENT = "department:";

// What a responsibility names it by (null: by nothing, so none ever lets it). Whoever may give a department parts of the work
// may be told how work goes there: nothing else names that.
const namedAs = (action: string): ResponsibilityAction | null => (action === "performance.read" ? "work.delegate" : ((RESPONSIBILITY_ACTIONS as readonly string[]).includes(action) ? (action as ResponsibilityAction) : null));
const placed = (action: string): ((a: Asked) => Place | null) | null => PLACES[namedAs(action) ?? "workspace.execute"] ?? null;

// Whether something is asked for somewhere at all, and where. (A command in its own sandbox, the web: nowhere a
// responsibility names.)
export const hasPlace = (action: string): boolean => placed(action) !== null;
export const placeOf = (a: Asked): Place | null => placed(a.action)?.(a) ?? null;

// The same, by the ids a responsibility names things by: any one of `ids` will do, and every one of `to` has to be there.
export interface Located {
  in: Exclude<keyof ResponsibilityResources, "recipients">;
  ids: readonly string[];
  to: readonly string[];
}

// ---- the answer ----------------------------------------------------------------------------------------------------

// (Whoever may write to a repository's issues has to look at them first.)
const namesIt = (y: Yes, action: ResponsibilityAction, at: Located | null): boolean => y.actions.includes(action) || (action === "tool.connector" && at?.in === "repositories" && y.actions.includes("connector.write"));

// What a check may do of what the work it is about may.
export const onlyReads = (actions: readonly ResponsibilityAction[]): ResponsibilityAction[] => actions.filter((x) => !isOutsideAction(x) && x !== "work.delegate");

function lacks(y: Yes, a: Asked, at: Located | null): OwnWorkReason | null {
  const action = namedAs(a.action);
  if (action === null || (a.checking && onlyReads([action]).length === 0) || !namesIt(y, action, at)) return "RESPONSIBILITY_ACTION_NOT_NAMED";
  if (!hasPlace(a.action)) return null;
  const { resources } = y.scope;
  return at !== null && at.ids.some((id) => resources[at.in].includes(id)) && at.to.every((r) => resources.recipients.includes(r)) ? null : "RESPONSIBILITY_RESOURCE_NOT_NAMED";
}

// Whether anything has to be read of what an employee is set to before this can be answered.
export const asksTheMode = (action: string): boolean => {
  const named = namedAs(action);
  return named !== null && isOutsideAction(named);
};

// What it may be done by (held), or why not. `mode`: how far its employee's own work may go (null: nobody can tell), and
// whether that is switched on. (What a person had it do once is for that once: whatever the switch says, and no further than
// the mode.)
export function says(w: Under, a: Asked, at: Located | null, mode: { set: AutonomyMode | null; on: boolean }, now: number): "held" | OwnWorkReason {
  if (a.action === "artifact.publish") return "held";
  if (w.stopped) return "AUTONOMY_STOPPED";
  const f = inForce(w, now);
  if ("why" in f) return f.why;
  if (a.action === "agent.run.start" || (a.answering && a.action === "network.egress")) return "held";
  const [first, since] = f.by;
  const no = lacks(first, a, at);
  if (no !== null) return no;
  if (since !== undefined && lacks(since, a, at) !== null) return "RESPONSIBILITY_GRANT_CHANGED";
  const reached = mode.on || (since ?? first).once ? mode.set : null;
  return asksTheMode(a.action) && !modeReaches(reached, a.action as ResponsibilityAction) ? "AUTONOMY_MODE_INTERNAL" : "held";
}

// What every yes it goes on under names of something (`named`): all that is worth offering to its work. Of one that holds no
// more, what it named: whatever is asked then is refused where it is asked, with the reason.
export function stillNamed<Y extends Yes, T>(w: Under<Y> & { began: Y }, now: number, named: (y: Y) => readonly T[]): T[] {
  const f = inForce(w, now);
  const [first, ...since] = ("why" in f ? [w.began] : f.by).map(named);
  return (first as readonly T[]).filter((x) => since.every((also) => also.includes(x)));
}

// The databases it may ask. (They are asked through one tool, which says by itself what it was given.)
export function databasesLet(w: Under, now: number): string[] {
  const f = w.stopped ? null : inForce(w, now);
  if (f === null || "why" in f) return [];
  const [first, ...since] = f.by.map((y) => y.scope.resources.databases);
  return (first as string[]).filter((id) => since.every((ids) => ids.includes(id)));
}
