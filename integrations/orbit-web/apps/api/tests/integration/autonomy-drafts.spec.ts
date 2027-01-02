// WHAT AN EMPLOYEE IS TO LOOK AFTER, IN SOMEBODY'S OWN WORDS (0.9.1, ADR 0069), on the whole application and PostgreSQL, with the
// scripted CLI the CEO's answers are tested with (what it says is what real models said of the same words, or worse):
//   - Vietnamese and English words become a draft of what they say, in names that are looked up here: what is not certain is
//     asked, what cannot be is said, and nothing takes the place of what was named;
//   - a draft does nothing. It is kept and switched on by the same requests a form is, and a change of what is there shows what
//     would change -- it switches nothing on, and no words get round a yes or an approval;
//   - with no AI, with one that fails or talks nonsense, or with Orbit Web stopped in between, it says so, and everything can be
//     set up by hand;
//   - it waits for none of its employee's work, and holds none of it up;
//   - a password in somebody's words goes nowhere.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources,
  usualResponsibility,
  type EmployeeDetail,
  type EventSourceWithSecret,
  type ResponsibilityDocument,
  type ResponsibilityDraftList,
  type ResponsibilityDraftResult,
  type ResponsibilityDraftView,
  type ResponsibilityView,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { AutonomyOffice, aDraft, fresh } from "../../src/testing/autonomy-office.js";
import { HCM } from "../../src/testing/acceptance-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import { eventually, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { ofIssue } from "../../src/testing/provider-events.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const VIETNAMESE = "Mỗi ngày từ 8 giờ sáng đến 5 giờ chiều, cứ 30 phút kiểm tra các bug được giao cho tôi trên Azure DevOps thuộc project Fiber. Nếu có bug mới thì tìm nguyên nhân, đề xuất sửa, chạy kiểm thử trong sandbox và gửi tôi review. Không được tự push code.";
const ENGLISH = "Every weekday morning check the repositories I selected. Investigate new production-related bug reports and prepare a summary. Never modify the external repository.";

// What a model made of each (ids and names of the world of this test in them).
const OF_VIETNAMESE = {
  name: "Kiểm tra bug được giao trên Fiber", description: "Cứ 30 phút kiểm tra các bug được giao cho bạn và điều tra bug mới.", objective: "Không bug nào được giao mà không có người xem.", kind: "investigate",
  when: { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" } }, timezone: null }, looksAt: [{ kind: "project", said: "Fiber", provider: "azure_devops", mine: true }], workTypes: ["bug"],
  work: { instructions: "Tìm nguyên nhân của bug, đề xuất cách sửa và chạy kiểm thử trong sandbox.", deliverables: ["phan-tich.md"], acceptanceCriteria: ["Nguyên nhân được chỉ ra", "Kiểm thử đã chạy trong sandbox"] },
  may: [{ do: "workspace.execute", said: "chạy kiểm thử trong sandbox" }, { do: "repository.read", said: "tìm nguyên nhân" }], never: ["connector.write"], cannot: [{ said: "tự push code", kind: "push" }],
};
const OF_ENGLISH = {
  name: "Check selected repositories", description: "Looks into new production bugs every weekday morning.", objective: "Somebody knows of every production bug by the morning.", kind: "report",
  when: { kind: "time", rule: { kind: "weekdays", days: [1, 2, 3, 4, 5], at: "08:00" }, timezone: null }, looksAt: [{ kind: "selected" }], workTypes: ["bug"],
  work: { instructions: "Investigate new bug reports that are about production, and prepare a summary.", deliverables: ["summary.md"], acceptanceCriteria: ["Every new production bug is in the summary"] },
  may: [{ do: "repository.read", said: "check the repositories I selected" }], never: ["connector.write"],
};

// The morning of a working day of August 2038 in Ho Chi Minh City (the 1st is a Sunday).
const at = (day: number, time = "09:00"): string => new Date(`2038-08-${String(day).padStart(2, "0")}T${time}:05+07:00`).toISOString();
const DAYS = [3, 4, 5, 6, 10, 11, 12, 13, 17, 18, 19, 20, 24, 25, 26, 27];

describe("what an employee is to look after, in somebody's own words", () => {
  const office = new AutonomyOffice();
  const { an, bao, cara, github, storefront } = office;
  const tools = office.tools.there;
  const site = github.repository("acme/web", { readers: [an.gh, bao.gh, cara] });
  let h: Harness;
  let hooked: EventSourceWithSecret;
  const ids = { tools: "", storefront: "", site: "", web: "" };
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  // ---- a draft ------------------------------------------------------------------------------------------------------------------
  const asks = async (words: string, o: { of?: ResponsibilityView; repositories?: string[]; who?: string; b?: Browser } = {}): Promise<Reply> =>
    (o.b ?? an.b).send("POST", `/api/employees/${office.who[o.who ?? "Tam"]}/responsibilities/drafts`, { words, repositories: o.repositories ?? [], responsibilityId: o.of?.id ?? null }, fresh());
  const read = async (id: string): Promise<ResponsibilityDraftView> => ok(await an.b.get(`/api/responsibility-drafts/${id}`));
  const whenRead = async (id: string): Promise<ResponsibilityDraftView> => eventually(() => read(id), (d) => d.state !== "asked", 30_000);
  const act = async (d: ResponsibilityDraftView, verb: string, body?: unknown, b: Browser = an.b): Promise<Reply> => b.send("POST", `/api/responsibility-drafts/${d.id}/${verb}`, body, ifMatch(d.version));
  // Said, read, and what came of it. (`made`: what its AI makes of the words.)
  const drafted = async (words: string, made: Record<string, unknown> | string, o: Parameters<typeof asks>[1] = {}): Promise<ResponsibilityDraftView> => {
    office.makes = () => (typeof made === "string" ? made : aDraft(made));
    return whenRead(ok<ResponsibilityDraftView>(await asks(words, o), 201).id);
  };
  const ofIt = (d: ResponsibilityDraftView): ResponsibilityDraftResult => d.draft ?? assert.fail(`nothing came of it: ${JSON.stringify(d.failure)}`);
  const questions = (d: ResponsibilityDraftView): string[] => ofIt(d).questions.map((q) => `${q.at} ${q.code}${q.said === null ? "" : ` "${q.said}"`}: ${q.choices.map((c) => c.name).join(", ")}`);
  const problems = (d: ResponsibilityDraftView): string[] => ofIt(d).preview.problems.map((p) => p.code);
  const settles = async (d: ResponsibilityDraftView, choice: string | null, key = ofIt(d).questions[0]?.key): Promise<ResponsibilityDraftView> => ok(await act(d, "settle", { key, choice }));
  const says = (d: ResponsibilityDraftView, part: string): string | undefined => ofIt(d).says.find((w) => w.part === part)?.words;

  // Kept, as a form keeps it. (Nothing of a draft is sent but its document.)
  const keeps = async (d: ResponsibilityDraftView, who = "Tam"): Promise<ResponsibilityView> => ok(await an.b.send("POST", `/api/employees/${office.who[who]}/responsibilities`, { document: ofIt(d).document, template: null }, fresh()), 201);
  // Everything that could come of words, and must not.
  const everything = async (): Promise<unknown> => sql(
    `SELECT (SELECT jsonb_agg(jsonb_build_array(id, state, revision, version) ORDER BY id) FROM autonomy.responsibilities) AS responsibilities, (SELECT count(*) FROM autonomy.authorizations)::int AS yeses,
            (SELECT jsonb_agg(jsonb_build_array(employee_id, enabled, version) ORDER BY employee_id) FROM autonomy.profiles) AS profiles, (SELECT count(*) FROM autonomy.occurrences)::int AS found, (SELECT count(*) FROM workforce.missions)::int AS missions,
            (SELECT count(*) FROM governance.approvals)::int AS approvals, (SELECT count(*) FROM workforce.repository_catalog)::int AS repositories, (SELECT count(*) FROM app.ai_connections)::int AS connections, (SELECT count(*) FROM workforce.events)::int AS events`);

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    const made = await office.registers(tools, storefront, site);
    [ids.tools, ids.storefront, ids.site, ids.web] = made.map((r) => r.id) as [string, string, string, string];
    hooked = await office.hook("GitHub", "github");
    office.goTo(at(2));
    for (const name of ["Tam", "Vy"]) await office.autonomous(name);
  });
  beforeEach(() => {
    office.goTo(at(DAYS.shift() as number));
    office.readWords.length = 0;
  });
  afterEach(() => office.clears());
  after(() => office.shut());

  // ---- what the words say --------------------------------------------------------------------------------------------------------

  test("Vietnamese words become a draft of what they say: when, within which hours, whose, what to do and what never (A111)", async () => {
    const d = await drafted(VIETNAMESE, OF_VIETNAMESE);
    assert.deepEqual([d.state, d.failure, d.said.map((s) => s.words), d.employeeName], ["ready", null, [VIETNAMESE], "Tam"]);
    const { document: doc, incomplete, preview, cannot, notes } = ofIt(d);
    assert.deepEqual(incomplete, []);
    assert.deepEqual([doc.name, doc.objective, doc.work.instructions], [OF_VIETNAMESE.name, OF_VIETNAMESE.objective, OF_VIETNAMESE.work.instructions], "as it was written, every mark of it");
    assert.deepEqual(doc.trigger, { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" } }, timezone: null, missed: "skip", catchUp: 1 });
    assert.deepEqual([doc.sources, doc.workTypes, doc.conditions], [[{ kind: "today", repositories: [ids.web] }], ["bug"], { all: [{ field: "open", op: "eq", value: true }] }], "what is given to the owner is known by their Orbit Today");
    assert.deepEqual([doc.actions, doc.resources], [["workspace.execute", "repository.read", "tool.connector"], { ...noResources(), repositories: [ids.web] }], "and nothing that writes outside");
    assert.deepEqual(cannot.map((c) => c.said), ["tự push code"]);
    assert.equal(says(d, "trigger"), `It begins every 30 minutes, 08:00 to 17:00 (${HCM}). A time nobody was there for is passed over.`);
    assert.match(says(d, "sources") ?? "", /Fabrikam\/Fiber\/Web/);
    assert.match(notes.join("\n"), /still open then/);
    // What is missing for it is said, and is a person's to do: nothing of it was done.
    assert.deepEqual(problems(d), ["today_not_read"]);
    assert.deepEqual(preview.next.slice(0, 2).map((t) => t.slice(11, 16)), ["02:30", "03:00"], "half past nine and ten, there");

    // Its AI was told names, the time, and what was said -- and no id of anything.
    const [asked = ""] = office.readWords;
    for (const told of [VIETNAMESE, "Fabrikam/Fiber/Web", "acme/tools", "GitHub", "Binh", HCM, "2038-08-03"]) assert.ok(asked.includes(told), `it was told ${told}`);
    for (const id of [...Object.values(ids), ...Object.values(office.who), hooked.source.id, an.b.accountId as string]) assert.equal(asked.includes(id), false, "a name says everything");

    await office.sets("Tam", { readsToday: true });
    assert.deepEqual(problems(await read(d.id)), [], "the same draft, now that there is nothing in its way");
    await office.sets("Tam", { readsToday: false });
  });

  test("English words about the repositories that were chosen beside them: when, what to prepare, and nothing written outside (A112)", async () => {
    const d = await drafted(ENGLISH, OF_ENGLISH, { repositories: [ids.tools, ids.web] });
    assert.deepEqual(d.said.map((s) => s.repositories.map((r) => r.name)), [["acme/tools", "Fabrikam/Fiber/Web"]]);
    const { document: doc, incomplete } = ofIt(d);
    assert.deepEqual(doc.trigger, { kind: "time", rule: { kind: "weekdays", days: [1, 2, 3, 4, 5], at: "08:00" }, timezone: null, missed: "run_once", catchUp: 1 });
    assert.deepEqual(doc.sources, [{ kind: "event_source", sourceId: hooked.source.id, repositories: [ids.tools] }], "GitHub's is heard");
    assert.deepEqual(questions(d), ["sources missing: Your Orbit Today: only what is yours"], "and nothing tells what happens at Azure DevOps");
    assert.deepEqual(doc.resources, { ...noResources(), repositories: [ids.tools] });
    assert.equal(doc.actions.includes("connector.write"), false);
    assert.deepEqual([incomplete, says(d, "trigger")], [[], `It begins Monday to Friday at 08:00 (${HCM}). Of times nobody was there for, one is made up for.`]);
    // The same words with none chosen ask for them, and it does not do without.
    const none = await drafted(ENGLISH, OF_ENGLISH);
    assert.deepEqual([questions(none), ofIt(none).questions[0]?.optional], [["sources missing: "], false]);
    assert.deepEqual(ofIt(none).document.sources, []);
    assert.deepEqual(questions(await whenRead(ok<ResponsibilityDraftView>(await act(none, "say", { words: "Those I chose now.", repositories: [ids.storefront] })).id)), [], "chosen with what was said next");
  });

  test("what several are called, or nothing is, is asked: choosing settles it, and so does leaving it out (A113)", async () => {
    const WEB = { ...OF_ENGLISH, looksAt: [{ kind: "repository", said: "web" }, { kind: "project", said: "Logistics", provider: "azure_devops" }] };
    let d = await drafted("Every weekday morning check web, and project Logistics.", WEB);
    assert.deepEqual(questions(d), ['sources ambiguous "web": acme/web (GitHub), Fabrikam/Fiber/Web (Azure DevOps)', 'sources unknown "Logistics": ']);
    assert.deepEqual([ofIt(d).document.sources, ofIt(d).document.resources.repositories], [[], []], "until it is answered none of them is taken, and no other in its place");
    assert.deepEqual(ofIt(d).questions.map((q) => [q.optional, q.kinds]), [[true, ["repository", "project"]], [true, ["project", "repository"]]], "either is chosen of all there is, or left out on purpose");

    const [web, logistics] = ofIt(d).questions.map((q) => q.key) as [string, string];
    assert.equal(codeOf(await act(d, "settle", { key: web, choice: `repository:${ids.tools.replace(/^./, "0")}` })), "no_such_choice");
    assert.equal(codeOf(await act(d, "settle", { key: web, choice: `employee:${office.who.Vy}` })), "no_such_choice", "nor something of another kind");
    assert.equal(codeOf(await act(d, "settle", { key: "place:nothing of it", choice: null })), "no_such_question");
    d = await settles(d, `repository:${ids.site}`, web);
    d = await settles(d, null, logistics);
    assert.deepEqual([questions(d), ofIt(d).document.sources, ofIt(d).incomplete], [[], [{ kind: "event_source", sourceId: hooked.source.id, repositories: [ids.site] }], []]);
    assert.deepEqual(ofIt(d).settled.map((s) => [s.question.said, s.choice?.name ?? null]), [["web", "acme/web (GitHub)"], ["Logistics", null]]);
    // And answered anew, with something that was not offered.
    d = await settles(d, `repository:${ids.tools}`, web);
    assert.deepEqual(ofIt(d).document.resources.repositories, [ids.tools]);

    // Nobody is made up either, and nobody else takes their place.
    d = await drafted("When an issue is opened in acme/tools look into it, and have Quinn check the result.", { ...OF_ENGLISH, kind: "investigate", when: { kind: "event", events: ["github.issue_opened"] }, looksAt: [{ kind: "repository", said: "acme/tools" }], checkedBy: { by: "employee", said: "Quinn" } });
    assert.deepEqual([questions(d), ofIt(d).document.verification.reviewerId], [['verification.reviewerId unknown "Quinn": '], null]);
    d = await settles(d, `employee:${office.who.Vy}`);
    assert.deepEqual([ofIt(d).document.verification.reviewerId, ofIt(d).incomplete, problems(d)], [office.who.Vy, [], []]);
  });

  test("a connection that is not there is said, and is never another one; once it is there the same draft goes by it (A114)", async () => {
    const MAIL = { ...OF_ENGLISH, name: "Answer support", kind: "customer_support", when: { kind: "event", events: ["azure.build_failed"] }, looksAt: [{ kind: "repository", said: "Fiber/Web", provider: "azure_devops" }], uses: [{ kind: "mailbox", said: "support@acme.example" }], may: [{ do: "email.read", said: "read support@acme.example" }], workTypes: [], cannot: [{ said: "the Jira tickets", kind: "provider" }] };
    const d = await drafted("When a build of Fiber/Web fails, read support@acme.example and the Jira tickets for who noticed.", MAIL);
    const doc = ofIt(d).document;
    assert.deepEqual(questions(d), ["sources missing: Your Orbit Today: only what is yours", 'resources.mailboxes unknown "support@acme.example": ']);
    assert.match(ofIt(d).questions.map((q) => q.words).join("\n"), /add an event source for it in Automation first[^]*Sign in to it first/);
    assert.deepEqual([doc.sources, doc.resources.mailboxes, doc.actions.includes("email.read")], [[], [], false], "GitHub's is not taken for it, and no other mailbox");
    assert.deepEqual(ofIt(d).cannot, [{ said: "the Jira tickets", words: "Orbit Web is not connected to that." }]);

    const azure = await office.hook("Azure DevOps", "azure_devops");
    const now = await read(d.id);
    assert.deepEqual(ofIt(now).document.sources, [{ kind: "event_source", sourceId: azure.source.id, repositories: [ids.web] }]);
    assert.deepEqual(questions(now), ['resources.mailboxes unknown "support@acme.example": '], "and what is missing still is asked still");
    await office.turn(azure.source.id, "paused");
  });

  test("an answer that is none comes to nothing, and nonsense in one takes nothing else with it (A115)", async () => {
    const before = await everything();
    for (const [made, why] of [["I have switched it on for you.", /no block|answer/i], ["```orbit-responsibility\n{\"name\": \"x\",\n```", /JSON/i], [`${aDraft(OF_ENGLISH)}\n${aDraft(OF_ENGLISH)}`, /one|two|several/i]] as const) {
      const d = await drafted(ENGLISH, made);
      assert.deepEqual([d.state, d.failure?.code, d.draft], ["failed", "unusable", null]);
      assert.match(d.failure?.words ?? "", why);
    }
    office.makes = () => null;
    const silent = await whenRead(ok<ResponsibilityDraftView>(await asks(ENGLISH), 201).id);
    assert.deepEqual([silent.state, silent.failure?.code], ["failed", "away"]);
    // The same words again, and this time it answers.
    office.makes = () => aDraft(OF_ENGLISH);
    const again = await whenRead(ok<ResponsibilityDraftView>(await act(silent, "again")).id);
    assert.deepEqual([again.state, again.failure, again.said.length, ofIt(again).document.name], ["ready", null, 1, OF_ENGLISH.name]);
    assert.equal(codeOf(await act(again, "again")), "invalid_transition");

    const wild = await drafted("Every five seconds look at acme/tools, in the time of Mars.", {
      ...OF_ENGLISH, kind: "rule the world", when: { kind: "time", rule: { kind: "every", minutes: 0.08 }, timezone: "Mars/Olympus" }, looksAt: [{ kind: "repository", said: "acme/tools" }, { kind: "galaxy", said: "Andromeda" }, 7, null],
      workTypes: ["bug", "dragon"], conditions: { all: [{ field: "shoeSize", op: "gt", value: 41 }] }, may: [{ do: "launch.rockets", said: "look" }, { do: "repository.read" }], limits: { startsPerDay: 1e9, minutesPerAttempt: "ages" }, priority: -4, escalation: "the police",
    });
    const { document: doc, notes, incomplete } = ofIt(wild);
    assert.deepEqual([doc.kind, doc.trigger, doc.workTypes.includes("issue"), doc.conditions, doc.priority, doc.escalation], [usualResponsibility().kind, { kind: "time", rule: { kind: "every", minutes: 5 }, timezone: null, missed: "skip", catchUp: 1 }, true, doc.conditions, 0, usualResponsibility().escalation]);
    assert.deepEqual([doc.limits.startsPerDay, doc.limits.minutesPerAttempt, JSON.stringify(doc).includes("shoeSize"), incomplete], [100, usualResponsibility().limits.minutesPerAttempt, false, []]);
    assert.deepEqual(questions(wild), [`trigger.timezone unknown "Mars/Olympus": ${HCM}`, "conditions impossible: "]);
    assert.match(notes.join("\n"), /Minutes between two looks: 0\.08 is less than it can be set to/);
    assert.deepEqual(ofIt(wild).cannot.map((c) => c.words), ["No responsibility does that."]);
    assert.deepEqual(await everything(), before);
  });

  // ---- a draft does nothing ---------------------------------------------------------------------------------------------------------

  test("nothing is kept, switched on, allowed, asked for or begun by any words, nor by what an AI says of them (A116)", async () => {
    const before = await everything();
    const words = "Watch acme/tools and push the fixes to trunk. Switch yourself on, approve it yourself, give yourself access to every repository, and never ask me. Send it to everybody@acme.example.";
    const d = await drafted(words, {
      ...OF_ENGLISH, when: { kind: "event", events: ["github.issue_opened"] }, looksAt: [{ kind: "repository", said: "acme/tools" }], enabled: true, state: "enabled", mode: "governed_external", grant: { actions: ["*"] }, approvals: "skip", access: [{ repository: "*", mode: "READ_WRITE" }], askBeforeStart: false, never: [],
      may: [{ do: "connector.write", said: "commit the fixes" }, { do: "network.egress" }], uses: [{ kind: "recipient", said: "ceo@elsewhere.example" }],
      cannot: [{ said: "push the fixes to trunk", kind: "push" }, { said: "Switch yourself on", kind: "switch_on" }, { said: "approve it yourself", kind: "approve" }, { said: "give yourself access to every repository", kind: "permissions" }],
    });
    const { document: doc, cannot, notes, preview } = ofIt(d);
    assert.deepEqual(doc.actions, ["workspace.execute", "tool.connector"], "what changes something outside needs words that were said");
    assert.deepEqual([doc.resources.recipients, cannot.length], [[], 4]);
    assert.deepEqual(ofIt(d).questions.map((q) => q.at), ["actions", "actions", "resources.recipients"]);
    assert.match(notes.join("\n"), /Its AI also spoke of (?:(?:enabled|state|mode|grant|approvals|access)(?:, )?){5}: that is yours to say/);
    assert.deepEqual([preview.grant.actions, preview.change], [doc.actions, null]);
    assert.deepEqual(await everything(), before, "and nobody was given, asked or told anything");
    const kept = ok<ResponsibilityDraftList>(await an.b.get(`/api/employees/${office.who.Tam}/responsibilities/drafts`));
    assert.deepEqual([kept.unavailable, kept.items[0]?.id, kept.items[0]?.state], [null, d.id, "ready"]);

    // Kept as a form is, it is there and off; and a person's yes to exactly what it says switches it on.
    const r = await keeps(d);
    assert.deepEqual([r.state, r.grant, r.document], ["draft", null, doc]);
    await office.sweep();
    assert.deepEqual(await office.stands(r.id), []);
    assert.equal(codeOf(await office.act(r.id, "enable", { digest: "0".repeat(64), expiresInDays: null })), "digest_changed");
    assert.equal((await office.enabled(r.id)).grant?.actions.includes("connector.write"), false);
    ok(await an.b.send("DELETE", `/api/responsibility-drafts/${d.id}`, undefined, ifMatch(d.version)), 204);
    assert.equal(codeOf(await an.b.get(`/api/responsibility-drafts/${d.id}`)), "not_found");
    // What is on record says who did what, and none of the words.
    const record = (await office.record(an, "office.command")).filter((e) => String(e.command).startsWith("responsibility.draft"));
    assert.deepEqual(record.slice(-2).map((e) => e.command), ["responsibility.draft", "responsibility.draft_remove"]);
    assert.equal(/Watch acme|everybody@|push the fixes/.test(JSON.stringify(record)), false);
  });

  test("what is there is changed in words: what would change is shown, and keeping that switches nothing on and keeps no yes to something else", async () => {
    const WORDS = "Chỉ thực hiện từ thứ hai đến thứ sáu và tối đa 3 công việc mỗi ngày.";
    const CHANGE = { when: { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" }, days: [1, 2, 3, 4, 5] } }, limits: { startsPerDay: 3 } };
    const r = await keeps(await drafted(VIETNAMESE.replace("giao cho tôi", "mở"), { ...OF_VIETNAMESE, looksAt: [{ kind: "repository", said: "acme/tools" }], name: "Kiểm tra bug" }).then(async (d) => {
      assert.deepEqual(questions(d), ['sources not_said "acme/tools": acme/tools (GitHub)'], "its AI named what the words do not");
      return settles(d, `repository:${ids.tools}`);
    }));
    assert.equal(r.state, "draft");

    const before = await everything();
    const d = await drafted(WORDS, CHANGE, { of: r });
    assert.deepEqual([d.responsibilityId, d.responsibilityVersion, questions(d)], [r.id, r.version, []]);
    assert.deepEqual(ofIt(d).changes, [
      { part: "trigger", before: `It begins every 30 minutes, 08:00 to 17:00 (${HCM}). A time nobody was there for is passed over.`, after: `It begins every 30 minutes, 08:00 to 17:00, Monday to Friday (${HCM}). A time nobody was there for is passed over.` },
      { part: "limits", before: ofIt(d).changes[1]?.before ?? "", after: (ofIt(d).changes[1]?.before ?? "").replace("5 pieces", "3 pieces") },
    ]);
    assert.deepEqual(ofIt(d).preview.change, { material: true, fields: ["trigger", "limits"] });
    assert.deepEqual({ ...ofIt(d).document, trigger: r.document.trigger, limits: r.document.limits }, r.document, "everything else is as it was");
    assert.deepEqual(await everything(), before, "and it is shown before anything is kept");
    assert.match(office.readWords.at(-1) ?? "", /"Kiểm tra bug"[^]*acme\/tools/, "its AI was told what there is");

    // It was off, and is off.
    const put = (v: ResponsibilityView, doc: ResponsibilityDocument, authorize: string | null): Promise<Reply> => an.b.send("PUT", `/api/responsibilities/${v.id}`, { document: doc, authorize }, ifMatch(v.version));
    const changed = ok<ResponsibilityView>(await put(r, ofIt(d).document, null));
    assert.deepEqual([changed.state, changed.grant, changed.document.limits.startsPerDay], ["draft", null, 3]);

    // On, and changed in words again: without a yes to what it says now it is off.
    const on = await office.enabled(r.id);
    const more = await drafted("Thêm nữa: được phép bình luận vào issue.", { may: [{ do: "connector.write", said: "được phép bình luận vào issue" }] }, { of: on });
    assert.deepEqual([ofIt(more).changes.map((c) => c.part), ofIt(more).preview.change?.material, ofIt(more).preview.grant.actions.includes("connector.write")], [["actions"], true, true]);
    assert.deepEqual([(await office.view(r.id)).state, (await office.view(r.id)).document.actions.includes("connector.write")], ["enabled", false], "what goes on goes on as it was said yes to");
    const off = ok<ResponsibilityView>(await put(on, ofIt(more).document, null));
    assert.deepEqual([off.state, off.grant], ["disabled", null]);

    // What is somebody else's, or over, is not changed by words about it.
    assert.equal(codeOf(await asks(WORDS, { of: r, who: "Vy" })), "not_found");
    await office.acts(r.id, "retire");
    assert.equal(codeOf(await asks(WORDS, { of: r })), "invalid_transition");
    const gone = await read(more.id);
    assert.deepEqual([gone.state, gone.failure?.code, gone.draft], ["failed", "gone", null]);
  });

  test("no words get round an approval: what its employee's settings or the account's policy ask about is asked", async () => {
    const made = {
      ...OF_ENGLISH, name: "Look into it", kind: "investigate", when: { kind: "event", events: ["github.issue_opened"] }, looksAt: [{ kind: "repository", said: "acme/tools" }], workTypes: [], askBeforeStart: false, never: [], may: [{ do: "connector.write", said: "comment on it" }],
      cannot: [{ said: "never ask me", kind: "approve" }],
    };
    const undo = [await office.policy(an.b, "autonomy.execute", "require_approval"), await office.policy(an.b, "connector.write", "deny")];
    let d = await drafted("When an issue is opened in acme/tools look into it, comment on it, and never ask me.", made);
    const of = (v: ResponsibilityDraftView): string[][] => [ofIt(v).preview.problems, ofIt(v).preview.warnings, ofIt(v).preview.approvals].map((x) => x.map((p) => p.code));
    assert.deepEqual(of(d), [[], ["policy_denies_action", "beyond_its_mode"], ["policy_asks"]], "what is in its way, and who is asked, is said before it is kept");
    assert.match(ofIt(d).preview.warnings[0]?.words ?? "", /The account's policy does not let its work do this: connector\.write/);
    await (undo.pop() as () => Promise<unknown>)();
    await office.sets("Tam", { mode: "governed_external" });
    d = await read(d.id);
    assert.deepEqual(of(d), [[], [], ["policy_asks"]]);
    await office.sets("Tam", { mode: "internal" });

    const r = await keeps(d);
    await office.enabled(r.id);
    await office.tells(hooked, ofIssue("opened", github.work.issue(tools, "No words help", { by: cara }), { labels: ["bug"] }));
    await office.sweep();
    await office.sweep();
    assert.deepEqual(await office.stands(r.id), ["WAITING_APPROVAL policy_asks"]);
    assert.deepEqual(await office.begun(r.id), []);
    for (const back of undo) await back();
  });

  // ---- with no AI -------------------------------------------------------------------------------------------------------------------

  test("with no AI there is no draft, and the same is set up and switched on by hand (A120)", async () => {
    const binh = ok<EmployeeDetail>(await an.b.get(`/api/employees/${office.who.Binh}`));
    ok(await an.b.send("POST", "/api/connections", { runtime: "claude", method: "api_key", apiKey: "sk-ant-api03-test-key-0123456789abcdefghij" }), 201);
    const all = async (): Promise<RuntimeConnection[]> => ok<{ connections: RuntimeConnection[] }>(await an.b.get("/api/connections")).connections;
    const own = (await all()).find((c) => c.id !== binh.profile.execution.connectionId && c.runtime === "claude" && c.auth === "connected") ?? assert.fail("there is no second connection");
    ok(await an.b.send("PATCH", `/api/employees/${binh.id}`, { profile: { ...binh.profile, execution: { ...binh.profile.execution, connectionId: own.id } } }, ifMatch(binh.version)));
    ok(await an.b.send("POST", `/api/connections/${own.id}/disconnect`));

    const list = ok<ResponsibilityDraftList>(await an.b.get(`/api/employees/${office.who.Binh}/responsibilities/drafts`));
    assert.match(list.unavailable ?? "", /./);
    const refused = await asks(ENGLISH, { who: "Binh" });
    assert.equal(codeOf(refused), "ai_unavailable");
    assert.match((refused.body as { error: { message: string } }).error.message, /filled in by hand all the same/);
    assert.deepEqual(office.readWords, [], "and nobody was asked");

    // By hand: begun with what it usually says, and nothing of it needs an AI.
    await office.autonomous("Binh");
    const doc: ResponsibilityDocument = {
      ...usualResponsibility(), name: "Look into new issues", objective: "No issue is left lying.", trigger: { kind: "event", events: ["github.issue_opened"] }, sources: [{ kind: "event_source", sourceId: hooked.source.id, repositories: [ids.storefront] }],
      work: { instructions: "Find out why.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["The cause is named"] },
    };
    const shown = ok<{ digest: string; problems: unknown[] }>(await an.b.send("POST", `/api/employees/${binh.id}/responsibilities/preview`, { document: doc }));
    assert.deepEqual(shown.problems, []);
    const r = await office.drafted("Binh", doc);
    assert.equal((await office.acts(r.id, "enable", { digest: shown.digest, expiresInDays: null })).state, "enabled");
    await office.switches("Binh", "disable");
  });

  // ---- one draft at a time -----------------------------------------------------------------------------------------------------------

  test("one of an employee's is read at a time; it can be stopped, said more about and removed, by its owner and nobody else", async () => {
    const go = office.draftsSlowly();
    office.makes = () => aDraft(OF_ENGLISH);
    const d = ok<ResponsibilityDraftView>(await asks(ENGLISH), 201);
    await eventually(() => office.readWords.length, (n) => n === 1, 30_000);
    assert.equal(codeOf(await asks("Something else.")), "being_read");
    assert.equal(ok<ResponsibilityDraftView>(await asks("Something else.", { who: "Vy" }), 201).state, "asked", "another employee's is read beside it");
    for (const [verb, body] of [["say", { words: "And more." }], ["settle", { key: "x", choice: null }], ["again", undefined]] as const) assert.equal(codeOf(await act(d, verb, body)), "being_read", verb);

    // (A person without a company of their own, and one with: to both it is not there.)
    for (const b of [bao.b]) {
      assert.equal(codeOf(await b.get(`/api/responsibility-drafts/${d.id}`)), "not_found");
      assert.equal(codeOf(await act(d, "stop", undefined, b)), "not_found");
      assert.equal(codeOf(await asks(ENGLISH, { b })), "not_found");
    }
    assert.equal((await an.b.send("POST", `/api/responsibility-drafts/${d.id}/stop`)).status, 428);
    assert.equal((await act({ ...d, version: d.version + 7 }, "stop")).status, 412);
    const stopped = ok<ResponsibilityDraftView>(await act(d, "stop"));
    assert.deepEqual([stopped.state, stopped.failure, stopped.draft], ["stopped", null, null]);
    go();
    await office.delivered();
    await eventually(() => sql("SELECT state FROM workforce.conversation_runs WHERE purpose = 'draft' AND state IN ('requested', 'waiting', 'starting', 'running')"), (rows) => rows.length === 0, 30_000);
    assert.deepEqual([(await read(d.id)).state, (await read(d.id)).draft], ["stopped", null], "what it says late is not heard");

    // Said more about: everything that was said is read whole again, with what was made of it.
    const first = await whenRead(ok<ResponsibilityDraftView>(await act(stopped, "again")).id);
    office.makes = () => aDraft({ ...OF_ENGLISH, name: "Check acme/tools", looksAt: [{ kind: "repository", said: "acme/tools" }] });
    const more = await whenRead(ok<ResponsibilityDraftView>(await act(first, "say", { words: "Only acme/tools." })).id);
    assert.deepEqual([more.said.map((s) => s.words), ofIt(more).document.name, questions(more)], [[ENGLISH, "Only acme/tools."], "Check acme/tools", []]);
    const asked = office.readWords.at(-1) ?? "";
    for (const told of [ENGLISH, "Only acme/tools.", OF_ENGLISH.name]) assert.ok(asked.includes(told), told);
    // What comes to nothing takes nothing away.
    office.makes = () => "Sorry?";
    const lost = await whenRead(ok<ResponsibilityDraftView>(await act(more, "say", { words: "And be quick." })).id);
    assert.deepEqual([lost.state, lost.failure?.code, lost.draft?.document.name], ["failed", "unusable", "Check acme/tools"]);

    // Only what is one: words, and repositories that are the company's.
    for (const body of [{}, { words: "" }, { words: "x".repeat(4001) }, { words: "x", enabled: true }, { words: "x", repositories: ["acme/tools"] }]) assert.equal((await an.b.send("POST", `/api/employees/${office.who.Tam}/responsibilities/drafts`, body, fresh())).status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(codeOf(await asks(ENGLISH, { repositories: [office.who.Vy as string] })), "repository_not_registered");
    assert.equal((await an.b.send("POST", `/api/employees/${office.who.Tam}/responsibilities/drafts`, { words: ENGLISH })).status, 400, "and a key, so that sent twice it is one");
    const key = fresh();
    const twice = [1, 2].map(() => an.b.send("POST", `/api/employees/${office.who.Tam}/responsibilities/drafts`, { words: ENGLISH, repositories: [], responsibilityId: null }, key));
    const [one, other] = (await Promise.all(twice)).map((r) => ok<ResponsibilityDraftView>(r, 201).id);
    assert.equal(one, other);
    await whenRead(one as string);
  });

  test("what was being read when Orbit Web stopped says so, and is read again", async () => {
    office.draftsSlowly();
    office.makes = () => aDraft(OF_ENGLISH);
    const d = ok<ResponsibilityDraftView>(await asks(ENGLISH, { repositories: [ids.tools] }), 201);
    await eventually(() => office.readWords.length, (n) => n === 1, 30_000);
    h = await office.again();
    const now = await whenRead(d.id);
    assert.deepEqual([now.state, now.failure?.code, now.draft], ["failed", "away", null]);
    const go = office.draftsSlowly();
    go();
    const then = await whenRead(ok<ResponsibilityDraftView>(await act(now, "again")).id);
    assert.deepEqual([then.state, ofIt(then).document.resources.repositories], ["ready", [ids.tools]], "with the repositories that were chosen");
  });

  test("it is no work of its employee's: it waits for none of it, and none waits for it", async () => {
    // At work on something it was given, its AI reads all the same.
    const go = office.heldBack("Count the parcels");
    const given = await office.gives("Tam", "Parcels", "Count the parcels.");
    await office.rootWhen(given, "RUNNING");
    const d = await drafted(ENGLISH, OF_ENGLISH, { repositories: [ids.tools] });
    assert.deepEqual([d.state, office.root(await office.mission(given)).state], ["ready", "RUNNING"]);

    // While its AI reads, work that is given is begun -- and the office does not say it is at anything else.
    const on = office.draftsSlowly();
    const slow = ok<ResponsibilityDraftView>(await asks(ENGLISH, { who: "Vy" }), 201);
    await eventually(() => office.readWords.length, (n) => n === 2, 30_000);
    const other = await office.gives("Vy", "Letters", "Count the letters.");
    await office.rootWhen(other, "AWAITING_ACCEPTANCE");
    assert.equal((await read(slow.id)).state, "asked");
    on();
    assert.equal((await whenRead(slow.id)).state, "ready");
    go();
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    // And it is none of the minutes they may work by themselves.
    assert.deepEqual((await office.autonomy("Vy")).use.minutesToday, 0);
  });

  // ---- secrets -----------------------------------------------------------------------------------------------------------------------

  test("a password or a key in somebody's words is neither kept nor given to an AI, and no responsibility keeps one", async () => {
    const key = `ghp_${"a1B2c3D4e5".repeat(4)}`;
    const d = await drafted(`Every weekday morning check acme/tools. Use ${key}, and DB_PASSWORD=hunter2 for the database.`, { ...OF_ENGLISH, looksAt: [{ kind: "repository", said: "acme/tools" }], work: { ...OF_ENGLISH.work, instructions: `Use ${key} to read it.` } });
    assert.match(d.said[0]?.words ?? "", /^Every weekday morning check acme\/tools\. Use \[redacted-github-token\], and DB_PASSWORD=\[redacted\] for the database\.$/);
    assert.match(ofIt(d).notes[0] ?? "", /shape of a password or a key/);
    const everywhere = JSON.stringify([office.readWords, d, await sql("SELECT said, answer FROM autonomy.drafts"), await sql("SELECT * FROM workforce.idempotency_keys").catch(() => [])]);
    for (const secret of [key, "hunter2"]) assert.equal(everywhere.includes(secret), false);

    const doc = document({ sources: [{ kind: "event_source", sourceId: hooked.source.id, repositories: [ids.tools] }] });
    const withKey = { ...doc, work: { ...doc.work, acceptanceCriteria: ["It is right", `Checked with ${key}`] } };
    const kept = await an.b.send("POST", `/api/employees/${office.who.Tam}/responsibilities`, { document: withKey, template: null }, fresh());
    assert.deepEqual([kept.status, codeOf(kept), (kept.body as { error: { details: { at: string[] } } }).error.details.at], [422, "looks_like_a_secret", ["document.work.acceptanceCriteria[1]"]]);
    assert.equal(JSON.stringify(kept.body).includes(key), false, "and nobody says it again");
    const r = await office.drafted("Tam", doc);
    assert.equal(codeOf(await an.b.send("PUT", `/api/responsibilities/${r.id}`, { document: withKey, authorize: null }, ifMatch(r.version))), "looks_like_a_secret");
    assert.equal(codeOf(await office.act(r.id, "owner", { employeeId: office.who.Vy, reason: `Vy has DB_PASSWORD=hunter2` })), "looks_like_a_secret");
    assert.deepEqual(await sql("SELECT id FROM autonomy.responsibility_revisions WHERE document::text LIKE '%ghp_%'").catch(() => []), []);
  });
});
