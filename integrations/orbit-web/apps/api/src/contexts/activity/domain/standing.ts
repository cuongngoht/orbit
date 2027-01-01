// WHERE EACH THING THAT GOES ON BY ITSELF STANDS (Activity domain, pure; ADR 0067): on, off or not begun; when it last did
// its work and when it does so next; and what stands in its way.
//
// It is said of what its owners keep, and by their own rules: how a source stands is Today's word, what keeps a rule from
// starting anything is Automation's, whether a plan can be prepared is the Executive's. What is decided here is only what a
// person who reads all of it at once has to know: which of two troubles is the cause of the other, and which is theirs.
import type { ActivityFeature, ActivityFeatureState, ActivityFeatureView, ActivityPlace, ActivityRemedy, ActivityWork, CeoDayBlock, EventSourceView, RequeueDeadLetterRequest, TodayConnectionView, TodayHearing, TodaySourceStanding, TodaySourceView, TodayTrouble } from "@orbit-web/contracts";
import type { RuleBlock } from "../../automation/domain/rule-block.js";
import { newest, PLAIN, soonest, type Trouble } from "./troubles.js";

export interface Standing {
  feature: ActivityFeature;
  state: ActivityFeatureState;
  atWork: boolean;
  watched: number | null;
  lastAt: string | null;
  nextAt: string | null;
  // Where it is switched, or begun.
  place: ActivityPlace;
  troubles: Trouble[];
}

const MINUTE = 60_000;
// Everything is taken up within a minute or two of when it is due: what is due for longer than this is late.
const LATE_AFTER_MINUTES = 5;

function lateBy({ nextAt, atWork }: Standing, now: number): number {
  if (nextAt === null || atWork) return 0;
  const minutes = Math.floor((now - Date.parse(nextAt)) / MINUTE);
  return minutes >= LATE_AFTER_MINUTES ? minutes : 0;
}

export const featureOf = (s: Standing, now: number): ActivityFeatureView => ({ feature: s.feature, state: s.state, atWork: s.atWork, watched: s.watched, lastAt: s.lastAt, nextAt: s.nextAt, lateMinutes: lateBy(s, now), place: s.place });

const at = (page: ActivityPlace["page"]): ActivityPlace => ({ page, id: null });
const CONNECTIONS = at("connections");
const CONNECTORS = at("connectors");
const TODAY_SETTINGS = at("today_settings");
const CEO_SETTINGS = at("ceo_settings");
const POLICY = at("policy");

// ---- what is read for Orbit Today ------------------------------------------------------------------------------------------

export type Watched = Pick<TodaySourceView, "id" | "connectionId" | "name" | "nextSyncAt" | "lastSuccessAt" | "failures" | "trouble"> & { standing: TodaySourceStanding };
export type Connected = Pick<TodayConnectionView, "id" | "login" | "state" | "checkedAt" | "trouble" | "waitUntil">;

export interface ReadingNow {
  // Whether what is due is looked for by itself at all.
  on: boolean;
  atWork: boolean;
  connections: readonly Connected[];
  sources: readonly Watched[];
  now: string;
}

const NOBODY_THERE: TodayTrouble = { code: "sign_in_ended", message: "Its sign-in ended there." };

// What stops one of them, once its connection is signed in. What nobody has to do anything about is Orbit Web's own to go on
// with; a source that is late although nothing failed waits for its turn.
const STOPS: Partial<Record<TodaySourceStanding, { remedy: ActivityRemedy; code: string; why: string }>> = {
  access_lost: { remedy: "access", code: "access_lost", why: "It may not be read there any more." },
  unconfirmed: { remedy: "confirm", code: "unconfirmed", why: "It was chosen by another account, before this one signed in." },
  failing: { remedy: "wait", code: "failing", why: "The last reading of it did not end well." },
  late: { remedy: "wait", code: "late", why: "It has not been read for longer than it should." },
};

const ofSource = (s: Watched, held: boolean): Trouble[] => {
  const stop = STOPS[s.standing];
  // (What waits because its provider asked to be left alone is told of the provider, once.)
  if (stop === undefined || (held && stop.remedy === "wait")) return [];
  const said = s.trouble ?? { code: stop.code, message: stop.why };
  return [{ ...PLAIN, group: `source:${s.connectionId}:${stop.remedy}:${said.code}`, name: s.name, code: said.code, why: said.message, since: s.lastSuccessAt, tries: s.failures, nextAt: stop.remedy === "wait" ? s.nextSyncAt : null, remedy: stop.remedy, place: CONNECTIONS }];
};

const signedOut = (c: Connected): Trouble => {
  const { code, message } = c.trouble ?? NOBODY_THERE;
  return { ...PLAIN, group: `connection:${c.id}`, name: c.login, code, why: message, since: c.checkedAt, remedy: "sign_in", place: CONNECTIONS };
};

const leftAlone = (c: Connected): Trouble => ({ ...PLAIN, group: `wait:${c.id}`, name: c.login, code: "provider_throttled", why: "The provider asks to wait before it is read again.", nextAt: c.waitUntil, remedy: "wait", place: CONNECTIONS });

export function readingOf(feature: "reading" | "teams", r: ReadingNow): Standing {
  const read = r.sources.filter((s) => s.standing !== "paused");
  // (A connection nobody chose anything of keeps nothing from being done.)
  const needed = r.connections.filter((c) => read.some((s) => s.connectionId === c.id));
  const out = needed.filter((c) => c.state !== "connected");
  const held = needed.filter((c) => c.state === "connected" && c.waitUntil !== null && c.waitUntil > r.now);
  const has = (list: readonly Connected[], s: Watched): boolean => list.some((c) => c.id === s.connectionId);
  const within = read.filter((s) => !has(out, s));
  const state = r.sources.length === 0 ? "unset" : r.on && read.length > 0 ? "on" : "off";
  const dueAt = (s: Watched): string | null => newest([s.nextSyncAt, held.find((c) => c.id === s.connectionId)?.waitUntil ?? null]);
  return {
    feature,
    state,
    atWork: r.atWork,
    watched: read.length,
    lastAt: newest(r.sources.map((s) => s.lastSuccessAt)),
    nextAt: state === "on" ? soonest(within.map(dueAt)) : null,
    // (Nothing of anybody's is looked for: that is one switch, of the day's. One source is paused where it was chosen.)
    place: state !== "unset" && !r.on ? TODAY_SETTINGS : CONNECTIONS,
    troubles: state === "on" ? [...out.map(signedOut), ...held.map(leftAlone), ...within.flatMap((s) => ofSource(s, has(held, s)))] : [],
  };
}

// Microsoft tells at once what was written: when it does not, all there is is what is read once a day.
export function hearingTroubles(connections: readonly Connected[], hearing: ReadonlyMap<string, TodayHearing>): Trouble[] {
  return connections.flatMap((c): Trouble[] => {
    const h = hearing.get(c.id);
    if (c.state !== "connected" || h === undefined) return [];
    if (h.state === "unreachable") return [{ ...PLAIN, group: "hearing:unreachable", name: c.login, code: "unreachable", why: "Microsoft cannot call this installation, so what is written there is only seen when it is read, once a day.", remedy: "change", place: CONNECTIONS }];
    if (h.state !== "failing" || h.trouble === null) return [];
    return [{ ...PLAIN, group: `hearing:${c.id}:${h.trouble.code}`, name: c.login, code: h.trouble.code, why: h.trouble.message, since: h.lastAt, remedy: "wait", place: CONNECTIONS }];
  });
}

// ---- the briefing, the reminders and the plan of the day -------------------------------------------------------------------

export interface BriefingsNow {
  // Null: nobody chose yet when the day is worked on.
  on: boolean | null;
  lastAt: string | null;
  nextAt: string | null;
}

export const briefingsOf = (b: BriefingsNow): Standing => ({ feature: "briefings", state: stateOf(b.on), atWork: false, watched: null, lastAt: b.lastAt, nextAt: b.on === true ? b.nextAt : null, place: TODAY_SETTINGS, troubles: [] });

export interface RemindersNow {
  on: boolean | null;
  // Somebody is told of what is written to them without having chosen anything else.
  listens: boolean;
  scheduled: number;
  lastAt: string | null;
  nextAt: string | null;
}

// What a person asked to be reminded of themselves is told whatever they switched off, so what is due next is said even then.
export function remindersOf(r: RemindersNow): Standing {
  const state = r.on === null ? (r.listens || r.scheduled > 0 ? "on" : "unset") : stateOf(r.on);
  return { feature: "reminders", state, atWork: false, watched: r.scheduled, lastAt: r.lastAt, nextAt: r.nextAt, place: TODAY_SETTINGS, troubles: [] };
}

const stateOf = (on: boolean | null): ActivityFeatureState => (on === null ? "unset" : on ? "on" : "off");

export interface PlansNow {
  // Whether the CEO writes a plan by itself (null: nobody was asked yet).
  on: boolean | null;
  atWork: boolean;
  blocked: { code: CeoDayBlock; message: string } | null;
  // Why the last run brought none, and when it ended.
  failed: { code: string; message: string; at: string } | null;
  lastAt: string | null;
  nextAt: string | null;
}

// What is the owner's to put right. (That there is nothing to plan, or that the day is over, is no trouble; that what they
// allow a day is used is said where it is counted.)
const THEIRS: readonly CeoDayBlock[] = ["no_company", "no_ceo", "ceo_unavailable", "runtime_unsupported", "runtime_not_allowed", "policy", "briefing_off"];
// Where, unless it is where the CEO's plans are set.
const PUT_RIGHT_AT: Partial<Record<CeoDayBlock, ActivityPlace>> = { policy: POLICY, briefing_off: TODAY_SETTINGS };

export function plansOf(p: PlansNow): Standing {
  const troubles: Trouble[] = [];
  if (p.on === true && p.blocked !== null && THEIRS.includes(p.blocked.code)) troubles.push({ ...PLAIN, group: "ceo:blocked", name: null, code: p.blocked.code, why: p.blocked.message, remedy: "change", place: PUT_RIGHT_AT[p.blocked.code] ?? CEO_SETTINGS });
  else if (p.on === true && p.failed !== null) troubles.push({ ...PLAIN, group: "ceo:failed", name: null, code: p.failed.code, why: p.failed.message, since: p.failed.at, remedy: "again", place: at("today") });
  return { feature: "ceo", state: stateOf(p.on), atWork: p.atWork, watched: null, lastAt: p.lastAt, nextAt: p.on === true ? p.nextAt : null, place: CEO_SETTINGS, troubles };
}

// ---- what a rule starts ----------------------------------------------------------------------------------------------------

export interface RuleNow {
  id: string;
  name: string;
  enabled: boolean;
  lastStartedAt: string | null;
  // Of one that is enabled: what is in its way whatever happens, and where its events come from.
  blocks: readonly RuleBlock[];
  source: Pick<EventSourceView, "id" | "mailbox" | "conversation"> | null;
}

const ofRule = (r: RuleNow): ActivityPlace => ({ page: "rule", id: r.id });

// Whose each of these is, and where it is changed. What stops every rule that names it is one trouble of all of them.
const IN_THE_WAY: Record<RuleBlock["of"], (b: RuleBlock, r: RuleNow) => { group: string; place: ActivityPlace }> = {
  source: (b, r) => ({ group: `event_source:${b.id ?? r.id}`, place: b.id === null ? ofRule(r) : { page: "source", id: b.id } }),
  template: (b, r) => ({ group: `template:${b.id ?? r.id}`, place: b.id === null ? ofRule(r) : { page: "template", id: b.id } }),
  grant: (b, r) => ({ group: `grant:${b.id ?? r.id}:${b.words}`, place: b.id === null ? ofRule(r) : { page: "grant", id: b.id } }),
  limit: (b, r) => ({ group: `limit:${b.id ?? r.id}`, place: { page: "grant", id: b.id } }),
  policy: (b) => ({ group: `policy:${b.words}`, place: POLICY }),
  department: (_, r) => ({ group: `rule:${r.id}:department`, place: ofRule(r) }),
  reading: (_, r) => ({ group: `rule:${r.id}:reading`, place: ofRule(r) }),
  review: (_, r) => ({ group: `rule:${r.id}:review`, place: ofRule(r) }),
};

const ofBlock = (b: RuleBlock, r: RuleNow): Trouble => ({ ...PLAIN, ...IN_THE_WAY[b.of](b, r), name: r.name, code: `rule_${b.of}`, why: `Nothing starts now: ${b.words}.`, remedy: b.of === "limit" ? "wait" : "change" });

// Where its events come from is an account of somebody's: what stands in the way of that stands in the way of the rule.
function unheard({ source }: RuleNow): Trouble[] {
  if (source === null) return [];
  const place: ActivityPlace = { page: "source", id: source.id };
  const { mailbox: m, conversation: c } = source;
  if (m !== null) {
    const of = { ...PLAIN, group: `mailbox:${m.connectionId}`, name: m.mailbox };
    if (m.connectionState === "reauth_required") return [mailboxSignedOut(m.connectionId, m.mailbox)];
    if (m.connectionState === "disconnected") return [{ ...of, code: "mailbox_disconnected", why: "The mailbox was disconnected: nothing it receives is an event again.", remedy: "change", place }];
    return m.failures > 0 && m.lastError !== null ? [{ ...of, code: "mailbox_failing", why: m.lastError, since: m.lastSyncedAt, tries: m.failures, remedy: "wait", place }] : [];
  }
  if (c === null) return [];
  const of = { ...PLAIN, name: c.account };
  if (c.connectionState === "reauth_required") return [{ ...of, group: `connection:${c.connectionId}`, code: "sign_in_ended", why: NOBODY_THERE.message, remedy: "sign_in", place: CONNECTIONS }];
  if (c.connectionState === "ended") return [{ ...of, group: `ended:${c.connectionId}`, code: "account_removed", why: "The account was removed: nothing written there is an event again.", remedy: "change", place }];
  if (c.hearing.state === "off") return [{ ...of, group: `hearing:${c.connectionId}:off`, code: "reading_paused", why: "What is read of this account is paused, so nothing written there is an event.", remedy: "change", place: CONNECTIONS }];
  return c.lastError === null ? [] : [{ ...of, group: `conversation:${source.id}`, code: "conversation_failing", why: c.lastError, since: c.lookedAt, remedy: "wait", place }];
}

const mailboxSignedOut = (id: string, mailbox: string): Trouble => ({ ...PLAIN, group: `mailbox:${id}`, name: mailbox, code: "sign_in_ended", why: "Its sign-in ended there: nothing of it is read or sent.", remedy: "sign_in", place: CONNECTORS });

export function rulesOf(feature: "rules" | "reviews", rules: readonly RuleNow[], work: { atWork: boolean; lastAt: string | null } = { atWork: false, lastAt: null }): Standing {
  const enabled = rules.filter((r) => r.enabled);
  return {
    feature,
    state: rules.length === 0 ? "unset" : enabled.length === 0 ? "off" : "on",
    atWork: work.atWork,
    watched: enabled.length,
    lastAt: newest([work.lastAt, ...rules.map((r) => r.lastStartedAt)]),
    // They answer to what happens.
    nextAt: null,
    place: at("rule"),
    troubles: enabled.flatMap((r) => [...r.blocks.map((b) => ofBlock(b, r)), ...unheard(r)]),
  };
}

// ---- the Software Factory's pull requests ----------------------------------------------------------------------------------

export interface DeliveriesNow {
  // Whether it has an engineer who goes on (null: it was not set up yet).
  on: boolean | null;
  atWork: boolean;
  // The pull requests that are followed.
  followed: number;
  lastAt: string | null;
  nextAt: string | null;
  // Of those, the ones whose checks could not be read, and whether that passes by itself.
  unread: readonly { name: string; missionId: string; why: string; passes: boolean; since: string | null; dueAt: string | null }[];
  // What was written at a provider and nobody knows the fate of: looked for again by itself (`dueAt`), or a person's to settle.
  unsettled: readonly { name: string; missionId: string; why: string | null; since: string; dueAt: string | null }[];
}

export function deliveriesOf(d: DeliveriesNow): Standing {
  const unread = d.unread.map((p): Trouble => ({ ...PLAIN, group: `checks:${p.passes ? "wait" : "access"}:${p.why}`, name: p.name, code: "checks_unread", why: p.why, since: p.since, nextAt: p.passes ? p.dueAt : null, remedy: p.passes ? "wait" : "access", place: p.passes ? { page: "mission", id: p.missionId } : CONNECTORS }));
  return { feature: "deliveries", state: stateOf(d.on), atWork: d.atWork, watched: d.followed, lastAt: d.lastAt, nextAt: d.on === true ? d.nextAt : null, place: at("factory"), troubles: [...unread, ...d.unsettled.map((u) => unknownFate("step", u))] };
}

// ---- what is on its way out ------------------------------------------------------------------------------------------------

export interface SendingNow {
  // Something may go out: a mailbox, a Teams account or a destination that takes it. False: nothing does any more. Null: it
  // never did.
  on: boolean | null;
  atWork: boolean;
  onTheirWay: number;
  lastAt: string | null;
  nextAt: string | null;
  // The mailboxes and Teams accounts work is sent by, whose sign-in ended.
  signedOut: readonly { kind: "mailbox" | "account"; id: string; name: string }[];
  unsettled: readonly { kind: "mail" | "message" | "result"; name: string | null; missionId: string | null; why: string | null; since: string; dueAt: string | null }[];
}

const NOT_KNOWN = "It was handed over, and nobody knows whether it arrived.";
const SETTLED_AT: Record<"step" | "mail" | "message" | "result", (missionId: string | null) => ActivityPlace> = {
  step: (id) => ({ page: "mission", id }),
  mail: () => CONNECTORS,
  message: () => CONNECTIONS,
  result: () => at("needs_me"),
};

function unknownFate(kind: keyof typeof SETTLED_AT, u: { name: string | null; missionId: string | null; why: string | null; since: string; dueAt: string | null }): Trouble {
  const waits = u.dueAt !== null;
  const group = kind === "step" ? `unknown:step:${u.missionId ?? ""}` : `unknown:${kind}:${waits ? "wait" : "settle"}`;
  return { ...PLAIN, group, name: u.name, code: `${kind}_unknown`, why: kind === "step" ? (u.why ?? NOT_KNOWN) : NOT_KNOWN, since: u.since, nextAt: u.dueAt, remedy: waits ? "wait" : "settle", place: SETTLED_AT[kind](u.missionId) };
}

const senderSignedOut = (s: SendingNow["signedOut"][number]): Trouble =>
  s.kind === "mailbox" ? mailboxSignedOut(s.id, s.name) : { ...PLAIN, group: `connection:${s.id}`, name: s.name, code: "sign_in_ended", why: NOBODY_THERE.message, remedy: "sign_in", place: CONNECTIONS };

export const sendingOf = (s: SendingNow): Standing => ({
  feature: "sending",
  state: stateOf(s.on),
  atWork: s.atWork,
  watched: s.onTheirWay,
  lastAt: s.lastAt,
  // (The work of sending what was called off meanwhile comes up all the same, and finds nothing to send.)
  nextAt: s.onTheirWay > 0 ? s.nextAt : null,
  place: CONNECTORS,
  troubles: [...s.signedOut.map(senderSignedOut), ...s.unsettled.map((u) => unknownFate(u.kind, u))],
});

// ---- what Orbit Web gave up on ---------------------------------------------------------------------------------------------

// What each kind of its work is, when it stands still once it was given up. Null: the next of its kind begins anew by itself,
// or what it was for says that it failed.
export const GIVEN_UP: Readonly<Record<string, { feature: ActivityFeature | null; work: ActivityWork } | null>> = {
  "trigger.evaluate": { feature: "rules", work: "judge_event" },
  "trigger.dispatch": { feature: "rules", work: "start_rule" },
  "factory.approval.withdraw": { feature: "deliveries", work: "withdraw_approval" },
  "autonomy.approval.withdraw": { feature: null, work: "withdraw_approval" },
  "email.send": { feature: "sending", work: "send_mail" },
  "teams.send": { feature: "sending", work: "send_message" },
  "experience.unpublish": { feature: null, work: "withdraw_experience" },
  "objective.evaluate": { feature: null, work: "judge_objective" },
  "today.sync": null,
  "today.briefing": null,
  "teams.listen": null,
  "teams.look": null,
  "pull_review.prepare": null,
  "pull_review.check": null,
  "factory.checks": null,
  "factory.pull_request": null,
  "email.sync": null,
  "delivery.send": null,
  "records.publish": null,
  "experience.publish": null,
  "desk.publish": null,
  "office.delete": null,
  "maintenance.retention": null,
  "maintenance.audit-verify": null,
};

export interface GivenUp {
  again: RequeueDeadLetterRequest;
  // The job's kind, or who takes the event and which one it is.
  code: string;
  name: string | null;
  missionId: string | null;
  why: string | null;
  tries: number;
  since: string;
}

const NO_REASON = "It failed at every try.";

export function givenUpOf(all: readonly GivenUp[]): { feature: ActivityFeature | null; troubles: Trouble[] }[] {
  return all.flatMap((g) => {
    const known = g.again.kind === "delivery" ? { feature: null, work: "follow_up" as const } : (GIVEN_UP[g.code] ?? null);
    if (known === null) return [];
    const id = g.again.kind === "job" ? g.again.jobId : `${g.again.consumerId}:${g.again.eventId}`;
    const trouble: Trouble = { ...PLAIN, group: `given_up:${id}`, name: g.name, work: known.work, code: g.code, why: g.why ?? NO_REASON, since: g.since, tries: g.tries, remedy: "again", place: g.missionId === null ? null : { page: "mission", id: g.missionId }, again: g.again };
    return [{ feature: known.feature, troubles: [trouble] }];
  });
}
