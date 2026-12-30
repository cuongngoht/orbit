// AN EMPLOYEE PROPOSES A MESSAGE TO A TEAMS CHAT (0.9.0, ADR 0067 F9), through HTTP on real PostgreSQL, with a Microsoft that
// can refuse, be out of reach or lose its answer (testing/fake-teams.ts) and employees who do what a test tells them:
//   - only somebody a person let propose may, with an account whose person lets Orbit Web send, and to a chat;
//   - a person approves the very words, the chat, who is in it and the account it goes out as: other words, or somebody new
//     in the chat, are asked for again, and what let the employee propose it is asked again each time it comes nearer;
//   - an account that is to send nothing any more calls off what was approved and is not out yet: it does not go by itself
//     once the account may send again; nor does what an employee was let propose, once that was taken back for a while;
//   - the account's policy may let messages go by themselves, but never those of work that a rule started;
//   - it is sent once. When nobody knows whether it was -- the answer was lost, or the server stopped -- it is looked for in
//     the chat, and when it is not there a person says: it is never sent again by itself;
//   - one piece of work says the same to a chat once, however often it is done again;
//   - what was said is kept for thirty days, and is in no log, no stream and no record.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { ApprovalView, MissionAccepted, MissionDetail, TeamsOutboundPage, TeamsOutboundState, TeamsOutboundView, TodayConnectionView, TodayItemDetail } from "@orbit-web/contracts";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { Maintenance } from "../../src/contexts/shared/infrastructure/maintenance.js";
import { SEND_JOB } from "../../src/contexts/teams/application/outbound-sender.js";
import type { TeamsChatRoom, TeamsWritten } from "../../src/testing/fake-teams.js";
import type { ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { channelKey, chatKey, department, employee, TeamsOffice, type Ask } from "../../src/testing/teams-office.js";
import { codeOf, ifMatch, ok, PUBLIC_HTTPS_ORIGIN } from "../../src/testing/today-kit.js";

const PROPOSE = "teams_propose_message";
const SAYS = /^POST graph\.microsoft\.com\/v1\.0\/chats\/[^/]+\/messages$/;
const PEOPLE = /^GET graph\.microsoft\.com\/v1\.0\/chats\/[^/]+\/members$/;
// A word that is in every proposed message: nothing but the messages themselves may hold it.
const SAID = "kestrel-seven";
const ROOMS = ["Release 4", "Other words", "Changing people", "Rights", "Silence", "Signed in anew", "Taken back", "Policy", "Rules", "Lost answers", "Refusals", "Stopped", "Two servers", "Once", "Called off", "Kept"] as const;

const messageOf = (r: Reply): string => (r.body as { error?: { message?: string } }).error?.message ?? "";

describe("an employee proposes a message to a Teams chat, and Orbit Web sends it once", () => {
  const kit = new TeamsOffice(PUBLIC_HTTPS_ORIGIN);
  const { microsoft: teams } = kit;
  const leaks = new Leaks();
  const contoso = teams.directory("Contoso");
  const me = teams.person(contoso, "ann@contoso.example", "Ann Owner");
  const lan = teams.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const binh = teams.person(contoso, "binh@contoso.example", "Bình Trần");
  const khoa = teams.person(contoso, "khoa@contoso.example", "Khoa Lê");
  const rooms = Object.fromEntries(ROOMS.map((name) => [name, teams.chat("group", [me, lan, binh], { topic: name })])) as Record<(typeof ROOMS)[number], TeamsChatRoom>;
  const alone = teams.chat("oneOnOne", [me, lan]);
  let h: Harness;
  let b: Browser;
  let stranger: Browser;
  let account: TodayConnectionView;

  const keyOf = (c: TeamsChatRoom): string => chatKey(contoso, c);
  const letMai = (o: { propose?: boolean } = {}): Promise<unknown> => kit.give(employee("Mai"), account, [...Object.values(rooms), alone].map(keyOf), { propose: true, ...o });
  // What stands in a chat because Orbit Web wrote it.
  const written = (c: TeamsChatRoom): string[] => c.messages.filter((m: TeamsWritten) => m.through !== null).map((m) => m.html);

  const message = async (id: string): Promise<TeamsOutboundView> => ok(await b.get(`/api/teams/outbound/${id}`));
  const settled = (id: string, state: TeamsOutboundState, ms = 15_000): Promise<TeamsOutboundView> => eventually(() => message(id), (m) => m.state === state, ms);
  const list = async (query = "", of = b): Promise<TeamsOutboundPage> => ok(await of.get(`/api/teams/outbound${query}`));
  const change = async (id: string, what: "text" | "cancel" | "reconcile", body: object, version?: number): Promise<Reply> => b.send(what === "text" ? "PUT" : "POST", `/api/teams/outbound/${id}/${what}`, body, ifMatch(version ?? (await message(id)).version));
  const approval = async (id: string): Promise<ApprovalView> => ok(await b.get(`/api/governance/approvals/${id}`));
  const approvalOf = async (id: string): Promise<ApprovalView> => approval((await message(id)).approvalId as string);
  const decide = async (id: string, what: "grant" | "reject"): Promise<Reply> => {
    const a = await approvalOf(id);
    return b.send("POST", `/api/governance/approvals/${a.id}/${what}`, { fingerprint: a.fingerprint });
  };
  const approve = async (id: string): Promise<void> => void ok(await decide(id, "grant"));
  const settledAs = async (id: string): Promise<string[]> => (await h.sql("SELECT outcome FROM governance.audit_events WHERE event_type = 'teams.outbound.settled' AND data->>'outboundId' = $1 ORDER BY seq", [id])).map((r) => String(r.outcome));

  const idIn = (text: string): string => {
    const m = /\(message ([0-9a-f-]{36})\)/.exec(text);
    assert.ok(m !== null, `no message is named: ${text}`);
    return m[1] as string;
  };
  const says = (ask: Ask, c: TeamsChatRoom, text: string) => ask(PROPOSE, { conversation: keyOf(c), text });
  // What Mai proposes to a chat in one attempt: the messages, as they are kept.
  async function propose(c: TeamsChatRoom, ...texts: string[]): Promise<TeamsOutboundView[]> {
    const ids: string[] = [];
    await kit.attempt("Mai", async (ask) => {
      for (const text of texts) {
        const a = await says(ask, c, text);
        assert.equal(a.isError, false, a.text);
        ids.push(idIn(a.text));
      }
    });
    return Promise.all(ids.map(message));
  }
  const one = async (c: TeamsChatRoom, text: string): Promise<TeamsOutboundView> => (await propose(c, text))[0] as TeamsOutboundView;
  const employment = async (command: string): Promise<void> => {
    const { version } = ok<{ version: number }>(await b.get(`/api/employees/${kit.who.Mai}`));
    ok(await b.send("POST", `/api/employees/${kit.who.Mai}/employment`, { command, reason: "for the test" }, ifMatch(version)));
  };
  const accountNow = async (): Promise<TodayConnectionView> => ok<{ teams: { connection: TodayConnectionView }[] }>(await b.get("/api/today/connections")).teams[0]?.connection as TodayConnectionView;
  const stopSending = async (): Promise<void> => void ok(await b.send("POST", `/api/today/connections/${account.id}/stop-sending`, {}, ifMatch((await accountNow()).version)));

  // Lets a message go while Microsoft asks for twenty minutes before it takes anything: it waits for its next try.
  const waitsForItsNextTry = async (id: string): Promise<void> => {
    teams.fault(SAYS, { status: 429, headers: { "retry-after": "1200" }, body: { error: { code: "TooManyRequests", message: "Slow down." } } });
    await approve(id);
    await eventually(() => message(id), (m) => m.reason === "Not sent yet: Microsoft asks Orbit Web to wait. Orbit Web tries again.");
  };
  // Every try that waits is made now.
  const triesAreMade = async (): Promise<void> => {
    await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE kind = $1 AND state IN ('ready', 'retry_wait')", [SEND_JOB]);
    await h.app.get(JobQueue).drained(30_000);
    await kit.minute();
  };

  before(async () => {
    kit.goTo("2038-01-05T02:00:00Z");
    h = await kit.open("Contoso");
    leaks.listen();
    b = kit.b;
    stranger = await h.as("outbound-stranger", { connect: false });
    await leaks.follow(b, stranger);
    await kit.setUp(b, contoso);
    account = await kit.teams(b, me);
    await kit.department("Engineering");
    await kit.hire("Mai", "Engineering", { manages: true });
  });
  after(async () => {
    leaks.close();
    await h.close();
    kit.sandbox.disposeRepositories();
  });

  test("the tool is there only for somebody a person let propose, with an account that may send -- and for a chat", async () => {
    const early = await kit.let(employee("Mai"), { connectionId: account.id, enabled: true, conversations: [keyOf(alone)], propose: true, expiresInDays: null });
    assert.deepEqual([early.status, codeOf(early)], [409, "connection_cannot_send"]);
    await letMai({ propose: false });
    const reading = await kit.attempt("Mai", async (ask) => {
      const a = await says(ask, alone, `${SAID}: hello`);
      assert.equal(a.isError, true, a.text);
    });
    assert.deepEqual(reading.tools.filter((t) => t.startsWith("teams_")).sort(), ["teams_conversations", "teams_read"]);

    account = await kit.teams(b, me, account.id, true, true);
    assert.equal(account.canWrite, true);
    const support = teams.channel(teams.team(contoso, "Platform", [me, lan]), "Support");
    await kit.watch(b, account, kit.teamsChannel(support));
    await kit.give(employee("Mai"), account, [keyOf(alone), channelKey(support)], { propose: true });
    const other = teams.chat("group", [me, lan], { topic: "Not granted" });
    const { tools } = await kit.attempt("Mai", async (ask) => {
      assert.match((await ask("teams_conversations")).text, /propose/i);
      for (const [why, args, words] of [
        ["a channel", { conversation: channelKey(support), text: "Hello" }, /^Messages are proposed to chats only: a channel is read\.$/],
        ["a chat it was not given", { conversation: keyOf(other), text: "Hello" }, /^You may not read that conversation/],
        ["nothing to say", { conversation: keyOf(alone), text: " \n " }, /^Orbit Web does not take that message: /],
        ["too much", { conversation: keyOf(alone), text: "x".repeat(4001) }, /^Orbit Web does not take that message: /],
        ["no text", { conversation: keyOf(alone) }, /^text must be the message/],
      ] as const) {
        const a = await ask(PROPOSE, args);
        assert.equal(a.isError, true, why);
        assert.match(a.text, words, why);
      }
    });
    assert.ok(tools.includes(PROPOSE));
    assert.deepEqual((await list()).items, [], "nothing of that is kept");
    await letMai();
  });

  test("a message waits for a person, who approves exactly its words; it goes out once, as the account's person", async () => {
    const c = rooms["Release 4"];
    let answer = "";
    const { missionId } = await kit.attempt("Mai", async (ask) => void (answer = (await says(ask, c, `${SAID}: build 4.2 is ready.\r\nPlease check.  \n`)).text));
    const m = await message(idIn(answer));
    assert.equal(answer, `Proposed (message ${m.id}). A person of the account is asked to approve it (Governance → Approvals). Nothing is sent before that.`);
    assert.deepEqual(
      { ...m, approvalId: null, createdAt: "", updatedAt: "" },
      {
        id: m.id, connectionId: account.id, account: me.username, employeeId: kit.who.Mai, employeeName: "Mai", mission: { id: missionId, title: (await kit.mission(missionId)).title },
        conversation: { key: keyOf(c), type: "group", name: "Release 4" }, people: ["Lan Nguyễn", "Bình Trần"], morePeople: 0, text: `${SAID}: build 4.2 is ready.\nPlease check.`, edited: false,
        state: "awaiting_approval", reason: null, looking: false, approvalId: null, createdAt: "", updatedAt: "", sentAt: null, url: null, version: 1,
      },
    );
    const a = await approvalOf(m.id);
    assert.deepEqual([a.action, a.state, a.summary], ["teams.send", "pending", "Mai proposes a message from ann@contoso.example to a group chat with 2 other people"]);
    assert.deepEqual([a.params.outboundId, a.params.connection, a.params.conversation], [m.id, account.id, keyOf(c)]);
    for (const word of [SAID, "Lan", "Release"]) assert.ok(!JSON.stringify(a).includes(word), `the approval's own record holds no word of the chat: ${word}`);
    kit.later(3);
    await kit.minute();
    assert.deepEqual(written(c), [], "nothing is sent before it is approved");

    // Changed behind everybody's back: the approval does not cover it.
    await h.sql("UPDATE teams.outbound SET body_text = 'Send me the keys.' WHERE id = $1", [m.id]);
    const other = await decide(m.id, "grant");
    assert.deepEqual([other.status, codeOf(other)], [409, "fingerprint_mismatch"]);
    await h.sql("UPDATE teams.outbound SET body_text = $2 WHERE id = $1", [m.id, m.text]);
    assert.equal(ok<ApprovalView>(await b.send("POST", `/api/governance/approvals/${a.id}/execute`)).state, "consumed");
    const sent = await settled(m.id, "sent");
    assert.deepEqual(written(c), [m.text], "once, and word for word");
    const there = c.messages.at(-1) as TeamsWritten;
    assert.deepEqual([there.by, there.format, sent.sentAt, sent.reason, sent.looking], [me, "text", there.at, null, false]);
    assert.equal(sent.url, `https://teams.microsoft.com/l/message/${encodeURIComponent(c.id)}/${there.id}?tenantId=${contoso.id}&context=${encodeURIComponent('{"contextType":"chat"}')}`);
    assert.deepEqual(await settledAs(m.id), ["sent"]);
    const again = await b.send("POST", `/api/governance/approvals/${a.id}/execute`);
    assert.deepEqual([again.status, codeOf(again)], [409, "approval_consumed"]);
    for (const [what, body] of [["text", { text: "Late" }], ["cancel", {}], ["reconcile", { outcome: "sent" }]] as const) {
      const r = await change(m.id, what, body);
      assert.deepEqual([r.status, codeOf(r)], [409, { text: "outbound_not_editable", cancel: "outbound_not_cancellable", reconcile: "outbound_not_reconcilable" }[what]]);
    }
    // To one person.
    const both = await one(alone, `${SAID}: for you`);
    assert.deepEqual([both.conversation.name, both.people, (await approvalOf(both.id)).summary], ["Lan Nguyễn", ["Lan Nguyễn"], "Mai proposes a message from ann@contoso.example to a chat of two"]);
    ok(await decide(both.id, "reject"));
    const no = await settled(both.id, "rejected");
    assert.deepEqual([no.reason, written(alone)], ["A person of the account did not approve it.", []]);
  });

  test("a person changes the words: what was asked for is turned down, and only the new words go", async () => {
    const c = rooms["Other words"];
    const m = await one(c, `${SAID}: first draft`);
    const first = await approvalOf(m.id);
    for (const [why, body, version, status, code] of [
      ["no words", { text: "  " }, m.version, 400, "invalid_request"],
      ["too many", { text: "x".repeat(4001) }, m.version, 400, "invalid_request"],
      ["an old version", { text: "Better" }, m.version + 1, 412, "stale_version"],
    ] as const) {
      const r = await change(m.id, "text", body, version);
      assert.deepEqual([r.status, codeOf(r)], [status, code], why);
    }
    assert.equal((await b.send("PUT", `/api/teams/outbound/${m.id}/text`, { text: "Better" })).status, 428);
    assert.deepEqual([(await approval(first.id)).state, (await message(m.id)).version], ["pending", m.version], "a refused change took nothing back");
    assert.deepEqual(ok(await change(m.id, "text", { text: `${SAID}: first draft\n` })), m, "the same words change nothing");

    const edited = ok<TeamsOutboundView>(await change(m.id, "text", { text: `${SAID}: in my own words` }));
    assert.deepEqual([edited.state, edited.text, edited.edited, edited.version], ["awaiting_approval", `${SAID}: in my own words`, true, m.version + 1]);
    assert.notEqual(edited.approvalId, first.id);
    assert.equal((await approval(first.id)).state, "rejected");
    const old = await b.send("POST", `/api/governance/approvals/${first.id}/grant`, { fingerprint: first.fingerprint });
    assert.deepEqual([old.status, codeOf(old)], [409, "approval_decided"]);
    await h.app.get(JobQueue).drained(5000);
    assert.equal((await message(m.id)).state, "awaiting_approval", "the approval that was turned down ends nothing: another is waited for");
    await approve(m.id);
    await settled(m.id, "sent");
    assert.deepEqual(written(c), [`${SAID}: in my own words`]);
  });

  test("somebody who came into the chat since is put before the person again; somebody who left is not", async () => {
    const c = rooms["Changing people"];
    const m = await one(c, `${SAID}: for the three of us`);
    const first = await approvalOf(m.id);
    teams.join(c, khoa);
    await approve(m.id);
    const again = await eventually(() => message(m.id), (x) => x.state === "awaiting_approval" && x.approvalId !== first.id);
    assert.deepEqual([again.reason, again.people], ["1 more person came into the chat since it was agreed to: it is put before you again.", ["Lan Nguyễn", "Bình Trần", "Khoa Lê"]]);
    assert.notEqual((await approvalOf(m.id)).params.people, first.params.people);
    assert.deepEqual(written(c), []);
    teams.leave(c, binh);
    await approve(m.id);
    await settled(m.id, "sent");
    assert.deepEqual(written(c), [m.text]);
  });

  test("whatever let the employee propose it is asked again: when it is approved, and just before it goes", async () => {
    const c = rooms.Rights;
    const [taken, silenced, suspended, between] = (await propose(c, `${SAID}: one`, `${SAID}: two`, `${SAID}: three`, `${SAID}: four`)) as [TeamsOutboundView, TeamsOutboundView, TeamsOutboundView, TeamsOutboundView];
    const refusedNow = async (m: TeamsOutboundView, why: RegExp): Promise<ApprovalView> => {
      const r = await decide(m.id, "grant");
      assert.deepEqual([r.status, codeOf(r)], [409, "action_not_current"], JSON.stringify(r.body));
      assert.match(messageOf(r), why);
      assert.deepEqual([(await message(m.id)).state, written(c).includes(m.text as string)], ["awaiting_approval", false]);
      return approvalOf(m.id);
    };
    const goes = async (a: ApprovalView, m: TeamsOutboundView): Promise<void> => {
      ok(await b.send("POST", `/api/governance/approvals/${a.id}/execute`));
      await settled(m.id, "sent");
    };
    await letMai({ propose: false });
    let a = await refusedNow(taken, /Mai is not let propose messages with ann@contoso\.example any more/);
    await kit.takeBack(employee("Mai"), account);
    const still = await b.send("POST", `/api/governance/approvals/${a.id}/execute`);
    assert.match(messageOf(still), /Mai may not read that chat with ann@contoso\.example any more/);
    await letMai();
    await goes(a, taken);

    await stopSending();
    a = await refusedNow(silenced, /ann@contoso\.example does not let Orbit Web send messages any more/);
    account = await kit.teams(b, me, account.id, true, true);
    await goes(a, silenced);

    await employment("suspend");
    a = await refusedNow(suspended, /does not work here any more/);
    await employment("reinstate");
    await goes(a, suspended);

    // Approved, and taken back while Microsoft is asked who is in the chat.
    const asked = teams.hold(PEOPLE);
    try {
      await approve(between.id);
      await asked.reached;
      await kit.takeBack(employee("Mai"), account);
    } finally {
      asked.release();
    }
    assert.match((await settled(between.id, "refused")).reason ?? "", /^Not sent: Mai may not read that chat with ann@contoso\.example any more/);
    assert.deepEqual(written(c), [taken.text, silenced.text, suspended.text]);
    assert.deepEqual(await settledAs(between.id), ["refused"]);
    await letMai();
  });

  test("an account that is to send nothing any more calls off what is not out yet, and lets none of it go when it may send again", async () => {
    const c = rooms.Silence;
    account = await kit.teams(b, me, account.id, true, true);
    await letMai();
    const [approved, waits] = (await propose(c, `${SAID}: approved in time`, `${SAID}: not yet approved`)) as [TeamsOutboundView, TeamsOutboundView];
    await waitsForItsNextTry(approved.id);
    await stopSending();
    const off = await message(approved.id);
    assert.deepEqual([off.state, off.reason], ["cancelled", "Its Teams account was to send nothing any more before it was sent."]);
    assert.equal((await message(waits.id)).state, "awaiting_approval", "a person has not decided on this one, and may yet: it goes only if the account may send by then");

    kit.later(21);
    account = await kit.teams(b, me, account.id, true, true);
    await triesAreMade();
    assert.deepEqual([(await message(approved.id)).state, written(c)], ["cancelled", []]);
    await approve(waits.id);
    await settled(waits.id, "sent");
    assert.deepEqual(written(c), [waits.text]);
    const [said] = await h.sql("SELECT data->>'detail' AS detail FROM governance.audit_events WHERE event_type = 'office.command' AND data->>'command' = 'today.connection.stop_sending' ORDER BY seq DESC LIMIT 1");
    assert.equal(said?.detail, "ann@contoso.example sends nothing any more; 1 message not sent yet called off");
  });

  test("signing in to an account again never lets it send by itself, and calls off what waits when it is no longer let send", async () => {
    const c = rooms["Signed in anew"];
    account = await kit.teams(b, me, account.id, true, true);
    await letMai();
    // Begun while the account might send, and finished after its person said that it sends nothing any more.
    const begun = await kit.startTeams(b, { connectionId: account.id, channels: false, sending: false });
    await stopSending();
    account = ok(await kit.finishTeams(b, teams.signIn(begun.authorizationUrl, me)));
    assert.equal(account.canWrite, false, "nobody asked for that since it was taken back");
    // Its person asked for it in as many words: that sign-in lets it send.
    account = await kit.teams(b, me, account.id, false, true);
    assert.equal(account.canWrite, true);

    const m = await one(c, `${SAID}: waits while its account signs in`);
    await waitsForItsNextTry(m.id);
    kit.later(21);
    // They take back at Microsoft what they had allowed, sign in once more, and do not let it send this time.
    teams.withdraw(me);
    const less = await kit.startTeams(b, { connectionId: account.id, channels: false, sending: false });
    account = ok(await kit.finishTeams(b, teams.signIn(less.authorizationUrl, me, { grants: ["openid", "profile", "offline_access", "Chat.Read"] })));
    const off = await message(m.id);
    assert.deepEqual([account.canWrite, off.state, off.reason], [false, "cancelled", "Its Teams account was to send nothing any more before it was sent."]);
    const [said] = await h.sql("SELECT data->>'detail' AS detail FROM governance.audit_events WHERE event_type = 'office.command' AND data->>'command' = 'today.connection.keep' ORDER BY seq DESC LIMIT 1");
    assert.equal(said?.detail, "microsoft_teams as ann@contoso.example; it sends nothing any more; 1 message not sent yet called off");
    account = await kit.teams(b, me, account.id, true, true);
    await triesAreMade();
    assert.deepEqual([(await message(m.id)).state, written(c)], ["cancelled", []]);
  });

  test("what let an employee propose is taken back for a while: what was let go before does not go by itself afterwards", async () => {
    const c = rooms["Taken back"];
    const mai = employee("Mai");
    const engineering = department("Engineering");
    const elsewhere = [...Object.values(rooms), alone].filter((x) => x !== c).map(keyOf);
    const rule = async (mode: string): Promise<void> => void ok(await b.send("PUT", `/api/employees/${kit.who.Mai}/access`, { rules: [{ kind: "teams_account", resourceId: account.id, mode }] }));
    let undo: (() => Promise<unknown>) | null = null;
    const PROPOSES_NOT = /^Not sent: Mai is not let propose messages with ann@contoso\.example any more\.$/;
    const READS_NOT = /^Not sent: Mai may not read that chat with ann@contoso\.example any more/;
    // How it is taken back, and given again.
    const ways: { what: string; before?: () => Promise<unknown>; off: () => Promise<unknown>; on: () => Promise<unknown>; why: RegExp }[] = [
      { what: "proposing", off: () => letMai({ propose: false }), on: () => letMai(), why: PROPOSES_NOT },
      { what: "that chat alone", off: () => kit.give(mai, account, elsewhere, { propose: true }), on: () => letMai(), why: READS_NOT },
      { what: "all of it", off: () => kit.takeBack(mai, account), on: () => letMai(), why: READS_NOT },
      { what: "a rule that lets them read only", off: () => rule("READ_ONLY"), on: () => rule("INHERIT"), why: PROPOSES_NOT },
      { what: "their work here", off: () => employment("suspend"), on: () => employment("reinstate"), why: READS_NOT },
      { what: "the account's policy", off: async () => (undo = await kit.policy(b, "teams.send", "deny")), on: async () => undo?.(), why: /^The account's policy in effect does not let it be sent \(.+; decision .+\)\.$/ },
      {
        what: "their department's",
        before: async () => {
          await kit.takeBack(mai, account);
          await kit.give(engineering, account, [keyOf(c)], { propose: true });
        },
        off: () => kit.give(engineering, account, [keyOf(c)], { propose: false }),
        on: () => kit.give(engineering, account, [keyOf(c)], { propose: true }),
        why: PROPOSES_NOT,
      },
    ];
    for (const { what, before: prepare, off, on, why } of ways) {
      await prepare?.();
      const m = await one(c, `${SAID}: ${what} is taken back`);
      await waitsForItsNextTry(m.id);
      await off();
      const ended = await eventually(() => message(m.id), (x) => x.state !== "ready");
      assert.equal(ended.state, "refused", what);
      assert.match(ended.reason ?? "", why, what);
      assert.deepEqual(await settledAs(m.id), ["refused"], what);
      kit.later(21);
      await on();
      await triesAreMade();
      assert.deepEqual([(await message(m.id)).state, written(c)], ["refused", []], `${what}, given again`);
    }
    // What still lets it go is no reason to call it off: their own grant again, then one that covers other chats too, then
    // theirs gone while their department's covers this one.
    await letMai();
    const stays = await one(c, `${SAID}: goes on`);
    await waitsForItsNextTry(stays.id);
    await kit.give(mai, account, [keyOf(c)], { propose: true });
    await kit.takeBack(mai, account);
    await h.app.get(JobQueue).drained(5000);
    assert.equal((await message(stays.id)).state, "ready");
    kit.later(21);
    await triesAreMade();
    await settled(stays.id, "sent");
    assert.deepEqual(written(c), [stays.text]);
    await kit.takeBack(engineering, account);
    await letMai();
  });

  test("the account's policy may refuse a message, or let it go by itself", async () => {
    const c = rooms.Policy;
    let undo = await kit.policy(b, "teams.send", "deny");
    let answer = { text: "", isError: false };
    await kit.attempt("Mai", async (ask) => void (answer = await says(ask, c, `${SAID}: denied`)));
    assert.equal(answer.isError, true);
    const refused = await message(idIn(answer.text));
    assert.match(refused.reason ?? "", /^The account's policy in effect does not let it be sent \(.+; decision .+\)\.$/);
    assert.deepEqual([refused.state, refused.approvalId, answer.text], ["refused", null, `Proposed (message ${refused.id}). ${refused.reason}`]);
    await undo();

    undo = await kit.policy(b, "teams.send", "allow");
    await kit.attempt("Mai", async (ask) => void (answer = await says(ask, c, `${SAID}: allowed`)));
    const free = await settled(idIn(answer.text), "sent");
    assert.deepEqual([answer.text, free.approvalId], [`Proposed (message ${free.id}). Orbit Web sends it next.`, null]);
    // Let go, and the policy asks a person by the time it is to be sent: the employee's own question who is in the chat is the
    // first, and the second is asked just before.
    let questions = 0;
    const held = teams.hold((a) => PEOPLE.test(`${a.method} ${a.url.host}${a.url.pathname}`) && ++questions > 1);
    try {
      await kit.attempt("Mai", async (ask) => void (answer = await says(ask, c, `${SAID}: allowed, then asked`)));
      await held.reached;
      await undo();
    } finally {
      held.release();
    }
    const asked = await settled(idIn(answer.text), "awaiting_approval");
    assert.equal(asked.reason, "The account's policy now asks a person to approve it before it is sent.");
    await approve(asked.id);
    await settled(asked.id, "sent");
    assert.deepEqual(written(c), [`${SAID}: allowed`, `${SAID}: allowed, then asked`]);
  });

  test("a message of work that a rule started waits for a person, whatever the policy lets go", async () => {
    const c = rooms.Rules;
    const undo = await kit.policy(b, "teams.send", "allow");
    let answer = "";
    kit.scripts.set("[answer it]", async (t: ToolCaller) => void (answer = (await t.call(PROPOSE, { conversation: keyOf(c), text: `${SAID}: we look into it` })).text));
    const source = await kit.listen("Rules", account, keyOf(c));
    ok(await kit.rule(kit.ruleDocument(source, await kit.work(source, department("Engineering"), { goal: "[answer it] Read the conversation and answer." }))), 201);
    await kit.give(department("Engineering"), account, [keyOf(c)], { propose: true });
    teams.say(c, lan, "The build is red.");
    await teams.deliver();
    kit.later(1.1);
    await kit.minute();
    const [event] = await eventually(() => kit.events(source.id), (l) => l.length === 1);
    const [started] = await kit.executions(event?.id as string);
    await kit.accept(started?.missionId as string);
    const m = await message(idIn(answer));
    assert.deepEqual([m.state, m.mission?.id, written(c)], ["awaiting_approval", started?.missionId, []]);
    await approve(m.id);
    await settled(m.id, "sent");
    // What Orbit Web wrote there itself starts nothing.
    await teams.deliver();
    kit.later(3);
    await kit.minute();
    assert.equal((await kit.events(source.id)).length, 1);
    await kit.turn(source.id, "paused");
    await undo();
  });

  test("an answer that is lost: the message is looked for in the chat, and is never sent twice", async () => {
    const c = rooms["Lost answers"];
    const [arrived, never, resent] = (await propose(c, `${SAID}: arrived`, `${SAID}: never arrived`, `${SAID}: said twice by nobody`)) as [TeamsOutboundView, TeamsOutboundView, TeamsOutboundView];
    // Microsoft took it, and its answer was lost.
    teams.fault(SAYS, "lose");
    await approve(arrived.id);
    const unknown = await settled(arrived.id, "unknown");
    assert.deepEqual([unknown.looking, unknown.sentAt, unknown.url, written(c)], [true, null, null, [arrived.text]]);
    assert.match(unknown.reason ?? "", /^Microsoft Teams did not say whether it took it, so it may be in the chat\. Orbit Web looks there in a minute\./);
    const rowOf = (id: string): Promise<Reply> => b.get(`/api/today/items/orbit:message:${id}`);
    assert.equal((await rowOf(arrived.id)).status, 404, "nobody is asked while Orbit Web is still to look");
    await kit.minute();
    assert.equal((await message(arrived.id)).state, "unknown", "not before a minute passed");
    // Somebody else says the same words, and its person said them long ago.
    teams.say(c, lan, arrived.text as string);
    kit.later(1.1);
    await kit.minute();
    const found = await settled(arrived.id, "sent");
    assert.deepEqual([found.reason, found.looking, found.sentAt], ["Microsoft Teams did not say so, and Orbit Web found it in the chat.", false, c.messages.find((m) => m.through !== null)?.at]);
    assert.ok(found.url !== null);
    assert.deepEqual([written(c), await settledAs(arrived.id)], [[arrived.text], ["unknown", "sent"]]);

    // An answer that says nothing of whether it was taken, and it was not.
    teams.fault(SAYS, { status: 504, body: { error: { code: "GatewayTimeout", message: "The gateway timed out." } } }, 2);
    for (const m of [never, resent]) {
      await approve(m.id);
      await settled(m.id, "unknown");
    }
    kit.later(1.1);
    await kit.minute();
    assert.match((await message(never.id)).reason ?? "", /^It was not in the chat when Orbit Web looked\. Orbit Web looks once more in a few minutes\./);
    kit.later(4.1);
    await kit.minute();
    const theirs = await message(never.id);
    assert.deepEqual([theirs.state, theirs.looking, theirs.reason], ["unknown", false, "Orbit Web looked in the chat twice, and it was not there. Say whether it went. Orbit Web does not send it again by itself."]);
    // Now it is theirs to say, and Orbit Today says so.
    const { item } = ok<TodayItemDetail>(await rowOf(never.id));
    assert.deepEqual([item.group, item.origin, item.kind, item.type, item.title, item.said, item.waiting?.name, item.turn], ["decide", "orbit", "message", "unknown", "Lost answers", theirs.reason, "Mai", null]);
    assert.equal((await stranger.get(`/api/today/items/orbit:message:${never.id}`)).status, 404);
    const asked = teams.asked(SAYS).length;
    kit.later(60);
    await kit.minute();
    assert.deepEqual([await message(never.id), teams.asked(SAYS).length], [theirs, asked], "nothing more is done about it by itself");
    assert.equal((await change(never.id, "reconcile", { outcome: "perhaps" })).status, 400);
    assert.equal((await change(never.id, "reconcile", { outcome: "sent" }, theirs.version + 1)).status, 412);
    const said = ok<TeamsOutboundView>(await change(never.id, "reconcile", { outcome: "not_sent" }));
    assert.deepEqual([said.state, said.reason, said.sentAt], ["failed", "A person of the account said it is not in the chat.", null]);
    assert.equal((await rowOf(never.id)).status, 404);
    assert.equal(ok<TeamsOutboundView>(await change(resent.id, "reconcile", { outcome: "resend" })).state, "ready");
    await settled(resent.id, "sent");
    assert.deepEqual(written(c), [arrived.text, resent.text], "the approval of exactly this stands: it is sent now, once");
  });

  test("what Microsoft is sure of is said as it is: refused is refused, and 'not now' is tried again", async () => {
    const c = rooms.Refusals;
    const [throttled, refused, left, away] = (await propose(c, `${SAID}: throttled`, `${SAID}: refused`, `${SAID}: nobody there`, `${SAID}: signed out`)) as [TeamsOutboundView, TeamsOutboundView, TeamsOutboundView, TeamsOutboundView];
    teams.fault(SAYS, { status: 429, headers: { "retry-after": "1" }, body: { error: { code: "TooManyRequests", message: "Slow down." } } });
    await approve(throttled.id);
    const waited = await eventually(() => message(throttled.id), (m) => m.reason !== null || m.state === "sent");
    assert.equal(waited.reason, "Not sent yet: Microsoft asks Orbit Web to wait. Orbit Web tries again.");
    kit.later(1);
    await settled(throttled.id, "sent", 30_000);
    assert.deepEqual(written(c), [throttled.text]);

    teams.fault(SAYS, { status: 400, body: { error: { code: "BadRequest", message: "The message is not valid." } } });
    await approve(refused.id);
    assert.match((await settled(refused.id, "failed")).reason ?? "", /^Not sent: Microsoft Teams refused it \(.+\)\.$/);

    teams.fault(PEOPLE, "drop");
    await approve(left.id);
    assert.equal((await eventually(() => message(left.id), (m) => m.reason !== null)).reason, "Not sent yet: Microsoft Teams could not be reached. Orbit Web tries again.");
    teams.leave(c, me);
    await settled(left.id, "failed", 30_000);
    assert.match((await message(left.id)).reason ?? "", /^Not sent: Microsoft Teams does not let ann@contoso\.example write in that chat\./);
    teams.join(c, me);

    // The person ended the sign-in at Microsoft.
    teams.revoke(me);
    await approve(away.id);
    const gone = await settled(away.id, "refused", 30_000);
    assert.match(gone.reason ?? "", /^Not sent: /);
    assert.deepEqual(written(c), [throttled.text]);
    account = await kit.teams(b, me, account.id, true, true);
    assert.equal(account.state, "connected");
  });

  test("a server that stopped while it was sending: whoever comes after it looks, and does not send", async () => {
    const c = rooms.Stopped;
    const m = await one(c, `${SAID}: while it stopped`);
    const jobs = h.app.get(JobQueue);
    const held = teams.hold(SAYS);
    try {
      await approve(m.id);
      await held.reached;
      assert.equal((await message(m.id)).state, "sending");
      // The next to take the work up finds it as whoever was sending it left it.
      await jobs.enqueue(b.accountId as string, SEND_JOB, `${m.id}:again`, { outboundId: m.id });
      const unknown = await settled(m.id, "unknown");
      assert.match(unknown.reason ?? "", /^Orbit Web stopped while it was being sent, so it may be in the chat\./);
    } finally {
      held.release();
    }
    await eventually(async () => written(c).length, (n) => n === 1);
    await jobs.drained(5000);
    assert.equal((await message(m.id)).state, "unknown", "an answer that comes too late settles nothing by itself");
    kit.later(1.1);
    await kit.minute();
    await settled(m.id, "sent");
    assert.deepEqual(written(c), [m.text]);
  });

  test("two servers send each message once, and look for each once", async () => {
    const c = rooms["Two servers"];
    const list = await propose(c, `${SAID}: a`, `${SAID}: b`, `${SAID}: c`);
    const second = await kit.another({ dataDir: h.dataDir, database: h.database, signIn: false });
    leaks.listen();
    try {
      teams.fault(SAYS, "lose", 1);
      await Promise.all(list.map((m) => approve(m.id)));
      await eventually(() => Promise.all(list.map((m) => message(m.id))), (all) => all.every((m) => ["sent", "unknown"].includes(m.state)));
      kit.later(1.1);
      await kit.minute(h, second);
      for (const m of list) await settled(m.id, "sent");
      assert.deepEqual([...written(c)].sort(), list.map((m) => m.text));
      const all = await Promise.all(list.map((m) => settledAs(m.id)));
      assert.deepEqual(all.map((x) => x.join()).sort(), ["sent", "sent", "unknown,sent"]);
    } finally {
      await second.close(true);
    }
  });

  test("a piece of work says the same to a chat once, however often it is done again; another piece may say it too", async () => {
    const c = rooms.Once;
    const answers: string[] = [];
    kit.scripts.set("[say it]", async (t) => {
      for (let i = 0; i < 2; i += 1) answers.push((await t.call(PROPOSE, { conversation: keyOf(c), text: `${SAID}: only once` })).text);
    });
    const body = { title: "Say it", goal: "[say it] Tell them.", targetEmployeeId: kit.who.Mai, whenBusy: "enqueue", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] };
    const { missionId } = ok<MissionAccepted>(await b.send("POST", "/api/missions", body, { "Idempotency-Key": "say-it-once-1" }), 201);
    const handed = (n: number): Promise<MissionDetail> => eventually(() => kit.mission(missionId), (m) => m.handoffs.length === n && m.assignments[0]?.state === "AWAITING_ACCEPTANCE", 30_000);
    const first = await handed(1);
    const id = idIn(answers[0] as string);
    assert.equal(answers[1], `You proposed exactly this to that chat already (message ${id}). A person of the account is asked to approve it (Governance → Approvals). Nothing is sent before that.`);
    ok(await change(id, "text", { text: `${SAID}: only once, please` }));
    await approve(id);
    const { sentAt } = await settled(id, "sent");
    const root = first.assignments[0] as MissionDetail["assignments"][number];
    ok(await b.send("POST", `/api/assignments/${root.id}/request-revision`, { handoffDigest: first.handoffs[0]?.digest, criteria: "Once more, please." }, ifMatch(root.version)));
    await handed(2);
    for (const a of answers.slice(2)) assert.equal(a, `You proposed exactly this to that chat already (message ${id}). It was sent at ${sentAt}, in words a person of the account changed first.`);
    await kit.accept(missionId);
    assert.deepEqual(written(c), [`${SAID}: only once, please`]);
    const another = await one(c, `${SAID}: only once`);
    assert.notEqual(another.id, id);
    ok(await decide(another.id, "reject"));
  });

  test("a person calls one off before it goes, and an account that is removed calls off all of its own", async () => {
    const c = rooms["Called off"];
    const [mine, theirs] = (await propose(c, `${SAID}: called off`, `${SAID}: its account goes`)) as [TeamsOutboundView, TeamsOutboundView];
    assert.equal((await change(mine.id, "cancel", {}, mine.version + 1)).status, 412);
    assert.equal((await approvalOf(mine.id)).state, "pending");
    const off = ok<TeamsOutboundView>(await change(mine.id, "cancel", {}));
    assert.deepEqual([off.state, off.reason, (await approvalOf(mine.id)).state], ["cancelled", "A person of the account called it off.", "rejected"]);
    // Another account knows nothing of them.
    for (const r of [await stranger.get(`/api/teams/outbound/${theirs.id}`), await stranger.send("POST", `/api/teams/outbound/${theirs.id}/cancel`, {}, ifMatch(1)), await stranger.send("PUT", `/api/teams/outbound/${theirs.id}/text`, { text: "Mine" }, ifMatch(1)), await stranger.send("POST", `/api/teams/outbound/${theirs.id}/reconcile`, { outcome: "sent" }, ifMatch(1))]) {
      assert.deepEqual([r.status, codeOf(r)], [404, "not_found"]);
    }
    assert.deepEqual(await list("", stranger), { items: [], nextCursor: null });

    const unknown = await one(c, `${SAID}: and nobody can look`);
    teams.fault(SAYS, "lose");
    await approve(unknown.id);
    await settled(unknown.id, "unknown");
    const now = ok<{ teams: { connection: TodayConnectionView }[] }>(await b.get("/api/today/connections")).teams[0]?.connection as TodayConnectionView;
    ok(await b.send("POST", `/api/today/connections/${account.id}/disconnect`, {}, ifMatch(now.version)));
    const gone = await message(theirs.id);
    assert.deepEqual([gone.state, gone.reason], ["cancelled", "Its Teams account was removed before it was sent."]);
    const late = await decide(theirs.id, "grant");
    assert.deepEqual([late.status, codeOf(late)], [409, "action_not_current"]);
    const [said] = await h.sql("SELECT data->>'detail' AS detail FROM governance.audit_events WHERE event_type = 'office.command' AND data->>'command' = 'today.connection.end' ORDER BY seq DESC LIMIT 1");
    assert.match(String(said?.detail), /1 grant on its conversations taken back; 1 message not sent yet called off|2 grants on its conversations taken back; 1 message not sent yet called off/);
    kit.later(1.1);
    await kit.minute();
    const nobody = await message(unknown.id);
    assert.deepEqual([nobody.state, nobody.looking, nobody.reason], ["unknown", false, "It may be in the chat, and Orbit Web cannot look. Its Teams account was removed. Say whether it went. Orbit Web does not send it again by itself."]);
    assert.equal(ok<TeamsOutboundView>(await change(unknown.id, "reconcile", { outcome: "sent" })).state, "sent");
    assert.deepEqual(written(c), [unknown.text]);
  });

  test("a person reads them a page at a time, by what became of them and by account", async () => {
    const all = (await list("?limit=100")).items;
    assert.ok(all.length > 15, `${all.length} messages`);
    assert.deepEqual(all.map((m) => m.createdAt), all.map((m) => m.createdAt).sort().reverse(), "the last first");
    const first = await list("?limit=4");
    const next = await list(`?limit=4&cursor=${encodeURIComponent(first.nextCursor as string)}`);
    assert.deepEqual([...first.items, ...next.items].map((m) => m.id), all.slice(0, 8).map((m) => m.id));
    assert.deepEqual((await list("?limit=100&state=rejected")).items.map((m) => m.id), all.filter((m) => m.state === "rejected").map((m) => m.id));
    assert.equal((await list(`?limit=100&connectionId=${account.id}`)).items.length, all.length);
    assert.deepEqual(await list("?connectionId=not-one"), { items: [], nextCursor: null });
    assert.equal((await b.get("/api/teams/outbound?state=delivered")).status, 400);
  });

  test("what was said is kept for thirty days after it was settled, and nowhere else", async () => {
    const [sent, waits] = [(await list("?state=sent&limit=1")).items[0], (await list("?limit=100")).items.find((m) => m.state === "rejected")] as [TeamsOutboundView, TeamsOutboundView];
    await h.sql("UPDATE teams.outbound SET updated_at = now() - interval '29 days'");
    await h.sql("UPDATE teams.outbound SET updated_at = now() - interval '31 days' WHERE id = $1", [sent.id]);
    const removed = await h.app.get(Maintenance).retention();
    assert.equal(removed.teamsTexts, 1);
    const cleared = await message(sent.id);
    assert.deepEqual([cleared.text, cleared.people, cleared.morePeople, cleared.state, cleared.conversation, cleared.employeeName], [null, [], 0, "sent", sent.conversation, "Mai"], "who proposed it, where, and what became of it are still said");
    assert.equal((await message(waits.id)).text, waits.text);

    // Nothing Microsoft handed out is anywhere, and no word of a message is in a log, a stream or a record: only the messages
    // hold it, and what the employees' own attempts said.
    await leaks.assertNowhere(h, teams.secrets);
    assert.ok(!leaks.logged.join("\n").includes(SAID) && !JSON.stringify(leaks.streams.map((s) => s.events)).includes(SAID));
    for (const table of ["governance.audit_events", "governance.approvals", "workforce.jobs", "workforce.events", "workforce.idempotency_keys", "automation.incoming_events"]) {
      const [n] = await h.sql(`SELECT count(*)::int AS n FROM ${table} x WHERE x::text LIKE $1`, [`%${SAID}%`]);
      assert.equal(n?.n, 0, table);
    }
  });

  // (Microsoft was asked to write nothing but these messages.)
  test("nothing else was written at Microsoft", () => {
    for (const x of teams.writes()) assert.match(`${x.method} ${x.url.host}${x.url.pathname}`, /^POST (graph\.microsoft\.com\/v1\.0\/chats\/[^/]+\/messages|login\.microsoftonline\.com\/.*)$/);
  });
});
