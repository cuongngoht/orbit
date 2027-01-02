// A RESPONSIBILITY, PUT INTO WORDS (0.9.1, ADR 0069). A person says what an employee is to look after, or what is to change about
// something it looks after; its AI reads that (draft-runner.ts), and what it says is made into a draft whenever somebody looks
// at it: every name looked up among what is here now, every part held to what a responsibility may say, and what is not certain
// asked back (domain/drafting.ts). A person answers by choosing, by leaving it out, or in more words.
//
// NOTHING HERE MAKES, CHANGES OR SWITCHES ON A RESPONSIBILITY. Whoever likes what a draft says sends it where a form is sent
// (responsibilities.service.ts), with the same checks, and says yes to it there like to any other. So whatever the words ask
// for, and whatever an AI makes of them, what an employee may do is what a person read and said yes to.
//
// Only a person has anything read, about an employee the account's policy lets them configure. Words that hold what looks like
// a password or a key are kept, and given to an AI, without it. One of an employee's drafts is read at a time.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkDraftResponsibility, checkNothing, checkSayMore, checkSettleDraftQuestion, IDEMPOTENCY_HEADER, isIdempotencyKey, isWorkforceId, RESPONSIBILITY_DRAFT_LIMITS, responsibilityInWords,
  type DraftChoice, type ResponsibilityDraftList, type ResponsibilityDraftResult, type ResponsibilityDraftSummary, type ResponsibilityDraftView,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { redactWritten } from "../../../infra/security/redact.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { ToollessRuns } from "../../executive/application/toolless-runs.js";
import { WorkerSignals } from "../../execution/application/worker-signals.js";
import { ConversationRunRepository } from "../../execution/infrastructure/conversation-runs.repository.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, lineOf, missing, stale, unprocessable } from "../../shared/domain.js";
import { Idempotency, type IdempotencyScope, type StoredAnswer } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import { answers, draftOf, nameOfChoice, type Draft, type Here, type Json, type Told } from "../domain/drafting.js";
import { cannotHave, CANNOT_WORDS } from "../domain/profile.js";
import { changedParts, type Responsibility } from "../domain/responsibility.js";
import { DraftsRepository, type KeptDraft, type Round } from "../infrastructure/drafts.repository.js";
import type { EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { changeable } from "./draft-base.js";
import { LOST } from "./draft-runner.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { namesOf, WhatIsHere } from "./what-is-here.js";

const L = RESPONSIBILITY_DRAFT_LIMITS;
const DAY_MS = 86_400_000;
const SUMMARY = 200;
const VERBS = {
  create: "has an employee's AI read what it is to look after",
  say: "says more about what an employee is to look after",
  settle: "says what is meant in a draft",
  again: "has a draft read again",
  stop: "stops a draft from being read",
  remove: "removes a draft",
} as const;
const GONE = { code: "gone", words: "What it was to change is not there any more, or is somebody else's now." };
const SECRET = "Something in your words had the shape of a password or a key. It was left out: it is neither kept nor given to an AI.";

// One that is held, and whose it is.
interface Held {
  orbitId: string;
  d: KeptDraft;
  e: EmployeeOfProfile;
  at: string;
}
// What a draft says now, and of what that was made.
interface Made {
  here: Here;
  base: Responsibility | null;
  answer: Json;
  told: Told;
  draft: Draft;
}

const words = (rounds: readonly Round[]): string => rounds.map((r) => r.words).join("\n\n");

@Injectable()
export class ResponsibilityDrafts {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(DraftsRepository) private readonly drafts: DraftsRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(WhatIsHere) private readonly here: WhatIsHere,
    @Inject(AccessStore) private readonly access: AccessStore,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(ToollessRuns) private readonly toolless: ToollessRuns,
    @Inject(WorkerSignals) private readonly signals: WorkerSignals,
    @Inject(Idempotency) private readonly idempotency: Idempotency,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- what is there ---------------------------------------------------------------------------------------------------

  async list(orbitId: string, employeeId: string): Promise<ResponsibilityDraftList> {
    const e = await this.views.employee(orbitId, employeeId);
    const [unavailable, kept] = await Promise.all([this.unavailable(orbitId, e), this.drafts.ofEmployee(orbitId, e.id, L.listed)]);
    const items = kept.map((d): ResponsibilityDraftSummary => ({ id: d.id, responsibilityId: d.responsibilityId, state: d.over ? "failed" : d.state, words: lineOf(d.said[0]?.words ?? "", SUMMARY), askedAt: d.askedAt }));
    return { employeeId: e.id, unavailable, items };
  }

  async view(orbitId: string, id: string): Promise<ResponsibilityDraftView> {
    const d = await this.known(orbitId, id);
    const e = await this.views.employee(orbitId, d.employeeId);
    const [made, names] = [await this.made(orbitId, e, d), new Map((await this.access.catalog(orbitId, true)).map((r) => [r.id, r.fullName]))];
    const failure = made === "gone" ? GONE : d.over ? LOST : d.failure;
    return {
      id: d.id, employeeId: e.id, employeeName: e.name, responsibilityId: d.responsibilityId, responsibilityVersion: made === null || made === "gone" ? null : (made.base?.version ?? null),
      state: failure === null ? d.state : "failed",
      said: d.said.map((r) => ({ words: r.words, at: r.at, repositories: r.repositories.map((x): DraftChoice => ({ id: `repository:${x}`, name: names.get(x) ?? "A repository that is gone" })) })),
      askedAt: d.askedAt, endedAt: d.over ? d.askedAt : d.endedAt, waiting: d.waiting, model: d.model, failure,
      draft: made === null || made === "gone" ? null : await this.shown(orbitId, e, made, d), version: d.version,
    };
  }

  // Why an employee's AI could read nothing now (null: it can).
  private async unavailable(orbitId: string, e: EmployeeOfProfile): Promise<string | null> {
    const cannot = cannotHave(e);
    if (cannot !== null) return CANNOT_WORDS[cannot];
    const el = await this.eligibility.of(orbitId, e.id, false);
    return el === null ? "This employee is not there any more." : el.reason;
  }

  private async known(orbitId: string, id: string): Promise<KeptDraft> {
    const d = isWorkforceId(id) ? await this.drafts.get(orbitId, id) : null;
    if (d === null) throw missing("Draft");
    return d;
  }

  // What of its AI's answer is taken, as things are now (null: there is none; `gone`: what it was to change is not there any
  // more). `settled`: what a person answered, where it is not what is kept.
  private async made(orbitId: string, e: EmployeeOfProfile, d: KeptDraft, settled = d.settled): Promise<Made | "gone" | null> {
    const base = d.responsibilityId === null ? null : await this.responsibilities.get(orbitId, d.responsibilityId);
    if (d.responsibilityId !== null && !changeable(base, e.id)) return "gone";
    if (d.answer === null) return null;
    const here = await this.here.of(orbitId, e);
    const told: Told = { words: words(d.said), selected: d.said.at(-1)?.repositories ?? [], settled };
    return { here, base, answer: d.answer, told, draft: draftOf(d.answer, base?.document ?? null, told, here) };
  }

  private async shown(orbitId: string, e: EmployeeOfProfile, { here, base, answer, told, draft }: Made, d: KeptDraft): Promise<ResponsibilityDraftResult> {
    const { document, questions, cannot, notes, incomplete } = draft;
    const names = { employee: e.name, timezone: here.employee.timezone, of: namesOf(here) };
    const says = responsibilityInWords(document, names);
    const before = new Map(base === null ? [] : responsibilityInWords(base.document, names).map((w) => [w.part, w.words]));
    const after = new Map(says.map((w) => [w.part, w.words]));
    // (What was answered, as it would be asked without that answer -- where the answer holds still.)
    const settled = Object.keys(d.settled).filter((key) => !questions.some((q) => q.key === key)).flatMap((key) => {
      const { [key]: choice = null, ...others } = d.settled;
      const question = draftOf(answer, base?.document ?? null, { ...told, settled: others }, here).questions.find((q) => q.key === key);
      return question === undefined ? [] : [{ question, choice: nameOfChoice(choice, here) }];
    });
    return {
      document, says, questions, settled, cannot, incomplete,
      notes: d.said.some((r) => r.words.includes("[redacted")) ? [SECRET, ...notes] : notes,
      preview: await this.views.previewOf(orbitId, e, document, base),
      changes: base === null ? [] : changedParts(base.document, document).map((part) => ({ part, before: before.get(part) ?? "", after: after.get(part) ?? "" })),
    };
  }

  // ---- what a person does -------------------------------------------------------------------------------------------------

  async create(actor: Actor, employeeId: string, body: unknown, key: unknown): Promise<StoredAnswer> {
    const asked = accepted(checkDraftResponsibility(body));
    assertPerson(actor, VERBS.create);
    if (!isIdempotencyKey(key)) throw invalid("idempotency_key_required", `Send ${IDEMPOTENCY_HEADER} (8-128 letters, digits, dots, dashes, colons or underscores) with every new draft.`);
    const { orbitId } = actor.command;
    await this.views.employee(orbitId, employeeId);
    const scope: IdempotencyScope = { orbitId, actor: actor.command.actor, operation: "responsibilities.draft", key };
    return this.governance.command(actor, "responsibility.draft", employeeId, async () => {
      const prior = await this.idempotency.begin(scope, asked);
      if (prior !== null) return prior;
      await this.governance.authorize(actor, "autonomy.configure", employeeId, { subject: employeeId });
      const e = await this.views.employee(orbitId, employeeId);
      const { responsibilityId } = asked;
      if (responsibilityId !== null) await this.toChange(orbitId, e, responsibilityId);
      const [id, at] = [randomUUID(), this.clock.now().toISOString()];
      const said = [await this.round(orbitId, asked.words, asked.repositories, at)];
      const runId = await this.asks(orbitId, e, at);
      await this.drafts.forget(orbitId, new Date(Date.parse(at) - L.keptDays * DAY_MS).toISOString());
      await this.drafts.insert(orbitId, { id, employeeId: e.id, responsibilityId, runId, said, by: actor.command.actor }, at);
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, "responsibility.draft", "responsibility_draft", id, 1, `for ${e.name}${responsibilityId === null ? "" : `, to change ${responsibilityId}`}`);
      const answer: StoredAnswer = { status: 201, body: await this.view(orbitId, id) };
      await this.idempotency.complete(scope, asked, answer);
      return answer;
    });
  }

  say(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityDraftView> {
    const asked = accepted(checkSayMore(body));
    return this.on(actor, "say", id, expected, async (h) => {
      if (h.d.said.length >= L.rounds) throw conflictWith("too_much_said", `Something was said about this draft ${L.rounds} times already, the most it takes: keep what it says and change that by hand, or begin another.`);
      const more = await this.round(h.orbitId, asked.words, asked.repositories ?? h.d.said.at(-1)?.repositories ?? [], h.at);
      return this.readAgain(h, [...h.d.said, more]);
    });
  }

  // The same words, where nothing came of them.
  again(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityDraftView> {
    accepted(checkNothing(body));
    return this.on(actor, "again", id, expected, async (h) => {
      if (h.d.state === "ready") throw conflictWith("invalid_transition", "These words were read: say more, or something else, to have another draft.");
      return this.readAgain(h, h.d.said);
    });
  }

  settle(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityDraftView> {
    const { key, choice } = accepted(checkSettleDraftQuestion(body));
    return this.on(actor, "settle", id, expected, async ({ orbitId, d, e, at }) => {
      if (d.state === "asked") throw this.beingRead();
      const { [key]: was, ...others } = d.settled;
      const made = await this.made(orbitId, e, d, others);
      const question = made === null || made === "gone" ? undefined : made.draft.questions.find((q) => q.key === key);
      if (question === undefined || made === null || made === "gone") throw unprocessable("no_such_question", "This draft asks that no more: read it again.");
      if (choice === null && !question.optional) throw unprocessable("not_to_be_left_out", "It cannot work without this: say what is meant.");
      if (choice !== null && !answers(question, choice, made.here)) throw unprocessable("no_such_choice", "That is not here, or it is no answer to this.");
      await this.drafts.settle(orbitId, d.id, { ...others, [key]: choice }, at);
      return `${choice === null ? "leaves out" : "says what is meant by"} something at ${question.at}${was === undefined ? "" : ", anew"}`;
    });
  }

  stop(actor: Actor, id: string, body: unknown, expected: number): Promise<ResponsibilityDraftView> {
    accepted(checkNothing(body));
    return this.on(actor, "stop", id, expected, async ({ orbitId, d, at }) => {
      if (d.state !== "asked") throw conflictWith("invalid_transition", "Nobody is reading this draft now.");
      await this.drafts.stopped(orbitId, d.runId, at);
      await this.letGo(orbitId, d.runId);
      return "stopped while it was read";
    });
  }

  async remove(actor: Actor, id: string, expected: number): Promise<void> {
    await this.held(actor, "remove", id, expected, async ({ orbitId, d }) => {
      if (d.state === "asked") await this.letGo(orbitId, d.runId);
      await this.drafts.remove(orbitId, d.id);
      return "removed";
    });
  }

  // ---- how it is done --------------------------------------------------------------------------------------------------------

  private async on(actor: Actor, verb: Exclude<keyof typeof VERBS, "create" | "remove">, id: string, expected: number, work: (h: Held) => Promise<string>): Promise<ResponsibilityDraftView> {
    return this.held(actor, verb, id, expected, work, () => this.view(actor.command.orbitId, id));
  }

  private async held<T>(actor: Actor, verb: Exclude<keyof typeof VERBS, "create">, id: string, expected: number, work: (h: Held) => Promise<string>, then?: () => Promise<T>): Promise<T> {
    assertPerson(actor, VERBS[verb]);
    const { orbitId } = actor.command;
    const { employeeId } = await this.known(orbitId, id);
    const name = `responsibility.draft_${verb}`;
    return this.governance.command(actor, name, id, async () => {
      await this.governance.authorize(actor, "autonomy.configure", employeeId, { subject: employeeId });
      const at = this.clock.now().toISOString();
      const kept = await this.drafts.get(orbitId, id, true);
      if (kept === null) throw missing("Draft");
      if (kept.version !== expected) throw stale("This draft has moved on since you read it: read it again.", { version: kept.version });
      // (Whoever had it read was cut off before they could say so: nobody is reading it.)
      const d: KeptDraft = kept.over ? { ...kept, state: "failed" } : kept;
      const detail = await work({ orbitId, d, e: await this.views.employee(orbitId, employeeId), at });
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, name, "responsibility_draft", id, d.version + 1, detail);
      return (await then?.()) as T;
    });
  }

  private readonly beingRead = (): Error => conflictWith("being_read", "Its AI is reading a draft of this employee's now: wait until it has, or stop it.");

  // What was said, without what looks like a secret -- and the repositories that were chosen beside it, each of them the
  // company's.
  private async round(orbitId: string, said: string, repositories: readonly string[], at: string): Promise<Round> {
    const there = new Set((await this.access.catalog(orbitId)).map((r) => r.id));
    const gone = repositories.filter((r) => !there.has(r));
    if (gone.length > 0) throw unprocessable("repository_not_registered", "A repository you chose is not the company's, or is not any more: choose again.", { repositories: gone });
    return { words: redactWritten(said).slice(0, L.wordsLength), repositories: [...repositories], at };
  }

  private async toChange(orbitId: string, e: EmployeeOfProfile, id: string): Promise<void> {
    const r = await this.responsibilities.get(orbitId, id);
    if (r === null || r.employeeId !== e.id) throw missing("Responsibility");
    if (r.state === "retired") throw conflictWith("invalid_transition", "This responsibility is retired: it cannot be changed.");
    if (r.problems.length > 0) throw unprocessable("responsibility_unreadable", `What this responsibility says cannot be read (${r.problems.slice(0, 3).join("; ")}): save it again by hand first.`);
  }

  // Its AI is asked, as it is set up now. Returns the run.
  private async asks(orbitId: string, e: EmployeeOfProfile, at: string): Promise<string> {
    const cannot = cannotHave(e);
    if (cannot !== null) throw unprocessable("autonomy_not_possible", CANNOT_WORDS[cannot], { reason: cannot });
    const now = await this.drafts.asked(orbitId, e.id);
    if (now?.over === true) await this.drafts.failed(orbitId, now.runId, LOST, at);
    else if (now !== null) throw this.beingRead();
    const el = await this.eligibility.of(orbitId, e.id, false);
    if (el === null || !el.eligible) throw conflictWith("ai_unavailable", `${el?.reason ?? "This employee is not there any more."} Its AI can read nothing now: everything can be filled in by hand all the same.`);
    const run = await this.runs.request({ orbitId, employeeId: e.id, requested: { ...el.execution, appointmentId: null, appointmentRevision: null }, purpose: "draft" });
    this.db.afterCommit(() => this.signals.kick());
    return run.id;
  }

  private async readAgain({ orbitId, d, e, at }: Held, said: readonly Round[]): Promise<string> {
    if (d.state === "asked") throw this.beingRead();
    if (d.responsibilityId !== null) await this.toChange(orbitId, e, d.responsibilityId);
    const runId = await this.asks(orbitId, e, at);
    await this.drafts.askAgain(orbitId, d.id, { runId, said }, at);
    return `read again, with what was said in ${said.length === 1 ? "one go" : `${said.length} goes`}`;
  }

  // Nobody waits for what this run would say.
  private async letGo(orbitId: string, runId: string): Promise<void> {
    await this.runs.requestStop(orbitId, runId, "stopped");
    this.db.afterCommit(() => {
      this.toolless.stopLocal(runId);
      this.signals.kick();
    });
  }
}
