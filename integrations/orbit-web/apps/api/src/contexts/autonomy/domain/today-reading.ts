// WHETHER ORBIT TODAY READS WHAT A RESPONSIBILITY WATCHES (pure). A person's Today reads the places they chose, each by itself,
// and each can stand badly for a reason of its own: what a responsibility hears from it is only as good as that. So it is
// asked place by place -- of the repositories that are named, and for the kind of thing that is waited for -- and what is not
// read as it should be is said, never taken for a place where there is nothing to do.
import type { ResponsibilityDocument, ResponsibilityEvent, StandingKind, TodaySourceKind, TodaySourceStanding, TodaySourceView, WorkType } from "@orbit-web/contracts";
import { companyPlaceOf } from "../../today/domain/delegation.js";
import { namesOf, repositoriesIn, type Place, type Repository } from "./places.js";

// A source of Today's as it stands. (`proven`: what it found may be known.)
export interface Reads {
  view: TodaySourceView;
  standing: TodaySourceStanding;
  proven: boolean;
}
type Kind = Extract<TodaySourceKind, "github_repository" | "azure_project" | "azure_repository">;

// ---- which of its sources would tell it -----------------------------------------------------------------------------------

const TELLS: Partial<Record<ResponsibilityEvent, Kind>> = {
  "github.issue_assigned": "github_repository",
  "github.pull_request_updated": "github_repository",
  "github.review_requested": "github_repository",
  "azure.work_item_assigned": "azure_project",
  "azure.work_item_changed": "azure_project",
  "azure.pull_request_updated": "azure_repository",
  "azure.review_requested": "azure_repository",
};
const ITEMS: readonly Kind[] = ["github_repository", "azure_project"];
const PULLS: readonly Kind[] = ["github_repository", "azure_repository"];
const SHOWS: Partial<Record<StandingKind, readonly Kind[]>> = { unresolved: ITEMS, due_soon: ITEMS, review_waiting: PULLS };
const KEEPS: Partial<Record<WorkType, readonly Kind[]>> = { issue: ITEMS, bug: ["azure_project"], task: ["azure_project"], user_story: ["azure_project"], pull_request: PULLS };

export function kindsFor({ trigger, workTypes }: Pick<ResponsibilityDocument, "trigger" | "workTypes">): Kind[] {
  if (trigger.kind === "event") return [...new Set(trigger.events.flatMap((e) => TELLS[e] ?? []))];
  if (trigger.kind === "condition") return [...(SHOWS[trigger.condition.kind] ?? [])];
  return workTypes.length === 0 ? [...new Set([...ITEMS, ...PULLS])] : [...new Set(workTypes.flatMap((t) => KEEPS[t] ?? []))];
}
export const kindOfSubject = (subject: string): Kind => (subject.startsWith("github:") ? "github_repository" : subject.startsWith("azure:work_item:") ? "azure_project" : "azure_repository");

// ---- how those stand ------------------------------------------------------------------------------------------------------

export interface Reading {
  // Those whose things may be known, with the repositories each is about.
  of: { id: string; place: Place; at: Repository[] }[];
  // None of them: nothing of what is watched is read as it should be.
  any: boolean;
  // What of it is not, and why, in words (null: all of it is).
  behind: string | null;
  // No source of Today's reads any of it: nobody watches it there (any more).
  unwatched: boolean;
}

const BEHIND: Record<Exclude<TodaySourceStanding, "updated">, string> = {
  reading: "is still being read for the first time",
  late: "was not read when it should have been",
  failing: "could not be read the last time",
  access_lost: "may not be read with your sign-in any more",
  unconfirmed: "waits for you to confirm it",
  signed_out: "needs you to sign in again",
  paused: "is paused",
};
const OF: Record<Kind, string> = { github_repository: "", azure_project: "the work items of ", azure_repository: "the pull requests of " };
const fits = (r: Repository, kind: Kind): boolean => (r.source === "github") === (kind === "github_repository");

export function readingOf(watched: readonly Repository[], kinds: readonly Kind[], sources: readonly Reads[]): Reading {
  const placed = sources.flatMap((s) => {
    const place = kinds.some((k) => k === s.view.kind) ? companyPlaceOf(s.view) : null;
    const at = place === null ? [] : repositoriesIn(watched, place);
    return place === null || at.length === 0 ? [] : [{ s, place, at }];
  });
  const wanted = watched.flatMap((r) => kinds.filter((k) => fits(r, k)).map((kind) => ({ r, kind, of: placed.filter((p) => p.s.view.kind === kind && p.at.includes(r)).map((p) => p.s.standing) })));
  const [unwatched, late] = [wanted.filter((w) => w.of.length === 0), wanted.filter((w) => w.of.length > 0 && !w.of.includes("updated"))];
  const named = (of: readonly { r: Repository }[]): string => namesOf([...new Set(of.map((w) => w.r))]);
  const [missing, standings] = [[...new Set(unwatched.map((w) => w.kind))], [...new Set(late.map((w) => w.of[0] as Exclude<TodaySourceStanding, "updated">))]];
  const words = [
    ...(wanted.length === 0 ? ["Nothing it waits for is in the repositories it names."] : []),
    ...missing.map((k) => `Your Orbit Today does not watch ${OF[k]}${named(unwatched.filter((w) => w.kind === k))}.`),
    ...standings.map((x) => `In your Orbit Today, ${named(late.filter((w) => w.of[0] === x))} ${BEHIND[x]}.`),
  ];
  return {
    of: placed.filter((p) => p.s.proven).map(({ s, place, at }) => ({ id: s.view.id, place, at })),
    any: wanted.some((w) => w.of.includes("updated")),
    behind: words.length === 0 ? null : words.join(" ").slice(0, 300),
    unwatched: wanted.every((w) => w.of.length === 0),
  };
}
