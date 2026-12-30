import assert from "node:assert/strict";
import { test } from "node:test";
import type { CeoDayBlock, SourceConversationView, SourceMailboxView } from "@orbit-web/contracts";
import { briefingsOf, deliveriesOf, featureOf, givenUpOf, hearingTroubles, plansOf, readingOf, remindersOf, rulesOf, sendingOf, type Connected, type DeliveriesNow, type PlansNow, type ReadingNow, type RuleNow, type SendingNow, type Watched } from "./standing.js";
import { troublesOf } from "./troubles.js";

const NOW = Date.parse("2026-12-26T08:00:00.000Z");
const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();

const connected = (o: Partial<Connected> = {}): Connected => ({ id: "c1", login: "octo", state: "connected", checkedAt: at(-60), trouble: null, waitUntil: null, ...o });
const source = (o: Partial<Watched> = {}): Watched => ({ id: "s1", connectionId: "c1", name: "octo/one", nextSyncAt: at(10), lastSuccessAt: at(-20), failures: 0, trouble: null, standing: "updated", ...o });
const reading = (o: Partial<ReadingNow> = {}) => readingOf("reading", { on: true, atWork: false, connections: [connected()], sources: [source()], now: at(0), ...o });

test("what is read is on while something is watched and what is due is looked for", () => {
  assert.deepEqual(reading(), { feature: "reading", state: "on", atWork: false, watched: 1, lastAt: at(-20), nextAt: at(10), place: { page: "connections", id: null }, troubles: [] });
  assert.equal(reading({ sources: [] }).state, "unset");
  const off = reading({ on: false, sources: [source({ standing: "failing", trouble: { code: "provider_unavailable", message: "GitHub did not answer." } })] });
  assert.deepEqual([off.state, off.nextAt, off.troubles, off.lastAt], ["off", null, [], at(-20)], "nothing is due, nothing stands in the way, and what it did is still said");
  const paused = reading({ sources: [source({ standing: "paused" })] });
  assert.deepEqual([paused.state, paused.watched, paused.nextAt], ["off", 0, null]);
  assert.deepEqual([off.place.page, paused.place.page, reading({ on: false, sources: [] }).place.page], ["today_settings", "connections", "connections"], "where the switch is that somebody turned");
});

test("late is what has been due for minutes and is not being done", () => {
  const due = (minutes: number, o: Partial<ReadingNow> = {}) => featureOf(reading({ sources: [source({ nextSyncAt: at(minutes) })], ...o }), NOW).lateMinutes;
  assert.deepEqual([due(10), due(0), due(-4), due(-5), due(-90)], [0, 0, 0, 5, 90], "a round begins once a minute");
  assert.equal(due(-90, { atWork: true }), 0);
});

test("a sign-in that ended is told once, whatever it is needed for, and what it reads is not told beside it", () => {
  const sources = [source({ standing: "signed_out" }), source({ id: "s2", name: "octo/two", standing: "signed_out" }), source({ id: "s3", name: "octo/three", connectionId: "c2", standing: "updated", nextSyncAt: at(3) })];
  const s = reading({ connections: [connected({ state: "reauth_required", trouble: { code: "sign_in_ended", message: "GitHub does not know this sign-in any more." } }), connected({ id: "c2", login: "mona" })], sources });
  assert.deepEqual(s.troubles.map((t) => [t.group, t.name, t.remedy, t.why, t.place?.page]), [["connection:c1", "octo", "sign_in", "GitHub does not know this sign-in any more.", "connections"]]);
  assert.equal(s.nextAt, at(3), "nothing of it is due before somebody signs in");
  const nobodys = reading({ connections: [connected(), connected({ id: "c9", state: "reauth_required" })] });
  assert.deepEqual(nobodys.troubles, [], "a sign-in nothing is read with keeps nothing from being done");
});

test("a provider that asks to be left alone is told once, and what waits for it is no fault of its own", () => {
  const failing = { standing: "failing", failures: 2, trouble: { code: "rate_limited", message: "GitHub asks to wait before the next request." } } as const;
  const s = reading({
    connections: [connected({ waitUntil: at(30) })],
    sources: [source({ ...failing, nextSyncAt: at(1) }), source({ id: "s2", name: "octo/two", standing: "late", nextSyncAt: at(-40) }), source({ id: "s3", name: "octo/gone", standing: "access_lost", nextSyncAt: null, trouble: { code: "not_found", message: "GitHub shows it to octo no more." } })],
  });
  assert.deepEqual(s.troubles.map((t) => [t.group, t.remedy, t.name, t.nextAt]), [["wait:c1", "wait", "octo", at(30)], ["source:c1:access:not_found", "access", "octo/gone", null]]);
  assert.equal(s.nextAt, at(30), "nothing of it goes out before then");
  assert.equal(featureOf(s, NOW).lateMinutes, 0, "so it is not late");
  const over = reading({ connections: [connected({ waitUntil: at(-1) })], sources: [source({ ...failing })] });
  assert.deepEqual(over.troubles.map((t) => [t.group, t.tries, t.nextAt]), [["source:c1:wait:rate_limited", 2, at(10)]], "the pause is over: it is the source's own again");
});

test("what cannot be read any more, and what another account chose, wait for a person", () => {
  const s = reading({ sources: [source({ standing: "access_lost" }), source({ id: "s2", name: "octo/two", standing: "unconfirmed" })] });
  assert.deepEqual(s.troubles.map((t) => [t.name, t.remedy, t.code, t.nextAt]), [["octo/one", "access", "access_lost", null], ["octo/two", "confirm", "unconfirmed", null]]);
});

test("Microsoft that cannot call is one trouble of every account, and one that stopped telling is that account's", () => {
  const two = [connected({ id: "t1", login: "ann@acme.example" }), connected({ id: "t2", login: "ann@globex.example" })];
  const hearing = (a: "told" | "starting" | "failing" | "unreachable" | "off", b = a) => new Map([["t1", { state: a, lastAt: at(-90), trouble: a === "failing" ? { code: "refused", message: "Microsoft did not renew it." } : null }], ["t2", { state: b, lastAt: null, trouble: null }]] as const);
  const told = troublesOf([{ feature: "teams", troubles: hearingTroubles(two, hearing("unreachable")) }]);
  assert.deepEqual(told.map((t) => [t.key, t.names, t.remedy]), [["hearing:unreachable", ["ann@acme.example", "ann@globex.example"], "change"]]);
  assert.deepEqual(hearingTroubles(two, hearing("failing", "told")).map((t) => [t.group, t.why, t.since, t.remedy]), [["hearing:t1:refused", "Microsoft did not renew it.", at(-90), "wait"]]);
  for (const state of ["told", "starting", "off"] as const) assert.deepEqual(hearingTroubles(two, hearing(state)), [], state);
  assert.deepEqual(hearingTroubles([connected({ id: "t1", state: "reauth_required" })], hearing("failing")), [], "its sign-in ended: that is what is told of it");
});

test("the briefing is off or not begun as its person chose, and is due only while it is on", () => {
  assert.deepEqual([briefingsOf({ on: null, lastAt: null, nextAt: null }).state, briefingsOf({ on: false, lastAt: at(-60), nextAt: at(60) }).state, briefingsOf({ on: true, lastAt: null, nextAt: at(60) }).state], ["unset", "off", "on"]);
  const off = briefingsOf({ on: false, lastAt: at(-60), nextAt: at(60) });
  assert.deepEqual([off.lastAt, off.nextAt], [at(-60), null]);
});

test("what a person asked to be reminded of comes although they switched the others off", () => {
  const r = { on: false, listens: false, scheduled: 1, lastAt: null, nextAt: at(330) };
  assert.deepEqual([remindersOf(r).state, remindersOf(r).nextAt, remindersOf(r).watched], ["off", at(330), 1]);
  assert.equal(remindersOf({ ...r, on: null, scheduled: 0 }).state, "unset");
  assert.equal(remindersOf({ ...r, on: null, scheduled: 0, listens: true }).state, "on", "they are told of what is written to them");
});

test("of the CEO's plan only what its owner can change is told, and a failed one can be asked for again", () => {
  const plans = (o: Partial<PlansNow> = {}) => plansOf({ on: true, atWork: false, blocked: null, failed: null, lastAt: null, nextAt: at(5), ...o });
  const blocked = (code: CeoDayBlock) => plans({ blocked: { code, message: "Why." } }).troubles.map((t) => [t.code, t.remedy, t.place?.page]);
  assert.deepEqual(blocked("no_ceo"), [["no_ceo", "change", "ceo_settings"]]);
  assert.deepEqual(blocked("policy"), [["policy", "change", "policy"]]);
  assert.deepEqual(blocked("briefing_off"), [["briefing_off", "change", "today_settings"]], "a plan is made from the briefing: with that one off none ever comes");
  for (const code of ["nothing_to_do", "no_briefing", "day_over", "budget_used", "off"] as const) assert.deepEqual(blocked(code), [], code);
  const failed = { code: "unusable", message: "It had no summary.", at: at(-10) };
  assert.deepEqual(plans({ failed }).troubles.map((t) => [t.code, t.remedy, t.place?.page, t.since]), [["unusable", "again", "today", at(-10)]]);
  assert.deepEqual(plans({ failed, blocked: { code: "no_ceo", message: "Nobody is the CEO." } }).troubles.map((t) => t.code), ["no_ceo"], "what keeps the next one from being made comes first");
  assert.deepEqual([plans({ on: false, failed }).troubles, plans({ on: false }).nextAt, plans({ on: null }).state], [[], null, "unset"]);
});

// ---- rules -----------------------------------------------------------------------------------------------------------------

const rule = (o: Partial<RuleNow> = {}): RuleNow => ({ id: "r1", name: "Triage", enabled: true, lastStartedAt: null, blocks: [], source: null, ...o });
const mailbox = (o: Partial<SourceMailboxView> = {}): SourceMailboxView => ({ connectionId: "m1", provider: "microsoft", mailbox: "help@acme.example", connectionState: "connected", folderId: "f", folderName: "Inbox", lastSyncedAt: at(-3), failures: 0, lastError: null, resyncs: 0, passedOver: 0, lastPassedOver: null, ...o });
const conversation = (o: Partial<SourceConversationView> = {}): SourceConversationView => ({ key: "teams:chat:x:19", type: "group", name: "Release 4", connectionId: "t1", account: "ann@acme.example", connectionState: "connected", hearing: { state: "told", lastAt: at(-1), trouble: null }, lookedAt: at(-1), lastError: null, ...o });

test("what stops every rule that names it is one trouble of all of them; a rule nobody enabled is in nobody's way", () => {
  const revoked = { of: "grant", id: "g1", words: "the automation grant is revoked" } as const;
  const s = rulesOf("rules", [rule({ blocks: [revoked] }), rule({ id: "r2", name: "Escalate", blocks: [revoked], lastStartedAt: at(-600) }), rule({ id: "r3", name: "Old", enabled: false, blocks: [revoked] })]);
  assert.deepEqual([s.state, s.watched, s.lastAt, s.nextAt], ["on", 2, at(-600), null]);
  const [one, ...more] = troublesOf([s]);
  assert.deepEqual([more.length, one?.names, one?.why, one?.remedy, one?.place], [0, ["Escalate", "Triage"], "Nothing starts now: the automation grant is revoked.", "change", { page: "grant", id: "g1" }]);
  assert.deepEqual([rulesOf("rules", []).state, rulesOf("rules", [rule({ enabled: false })]).state], ["unset", "off"]);
});

test("a limit that is reached passes by itself, and whatever else is in a rule's way is put right where it is set", () => {
  const troubles = rulesOf("reviews", [
    rule({
      blocks: [
        { of: "limit", id: "g1", words: "its limit of 2 missions an hour is reached" },
        { of: "source", id: null, words: "the event source is not this account's" },
        { of: "source", id: "s1", words: "the event source is paused" },
        { of: "template", id: "t1", words: "the mission template is retired" },
        { of: "department", id: null, words: "it goes to the CEO" },
        { of: "policy", id: null, words: "the account's policy does not allow automation.execute" },
      ],
    }),
  ]).troubles;
  assert.deepEqual(troubles.map((t) => [t.code, t.remedy, t.place?.page, t.place?.id]), [
    ["rule_limit", "wait", "grant", "g1"],
    ["rule_source", "change", "rule", "r1"],
    ["rule_source", "change", "source", "s1"],
    ["rule_template", "change", "template", "t1"],
    ["rule_department", "change", "rule", "r1"],
    ["rule_policy", "change", "policy", null],
  ]);
});

test("where a rule's events come from stands in its way when it is silent", () => {
  const of = (source: RuleNow["source"]) => rulesOf("rules", [rule({ source })]).troubles.map((t) => [t.group, t.remedy, t.place?.page]);
  const mail = (o: Partial<SourceMailboxView>) => of({ id: "s1", mailbox: mailbox(o), conversation: null });
  assert.deepEqual(mail({}), []);
  assert.deepEqual(mail({ connectionState: "reauth_required" }), [["mailbox:m1", "sign_in", "connectors"]]);
  assert.deepEqual(mail({ connectionState: "disconnected" }), [["mailbox:m1", "change", "source"]]);
  assert.deepEqual(mail({ failures: 3, lastError: "Outlook did not answer." }), [["mailbox:m1", "wait", "source"]]);
  const talk = (o: Partial<SourceConversationView>) => of({ id: "s1", mailbox: null, conversation: conversation(o) });
  assert.deepEqual(talk({}), []);
  assert.deepEqual(talk({ connectionState: "reauth_required" }), [["connection:t1", "sign_in", "connections"]]);
  assert.deepEqual(talk({ connectionState: "ended" }), [["ended:t1", "change", "source"]]);
  assert.deepEqual(talk({ hearing: { state: "off", lastAt: null, trouble: null } }), [["hearing:t1:off", "change", "connections"]]);
  assert.deepEqual(talk({ lastError: "Teams did not answer." }), [["conversation:s1", "wait", "source"]]);
});

test("an account that signed out is one trouble of what is read with it, of the rules it feeds and of what it sends", () => {
  const account = connected({ id: "t1", login: "ann@acme.example", state: "reauth_required" });
  const told = troublesOf([
    readingOf("teams", { on: true, atWork: false, connections: [account], sources: [source({ connectionId: "t1", name: "Conversations", standing: "signed_out" })], now: at(0) }),
    rulesOf("rules", [rule({ source: { id: "s1", mailbox: null, conversation: conversation({ connectionState: "reauth_required" }) } }), rule({ id: "r2", source: { id: "s2", mailbox: mailbox({ connectionState: "reauth_required" }), conversation: null } })]),
    sendingOf(sending({ signedOut: [{ kind: "account", id: "t1", name: "ann@acme.example" }, { kind: "mailbox", id: "m1", name: "help@acme.example" }] })),
  ]);
  assert.deepEqual(told.map((t) => [t.key, t.features, t.names]).sort(), [["connection:t1", ["teams", "rules", "sending"], ["ann@acme.example"]], ["mailbox:m1", ["rules", "sending"], ["help@acme.example"]]]);
});

// ---- what goes out ------------------------------------------------------------------------------------------------------------

const deliveries = (o: Partial<DeliveriesNow> = {}): DeliveriesNow => ({ on: true, atWork: false, followed: 0, lastAt: null, nextAt: null, unread: [], unsettled: [], ...o });
const sending = (o: Partial<SendingNow> = {}): SendingNow => ({ on: true, atWork: false, onTheirWay: 0, lastAt: null, nextAt: null, signedOut: [], unsettled: [], ...o });

test("checks that could not be read are Orbit Web's to read again, or a matter of access", () => {
  const pull = (name: string, o: object) => ({ name, missionId: "m1", why: "GitHub did not answer.", passes: true, since: at(-10), dueAt: at(2), ...o });
  const s = deliveriesOf(deliveries({ followed: 3, nextAt: at(2), unread: [pull("acme/tools #4", {}), pull("acme/tools #5", { dueAt: at(9) }), pull("acme/tools #6", { why: "The installation may not read it.", passes: false })] }));
  assert.deepEqual(troublesOf([s]).map((t) => [t.names, t.remedy, t.nextAt, t.place?.page]), [[["acme/tools #6"], "access", null, "connectors"], [["acme/tools #4", "acme/tools #5"], "wait", at(2), "mission"]]);
  assert.deepEqual([s.watched, s.nextAt, deliveriesOf(deliveries({ on: false, nextAt: at(2) })).nextAt, deliveriesOf(deliveries({ on: null })).state], [3, at(2), null, "unset"]);
});

test("what was written there and nobody knows the fate of is looked for, or a person settles it where it is", () => {
  const step = (dueAt: string | null) => troublesOf([deliveriesOf(deliveries({ unsettled: [{ name: "acme/tools", missionId: "m1", why: null, since: at(-30), dueAt }] }))]).map((t) => [t.remedy, t.nextAt, t.place]);
  assert.deepEqual(step(at(1)), [["wait", at(1), { page: "mission", id: "m1" }]]);
  assert.deepEqual(step(null), [["settle", null, { page: "mission", id: "m1" }]]);
  const gone = (kind: "mail" | "message" | "result", dueAt: string | null = null) => sendingOf(sending({ unsettled: [{ kind, name: "Release 4", missionId: "m1", why: null, since: at(-30), dueAt }] })).troubles.map((t) => [t.group, t.remedy, t.place?.page]);
  assert.deepEqual([gone("mail"), gone("message"), gone("message", at(1)), gone("result")], [[["unknown:mail:settle", "settle", "connectors"]], [["unknown:message:settle", "settle", "connections"]], [["unknown:message:wait", "wait", "connections"]], [["unknown:result:settle", "settle", "needs_me"]]]);
  assert.deepEqual([sendingOf(sending({ on: null })).state, sendingOf(sending({ on: false })).state], ["unset", "off"], "there never was a place that sends, or there is none any more");
  assert.deepEqual([sendingOf(sending({ onTheirWay: 1, nextAt: at(20) })).nextAt, sendingOf(sending({ nextAt: at(20) })).nextAt], [at(20), null], "nothing is on its way, so nothing goes next");
});

// ---- given up -------------------------------------------------------------------------------------------------------------------

test("what was given up is told when nothing else begins it anew, and says how it is asked for again", () => {
  const job = (code: string) => givenUpOf([{ again: { kind: "job", jobId: "j1" }, code, name: "Triage", missionId: null, why: null, tries: 8, since: at(-5) }]);
  const [dispatch] = job("trigger.dispatch");
  assert.equal(dispatch?.feature, "rules");
  assert.deepEqual(dispatch?.troubles.map((t) => [t.work, t.remedy, t.why, t.tries, t.place, t.again]), [["start_rule", "again", "It failed at every try.", 8, null, { kind: "job", jobId: "j1" }]]);
  for (const code of ["today.sync", "factory.checks", "delivery.send", "a kind nobody knows"]) assert.deepEqual(job(code), [], code);
  const event = { kind: "delivery", consumerId: "records.accepted", eventId: "e1" } as const;
  const [follow] = givenUpOf([{ again: event, code: "records.accepted:MissionAccepted", name: "Release 4", missionId: "m1", why: "The disk was full.", tries: 8, since: at(-5) }]);
  assert.deepEqual([follow?.feature, follow?.troubles[0]?.work, follow?.troubles[0]?.place, follow?.troubles[0]?.again], [null, "follow_up", { page: "mission", id: "m1" }, event]);
});
