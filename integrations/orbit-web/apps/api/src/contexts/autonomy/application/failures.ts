// WHY A CHECK FAILED, AND WHETHER IT IS THE SAME FAILURE AGAIN (0.9.1, ADR 0069). What went wrong in a run is asked of where it
// ran, once for each run, when it is its employee's turn to begin on it -- with no transaction open, and nobody else asks for
// it. What nobody can read, or not now, is no reason to leave the work: it begins, and only which failure it is stays unknown.
//
// How often it was worked on before is counted from the claims on it (claims.repository.ts), whoever began that: nothing keeps
// a count beside them.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ProviderError } from "../../../infra/providers/transport.js";
import { RunFailures, toldAs } from "../../automation/infrastructure/run-failures.js";
import type { Work } from "../domain/already.js";
import type { Verdict } from "../domain/evaluation.js";
import { factsOfFailure, failureOf, sameFailure, triedBefore, triedSince, unreadRun } from "../domain/failures.js";
import type { Occurrence, OccurrenceFacts } from "../domain/occurrence.js";
import { ClaimsRepository } from "../infrastructure/claims.repository.js";
import type { Asked } from "../infrastructure/existing-work.reader.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { purposeNameOf } from "./digest.js";
import type { Case } from "./judging.js";

// How long where it ran is asked: its employee's turn waits for it.
const ASKED_MS = 60_000;

@Injectable()
export class Failures {
  private readonly logger = new Logger("Autonomy");

  constructor(
    @Inject(RunFailures) private readonly runs: RunFailures,
    @Inject(ClaimsRepository) private readonly claims: ClaimsRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
  ) {}

  // What went wrong in it, where it is a run whose failure nobody read yet (nothing: it is none, or nobody can say).
  async read(o: Occurrence): Promise<OccurrenceFacts> {
    const at = unreadRun(o);
    if (at === null) return {};
    try {
      return factsOfFailure(toldAs(at, await this.runs.of(at, { signal: AbortSignal.timeout(ASKED_MS) })));
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      this.logger.warn(`why a check failed could not be read at ${at.provider}: ${err.problem}`);
      return {};
    }
  }

  // The failure of one of these, asked about like the thing itself.
  askedOf(o: Occurrence): Asked | null {
    const subject = failureOf(o);
    return subject === null ? null : { subject, round: o.round, workType: o.workType, source: o.source, entry: null, facts: {}, repositories: [] };
  }

  // What becomes of it by the work there is about that failure, and that it is told which time it is. (`approved`: what its
  // owner said yes to is what they said yes to -- and what they had go on all the same goes on, once.)
  async again(c: Case, failure: string, works: readonly Work[], approved: () => Promise<boolean>): Promise<{ c: Case; nothing: Verdict | null }> {
    const { orbitId, o, r, s, now } = c;
    const tries = { begun: await this.claims.begunOn(orbitId, failure, purposeNameOf(r), triedSince(now)), most: 1 + s.settings.limits.revisionCycles };
    const nothing = sameFailure(o, works, tries, now);
    if (tries.begun === 0 || (nothing !== null && nothing.to !== "BLOCKED")) return { c, nothing };
    if (await approved()) return { c, nothing: null };
    if (nothing !== null && !(await this.occurrences.hadGoOn(orbitId, o.id))) return { c, nothing };
    return { c: { ...c, o: { ...o, facts: { ...o.facts, ...triedBefore(tries) } } }, nothing: null };
  }
}
