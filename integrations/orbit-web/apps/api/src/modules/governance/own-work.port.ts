// WHAT AN EMPLOYEE'S OWN WORK MAY DO (a port; 0.9.1, ADR 0069). Work an employee began by itself, for something it looks
// after and not because somebody asked, runs under the yes a person gave that. Governance keeps no such yes. It asks for
// what one says at the one place every decision is made (policy.service.ts): each time anew, so a yes that was taken back,
// ran out or was narrowed reaches what is going on already, and only ever to narrow what the policy's rules say.
//
// The office fills the slot when it starts (the Autonomy context), so that this module needs nothing of what an employee
// looks after. Unfilled, nothing that runs under a yes is let do anything.
import { Injectable } from "@nestjs/common";
import type { OwnWorkReason, RunKind } from "@orbit-web/governance-core";

// What a mission began under.
export interface OwnWorkGiven {
  // The yes (null: it is known no more, and then nothing of it runs), and to what it was given.
  authorizationId: string | null;
  responsibilityId: string | null;
  responsibilityRevision: number | null;
  // What that names, by the policy's words, as it stands now: what is worth asking about, and offering, to an attempt of it.
  actions: readonly string[];
  // The departments parts of it may go to (none: no part of it is anybody else's).
  departments: readonly string[];
}

export interface OwnWorkAsk {
  action: string;
  resource: string;
  params: Readonly<Record<string, unknown>>;
  // An attempt at the work, or a question its employee's AI is asked with no tool at all.
  runKind: RunKind;
  // The work it is asked for (null: that question's).
  missionId: string | null;
}

export interface OwnWorkAnswer {
  yes: "held" | OwnWorkReason;
  // Which yes that was read from, and to what: what the record of the decision names (null: none is known).
  authorizationId: string | null;
  responsibilityId: string | null;
  responsibilityRevision: number | null;
}

export interface OwnWorkRights {
  // What a mission is held to (null: somebody gave it, or took it over since).
  behind(accountId: string, missionId: string): Promise<OwnWorkGiven | null>;
  says(accountId: string, authorizationId: string, ask: OwnWorkAsk): Promise<OwnWorkAnswer>;
}

@Injectable()
export class OwnWorkSlot implements OwnWorkRights {
  private filled: OwnWorkRights | null = null;

  fill(rights: OwnWorkRights): void {
    this.filled = rights;
  }

  behind(accountId: string, missionId: string): Promise<OwnWorkGiven | null> {
    if (this.filled === null) throw new Error("Nobody here knows what an employee's own work may do: no attempt starts.");
    return this.filled.behind(accountId, missionId);
  }

  says(accountId: string, authorizationId: string, ask: OwnWorkAsk): Promise<OwnWorkAnswer> {
    return this.filled?.says(accountId, authorizationId, ask) ?? Promise.resolve({ yes: "RESPONSIBILITY_GRANT_ENDED", authorizationId, responsibilityId: null, responsibilityRevision: null });
  }
}
