// WHO IS AT SOMETHING ALREADY, OR WAS (0.9.1, ADR 0069): everything Orbit Web knows of work about a thing, for what a
// responsibility's would be -- what employees began by themselves, and wait for a yes to begin; and what a person or a rule
// gave somebody, or is going to. What that makes of the thing found is domain/already.ts's to say. Whoever asks is told that
// somebody is at it, and nothing of what they do: a match is no right to see it.
import { Inject, Injectable } from "@nestjs/common";
import { ReviewsToCome } from "../../pull-reviews/application/reviews-to-come.js";
import { pullKey } from "../../pull-reviews/infrastructure/reviews.repository.js";
import { isDoneWithIt } from "../domain/purpose.js";
import { standsOf, type Work } from "../domain/already.js";
import type { AtIt } from "../domain/gathering.js";
import type { Occurrence } from "../domain/occurrence.js";
import type { Responsibility } from "../domain/responsibility.js";
import { ClaimsRepository, type ClaimedWork } from "../infrastructure/claims.repository.js";
import { ExistingWorkReader, type Asked, type Given, type Naming } from "../infrastructure/existing-work.reader.js";
import { OccurrencesRepository, type AskedFor } from "../infrastructure/occurrences.repository.js";
import { purposeNameOf } from "./digest.js";

// For whose work it is asked: its responsibility, as it is now.
type ForWhom = Pick<Responsibility, "id" | "employeeId" | "document">;

const whose = (employeeId: string, f: ForWhom): Work["whose"] => (employeeId === f.employeeId ? "own" : "colleague");

@Injectable()
export class ExistingWork {
  constructor(
    @Inject(ClaimsRepository) private readonly claims: ClaimsRepository,
    @Inject(ExistingWorkReader) private readonly given: ExistingWorkReader,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ReviewsToCome) private readonly rules: ReviewsToCome,
  ) {}

  // What there is about each of these, by the thing. (`beside`: what is asked about is no answer to itself. Where its owner
  // asked for an independent look, nobody else's work is one.)
  async about(orbitId: string, f: ForWhom, things: readonly Asked[], beside: string | null = null): Promise<AtIt> {
    const { kind, independent } = f.document;
    const purpose = purposeNameOf(f);
    const subjects = [...new Set(things.map((t) => t.subject))];
    const withIt = independent ? [] : things.filter((t) => isDoneWithIt(kind, t.workType));
    const [claimed, asked, given, toCome] = await Promise.all([
      this.claims.works(orbitId, subjects, purpose),
      this.occurrences.askedAbout(orbitId, subjects, beside),
      this.given.of(orbitId, withIt, kind === "review"),
      kind === "review" ? this.toCome(orbitId, withIt) : [],
    ]);
    const works = new Map<string, Work[]>();
    const add = ({ subject, work }: { subject: string; work: Work | null }): void => {
      if (work !== null) works.set(subject, [...(works.get(subject) ?? []), work]);
    };
    for (const c of claimed) add({ subject: c.subject, work: ofClaim(c, f) });
    for (const a of asked) if (purposeNameOf({ id: a.responsibilityId, document: a.document }) === purpose) add({ subject: a.subject, work: ofAsked(a, f) });
    for (const g of [...given, ...toCome]) add({ subject: g.subject, work: ofGiven(g) });
    return works;
  }

  // The reviews one of its owner's rules has prepared next, each of the version it was found at: those are the rule's.
  private async toCome(orbitId: string, things: readonly Asked[]): Promise<Given[]> {
    const pulls = things.flatMap((t) => {
      const [repositoryId, ...others] = t.repositories;
      const { number } = t.facts;
      return repositoryId === undefined || others.length > 0 || typeof number !== "number" ? [] : [{ t, version: { repositoryId, number, commit: t.round, foundAt: t.foundAt ?? null } }];
    });
    const come = await this.rules.of(orbitId, pulls.map((p) => p.version));
    return pulls.flatMap(({ t, version }) => {
      const since = come.get(pullKey(version));
      return since === undefined ? [] : [{ subject: t.subject, round: t.round, began: since, exact: true, work: null }];
    });
  }

  // The mission under way that may be about it, because it names it, where nothing says so for certain (null: none).
  async naming(orbitId: string, { document: d }: ForWhom, o: Pick<Occurrence, "subject" | "workType" | "url" | "reference">): Promise<Naming | null> {
    return d.independent || !isDoneWithIt(d.kind, o.workType) ? null : this.given.naming(orbitId, namesOf(o));
  }
}

// What somebody calls it who writes to somebody else about it: its address, and at GitHub its repository and number.
const isOnGitHub = (subject: string): boolean => subject.startsWith("github:issue:") || subject.startsWith("github:pull:");
const namesOf = (o: Pick<Occurrence, "subject" | "url" | "reference">): string[] => [...(o.url === null ? [] : [o.url]), ...(isOnGitHub(o.subject) && o.reference !== "" ? [o.reference] : [])];

function ofClaim(c: ClaimedWork, f: ForWhom): Work | null {
  const stands = standsOf(c.mission, c.root);
  return stands === null ? null : { missionId: c.missionId, whose: whose(c.employeeId, f), stands, round: c.round, began: c.claimedAt, exact: !c.among };
}
const ofAsked = (a: AskedFor, f: ForWhom): Work => ({ missionId: null, whose: whose(a.employeeId, f), stands: "about_to", round: a.round, began: a.foundAt, exact: true });
function ofGiven({ work, round, began, exact }: Given): Work | null {
  if (work === null) return { missionId: null, whose: "given", stands: "about_to", round, began, exact };
  const stands = standsOf(work.mission, work.root);
  return stands === null ? null : { missionId: work.missionId, whose: "given", stands, round, began, exact };
}
