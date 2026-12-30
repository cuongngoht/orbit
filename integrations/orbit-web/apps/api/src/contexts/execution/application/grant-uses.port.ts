// WHAT AN ATTEMPT USED UNDER A GRANT (Employee intelligence, 0.8.2), in a closed vocabulary: a connector's reads
// (connector:github, connector:azure), one of the company's registered repositories (repository:<catalog entry>), a
// knowledge base (knowledge:<server>), a mailbox (mailbox:<connection>), the conversations of a Teams account
// (teams:<connection>), a share of its mission's data (share:<share>).
// Recorded by the tool door as a granted tool answers and by the worker as an attempt's inputs are staged -- never by
// the employee -- so that what an attempt's experience rests on is what it used. Bound by the composition; with none
// bound, nothing is recorded.
import type { AttemptRef } from "./experience-intake.port.js";

export const GRANT_USES = Symbol("GRANT_USES");

export const GRANT_USE = /^(?:connector:(?:github|azure)|(?:knowledge|mailbox|teams|share|repository):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export interface GrantUses {
  used(orbitId: string, run: AttemptRef, scopes: readonly string[]): Promise<void>;
}
