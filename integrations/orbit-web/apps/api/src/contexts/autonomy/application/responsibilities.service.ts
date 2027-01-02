// WHAT AN EMPLOYEE LOOKS AFTER, AS A PERSON DECIDES IT (0.9.1, ADR 0069). Every command here is the account's owner's, on one
// responsibility, made against the version they read, decided by the account's policy and recorded: no employee, manager or
// CEO gives itself one, changes one or switches one on, and neither does an external system.
//
//   CREATING      makes a draft. It looks for nothing until somebody switches it on.
//   CHANGING      makes a new revision; the one before never changes. What a yes covered ends that yes and switches it off --
//                 unless the same request says yes to what it says now. What no yes covers (its name, whom it tells) ends
//                 nothing.
//   SWITCHING ON  is a yes to exactly what it says now, named by its digest: refused while anything is in the way of it.
//   DUPLICATING   copies what it says, and neither a yes nor what was found: always switched off.
//   HANDING OVER  gives it to another employee: switched off, its yes ended, until a person says yes for whoever has it now.
//   RETIRING      ends it for good. What it found and did stays where it is.
//
// What is done to one leaves the employee's others as they are. When it is looked at next is never worked out here: whatever a
// person did to one that is on, it is looked at at once, and the sweep says what follows (looking.ts). What happens while it
// is off is none of its business: switched on, it watches from that moment on. (Rows are held in this order: the account's
// audit chain, the employee's profile, the responsibility, what it found.)
import { Inject, Injectable } from "@nestjs/common";
import {
  checkChangeResponsibility, checkCreateResponsibility, checkDuplicateResponsibility, checkEnableResponsibility, checkHandOverResponsibility, checkNothing, checkPauseAutonomy, IDEMPOTENCY_HEADER, isIdempotencyKey, RESPONSIBILITY_LIMITS,
  type ResponsibilityDocument, type ResponsibilityView,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, stale, unprocessable } from "../../shared/domain.js";
import { Idempotency, type IdempotencyScope, type StoredAnswer } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { nameOf as sourceName } from "../domain/listens.js";
import { isByHand } from "../domain/occurrence.js";
import { cannotHave, CANNOT_WORDS } from "../domain/profile.js";
import { assertMay, changedParts, covers, type Responsibility, type ResponsibilityAct } from "../domain/responsibility.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository, scopeOf, type Revised } from "../infrastructure/responsibilities.repository.js";
import { SourceReadsRepository } from "../infrastructure/source-reads.repository.js";
import { digestOf } from "./digest.js";
import { ResponsibilityFitness } from "./fitness.service.js";
import { withoutSecrets } from "./no-secrets.js";
import { OpenFindings, type Since } from "./open-findings.js";
import { ResponsibilityViews } from "./responsibility-views.js";

const DAY_MS = 86_400_000;
const VERBS: Record<Exclude<ResponsibilityAct, "run once"> | "create" | "duplicate", string> = {
  create: "gives an employee a responsibility",
  change: "changes what an employee looks after",
  enable: "switches a responsibility on",
  disable: "switches a responsibility off",
  pause: "pauses a responsibility",
  resume: "resumes a responsibility",
  retire: "retires a responsibility",
  duplicate: "copies a responsibility",
  "hand over": "gives a responsibility to another employee",
};
type Act = Exclude<ResponsibilityAct, "run once">;
const nameOf = (act: Act): string => `responsibility.${act.replace(" ", "_")}`;

// One that is held, whose it is, and what is done to it.
interface Held extends Since {
  r: Responsibility;
  e: EmployeeOfProfile;
}
// How it is left, and what the record says of it.
interface Done {
  r: Responsibility;
  detail: string;
}

const isOn = (r: Pick<Responsibility, "state">): boolean => r.state === "enabled" || r.state === "paused";
const copyName = (name: string): string => `${name.slice(0, RESPONSIBILITY_LIMITS.nameLength - 7)} (copy)`;

@Injectable()
export class ResponsibilitiesService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(SourceReadsRepository) private readonly reads: SourceReadsRepository,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(ResponsibilityFitness) private readonly fitness: ResponsibilityFitness,
    @Inject(OpenFindings) private readonly findings: OpenFindings,
    @Inject(Idempotency) private readonly idempotency: Idempotency,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- new ones ------------------------------------------------------------------------------------------------------

  create(actor: Actor, employeeId: string, body: unknown, key: unknown): Promise<StoredAnswer> {
    const { document, template } = withoutSecrets(accepted(checkCreateResponsibility(body)));
    return this.make(actor, "create", employeeId, key, { employeeId, document, template }, async (e) => ({ e, document, template, state: "draft", copiedFrom: null }));
  }

  // For the same employee, or another one: what it says, as it says it. What whoever gets it cannot reach is in the way of
  // switching it on, and nothing is left out of it for that.
  async duplicate(actor: Actor, id: string, body: unknown, key: unknown): Promise<StoredAnswer> {
    const asked = withoutSecrets(accepted(checkDuplicateResponsibility(body)));
    const from = await this.views.known(actor.command.orbitId, id);
    const to = asked.employeeId ?? from.employeeId;
    return this.make(actor, "duplicate", to, key, { id: from.id, ...asked }, async (e) => {
      const now = await this.responsibilities.get(actor.command.orbitId, from.id) ?? from;
      const name = asked.name ?? (e.id === now.employeeId ? copyName(now.document.name) : now.document.name);
      return { e, document: { ...now.document, name }, template: now.template, state: "disabled", copiedFrom: now.id };
    });
  }

  private async make(actor: Actor, verb: "create" | "duplicate", employeeId: string, key: unknown, request: unknown, of: (e: EmployeeOfProfile) => Promise<{ e: EmployeeOfProfile; document: ResponsibilityDocument; template: string | null; state: "draft" | "disabled"; copiedFrom: string | null }>): Promise<StoredAnswer> {
    assertPerson(actor, VERBS[verb]);
    if (!isIdempotencyKey(key)) throw invalid("idempotency_key_required", `Send ${IDEMPOTENCY_HEADER} (8-128 letters, digits, dots, dashes, colons or underscores) with every new responsibility.`);
    const { orbitId } = actor.command;
    await this.views.employee(orbitId, employeeId);
    const scope: IdempotencyScope = { orbitId, actor: actor.command.actor, operation: `responsibilities.${verb}`, key };
    return this.governance.command(actor, `responsibility.${verb}`, employeeId, async () => {
      const prior = await this.idempotency.begin(scope, request);
      if (prior !== null) return prior;
      await this.governance.authorize(actor, "autonomy.configure", employeeId, { subject: employeeId });
      const { e, document, template, state, copiedFrom } = await of(await this.views.employee(orbitId, employeeId));
      await this.room(orbitId, e);
      const at = this.clock.now().toISOString();
      const by = actor.command.actor;
      const id = randomUUID();
      await this.responsibilities.insert(orbitId, { id, employeeId: e.id, state, pause: null, revision: 1, document, digest: digestOf(e.id, document), copiedFrom, template, nextLookAt: null, lookedAt: null, since: null, createdBy: by, createdAt: at, updatedBy: by, updatedAt: at, retiredAt: null, version: 1 });
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, `responsibility.${verb}`, "responsibility", id, 1, `${state} for ${e.name}${copiedFrom === null ? "" : `, as ${copiedFrom} says`}`);
      const answer: StoredAnswer = { status: 201, body: await this.views.view(orbitId, id) };
      await this.idempotency.complete(scope, request, answer);
      return answer;
    });
  }

  // Whether an employee may look after one more.
  private async room(orbitId: string, e: EmployeeOfProfile): Promise<void> {
    const cannot = cannotHave(e);
    if (cannot !== null) throw unprocessable("autonomy_not_possible", CANNOT_WORDS[cannot], { reason: cannot });
    const { retired, ...live } = await this.responsibilities.counts(orbitId, e.id);
    const has = Object.values(live).reduce((n, x) => n + x, 0);
    if (has >= RESPONSIBILITY_LIMITS.perEmployee) throw conflictWith("too_many_responsibilities", `${e.name} looks after ${has} things already, the most anybody may: retire one first.`, { has, retired });
  }

  // ---- one that is there ---------------------------------------------------------------------------------------------

  change(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityView> {
    const { document, authorize } = withoutSecrets(accepted(checkChangeResponsibility(body)));
    return this.on(actor, "change", id, expected, async (h) => {
      const fields = changedParts(h.r.document, document);
      if (fields.length === 0 && h.r.problems.length === 0) return null;
      const digest = digestOf(h.e.id, document);
      const next = { ...h.r, document, digest, problems: [], revision: h.r.revision + 1 };
      const said = `revision ${next.revision} (${fields.join(", ")})`;
      const material = digest !== h.r.digest;
      const on = isOn(h.r);
      if (authorize !== null && !on) throw conflictWith("invalid_transition", "This responsibility is not switched on: save the change, then switch it on.");
      if (authorize !== null) this.sameAsRead(authorize, digest);
      // (What no yes covers changes nothing of one.)
      if (!material) return { r: await this.keep(h, next, { material }), detail: said };
      if (authorize !== null) return this.changeWithYes(h, next, said);
      await this.findings.end(h, h.r.id, "SUPERSEDED", "changed");
      if (!on) return { r: await this.keep(h, next, { material }), detail: said };
      await this.endYes(h, "What it may reach or do changed.");
      return { r: await this.keep(h, { ...next, state: "disabled", pause: null }, { material }), detail: `${said}: switched off until somebody says yes to it` };
    });
  }

  // The change and the yes to it in one: it stays as it is, and what it found is looked at again.
  private async changeWithYes(h: Held, next: Responsibility, said: string): Promise<Done> {
    const former = await this.responsibilities.authorization(h.orbitId, h.r.id);
    if (former === null || !covers(former, h.r.digest, Date.parse(h.at))) throw conflictWith("not_granted", "No yes to this responsibility is in force any more: save the change, then switch it on.");
    await this.fit(h, next.document);
    await this.findings.again(h, h.r.id);
    await this.endYes(h, "Somebody said yes to what it says now.");
    // (Times that came by what it said before are nothing to what it says now.)
    const since = JSON.stringify(next.document.trigger) === JSON.stringify(h.r.document.trigger) ? h.r.since : h.at;
    const r = await this.keep(h, { ...next, since }, { material: true });
    await this.yes(h, r, former.expiresAt);
    await this.watch(h, r, false);
    return { r, detail: `${said}, with a yes to it` };
  }

  enable(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityView> {
    const { digest, expiresInDays } = accepted(checkEnableResponsibility(body));
    return this.on(actor, "enable", id, expected, async (h) => {
      if (h.r.problems.length > 0) throw unprocessable("responsibility_unreadable", `What this responsibility says cannot be read (${h.r.problems.slice(0, 3).join("; ")}): save it again, then switch it on.`);
      this.sameAsRead(digest, h.r.digest);
      await this.fit(h, h.r.document);
      const was = isOn(h.r);
      const last = was ? null : ((await this.responsibilities.authorizations(h.orbitId, h.r.id)).find((a) => !a.once) ?? null);
      await this.endYes(h, "Somebody said yes to it again.");
      const r = await this.keep(h, { ...h.r, state: "enabled", pause: null, since: was ? h.r.since : h.at });
      const until = expiresInDays === null ? null : new Date(Date.parse(h.at) + expiresInDays * DAY_MS).toISOString();
      await this.yes(h, r, until);
      await this.watch(h, r, !was);
      // (A change of what it says may have put aside what it had found: that is what it is for still, or will be found not
      // to be.)
      if (last !== null && last.endedAt !== null) await this.findings.back(h, r, last.endedAt);
      return { r, detail: `yes to revision ${r.revision}${until === null ? "" : ` until ${until}`}` };
    });
  }

  disable(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityView> {
    accepted(checkNothing(body));
    return this.on(actor, "disable", id, expected, async (h) => {
      await this.endYes(h, "It was switched off.");
      await this.findings.end(h, h.r.id, "SUPERSEDED", "switched_off", (o) => !isByHand(o));
      return { r: await this.keep(h, { ...h.r, state: "disabled", pause: null }), detail: "off" };
    });
  }

  // What a yes covers stays: a pause is no end of it.
  pause(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityView> {
    const asked = withoutSecrets(accepted(checkPauseAutonomy(body, this.clock.now().getTime())));
    return this.on(actor, "pause", id, expected, async (h) => ({ r: await this.keep(h, { ...h.r, state: "paused", pause: { since: h.at, ...asked } }), detail: asked.until === null ? "until somebody resumes it" : `until ${asked.until}` }));
  }

  resume(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityView> {
    accepted(checkNothing(body));
    return this.on(actor, "resume", id, expected, async (h) => {
      await this.occurrences.wake(h.orbitId, { responsibilityId: h.r.id }, ["DEFERRED"], h.at);
      return { r: await this.keep(h, { ...h.r, state: "enabled", pause: null }), detail: "" };
    });
  }

  retire(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityView> {
    accepted(checkNothing(body));
    return this.on(actor, "retire", id, expected, async (h) => {
      await this.endYes(h, "It was retired.");
      const open = await this.findings.end(h, h.r.id, "CANCELLED", "retired");
      return { r: await this.keep(h, { ...h.r, state: "retired", pause: null, retiredAt: h.at }), detail: `${open} of what it found ended with it` };
    });
  }

  handOver(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityView> {
    const { employeeId, reason } = withoutSecrets(accepted(checkHandOverResponsibility(body)));
    return this.on(actor, "hand over", id, expected, async (h) => {
      const to = await this.views.employee(h.orbitId, employeeId);
      if (to.id === h.e.id) throw conflictWith("same_employee", `${to.name} looks after it already.`);
      await this.room(h.orbitId, to);
      await this.endYes(h, `It was handed over to ${to.name}.`);
      await this.findings.end(h, h.r.id, "SUPERSEDED", "handed_over");
      const { document, revision, state } = h.r;
      const next: Responsibility = { ...h.r, employeeId: to.id, revision: revision + 1, digest: digestOf(to.id, document), state: state === "draft" ? "draft" : "disabled", pause: null };
      return { r: await this.keep(h, next, { material: true, reason }), detail: `from ${h.e.name} to ${to.name}` };
    });
  }

  // ---- inside --------------------------------------------------------------------------------------------------------

  // One act on one responsibility: a person's, decided, held, compared with what was read, done and recorded together
  // (`work`: how it is left; null: it is that already, and nothing is written).
  private async on(actor: Actor, act: Act, id: string, expected: number, work: (h: Held) => Promise<Done | null>): Promise<ResponsibilityView> {
    assertPerson(actor, VERBS[act]);
    const { orbitId, actor: who } = actor.command;
    const seen = await this.views.known(orbitId, id);
    await this.governance.command(actor, nameOf(act), seen.id, async () => {
      await this.governance.authorize(actor, "autonomy.configure", seen.employeeId, { subject: seen.id });
      await this.profiles.get(orbitId, seen.employeeId, true);
      const r = await this.responsibilities.get(orbitId, seen.id, true);
      if (r === null) throw missing("Responsibility");
      if (r.version !== expected) throw stale("This responsibility was changed since you read it: look at it as it is now.", { version: r.version });
      assertMay(r.state, act);
      const done = await work({ orbitId, r, e: await this.views.employee(orbitId, r.employeeId), by: { kind: "person", id: who }, at: this.clock.now().toISOString() });
      if (done === null) return;
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, nameOf(act), "responsibility", r.id, done.r.version, done.detail);
    });
    return this.views.view(orbitId, seen.id);
  }

  private keep(h: Held, next: Responsibility, revised: Revised | null = null): Promise<Responsibility> {
    return this.responsibilities.save(h.orbitId, { ...next, nextLookAt: isOn(next) ? h.at : null, updatedBy: h.by.id, updatedAt: h.at }, revised);
  }

  // What it watches from now on (`anew`: it was off, and what happened meanwhile is nothing to it) -- and what it had found
  // and could not go on with is looked at again: a person said yes to it just now.
  private async watch(h: Held, r: Responsibility, anew: boolean): Promise<void> {
    await this.reads.watch(h.orbitId, r.id, r.document.sources.map(sourceName), { clock: h.at, computer: new Date().toISOString() }, anew);
    await this.occurrences.wake(h.orbitId, { responsibilityId: r.id }, ["DEFERRED", "BLOCKED"], h.at, true);
  }

  private sameAsRead(digest: string, now: string): void {
    if (digest !== now) throw conflictWith("digest_changed", "What you say yes to is not what this responsibility says now: read it again.", { digest: now });
  }

  // Whoever has it has to be able to have one, and nothing may be in the way of what it says.
  private async fit(h: Held, document: ResponsibilityDocument): Promise<void> {
    const cannot = cannotHave(h.e);
    if (cannot !== null) throw unprocessable("autonomy_not_possible", CANNOT_WORDS[cannot], { reason: cannot });
    const refusal = await this.fitness.refusal(h.orbitId, h.e, document, await this.views.started(h.orbitId, h.r.id), "switched on");
    if (refusal !== null) throw refusal;
  }

  private endYes(h: Held, why: string): Promise<boolean> {
    return this.responsibilities.endAuthorization(h.orbitId, h.r.id, h.by.id, why, h.at);
  }

  private yes(h: Held, r: Responsibility, expiresAt: string | null): Promise<void> {
    return this.responsibilities.authorize(h.orbitId, { id: randomUUID(), once: false, responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision, digest: r.digest, actions: r.document.actions, scope: scopeOf(r.document), grantedBy: h.by.id, grantedAt: h.at, expiresAt });
  }
}
