// A REVIEW SOMEBODY ASKED THE PERSON FOR, as Today knows it (pure): what whoever prepares its draft (contexts/pull-reviews)
// needs of it. Which version of the change it is about, since when it waits and what ended it are the provider's word as it
// was last read. All that is worked out here is whether it may be relied on now.
import type { TodayProvider, TodayRoundEnding, TodaySince } from "@orbit-web/contracts";
import type { CompanyPlace } from "./delegation.js";

//   waits   it is asked of the person, and what proves their right to know of it stands
//   hidden  nothing says that it ended, and nothing proves now that it is still so
//   barred  its provider does not let the person read it any more: it may again
//   over    it ended: `ending` says how
//   gone    the connection that found it ended, or its place is not watched any more: nothing of it is kept
export type ReviewRequestStanding = "waits" | "hidden" | "barred" | "over" | "gone";

export interface ReviewRequest {
  itemId: string;
  provider: TodayProvider;
  // The pull request at its provider: its number, what it is called there, and (Azure DevOps) its repository's own id.
  number: number;
  label: string;
  title: string;
  url: string;
  author: string | null;
  providerRepositoryId: string;
  // Where it is, as the company names places (null: no source says so any more).
  place: CompanyPlace | null;
  standing: ReviewRequestStanding;
  ending: TodayRoundEnding | null;
  // Which time it was asked, and since when.
  round: number;
  since: TodaySince;
  // Its version: the branch it goes into, its last commit, and since when that is known to be the last.
  baseRef: string | null;
  headSha: string | null;
  headSince: string;
  draft: boolean;
  fork: boolean;
  // When its provider last said all this.
  checkedAt: string;
}

export interface RequestFacts {
  status: string;
  ending: TodayRoundEnding | null;
  // Its text is no longer kept.
  emptied: boolean;
  // A source that proves the right to it finds it now.
  proven: boolean;
}

export function requestStanding(f: RequestFacts): ReviewRequestStanding {
  if (f.emptied || f.ending === "connection_ended") return "gone";
  if (f.ending !== null) return "over";
  if (f.status === "access_lost") return "barred";
  // `unknown`: its provider did not say how it is.
  return f.proven && f.status === "open" ? "waits" : "hidden";
}
