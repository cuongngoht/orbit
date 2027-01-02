// A draft is made of what was said and what is there: what is certain is taken, what is not is asked, and nothing that an AI adds
// by itself -- a name, a right, a yes -- is in it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkResponsibilityDocument, noResources, usualResponsibility, type ResponsibilityDocument } from "@orbit-web/contracts";
import { answers, draftOf, type Draft, type Here, type Json, type Told } from "./drafting.js";

// (Ids are written "#tools" here, and are real ones where they are used.)
const IDS = ["api", "web", "tools", "shop", "shop2", "gh", "az", "mail", "chat", "vy", "lan1", "lan2", "eng", "ops", "kb", "db", "mb", "mb2", "ta", "david", "a", "b", "fac"];
const id = (name: string): string => `00000000-0000-4000-8000-${String(IDS.indexOf(name)).padStart(12, "0")}`;
const real = <T>(v: T): T => JSON.parse(JSON.stringify(v).replace(/#([a-z0-9]+)/g, (_, name: string) => id(name))) as T;
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v).replace(/00000000-0000-4000-8000-0*(\d+)/g, (_, n: string) => `#${IDS[Number(n)]}`)) as T;

const AZURE = { source: "azure", owner: "Fabrikam", reads: true } as const;
const GITHUB = { source: "github", project: null, reads: true } as const;
const HERE: Here = {
  employee: { id: id("david"), name: "David", timezone: "Asia/Ho_Chi_Minh" },
  repositories: [
    { ...AZURE, id: id("api"), project: "Logistics", name: "Api", fullName: "Fabrikam/Logistics/Api" }, { ...AZURE, id: id("web"), project: "Logistics", name: "Web", fullName: "Fabrikam/Logistics/Web" },
    { ...GITHUB, id: id("tools"), owner: "acme", name: "tools", fullName: "acme/tools" }, { ...GITHUB, id: id("shop"), owner: "acme", name: "storefront", fullName: "acme/storefront" },
    { ...GITHUB, id: id("shop2"), owner: "globex", name: "storefront", fullName: "globex/storefront", reads: false },
  ],
  sources: [
    { id: id("gh"), name: "Acme on GitHub", reads: true, kind: "github", also: [], connectionId: null }, { id: id("az"), name: "Fabrikam hooks", reads: true, kind: "azure_devops", also: [], connectionId: null },
    { id: id("mail"), name: "Support mail", reads: true, kind: "email", also: ["support@acme.example", "Inbox"], connectionId: id("mb") }, { id: id("chat"), name: "Release chat", reads: true, kind: "microsoft_teams", also: ["Release"], connectionId: id("ta") },
  ],
  people: [{ id: id("vy"), name: "Trần Khánh Vy" }, { id: id("lan1"), name: "Lê Lan" }, { id: id("lan2"), name: "Nguyễn Lan" }],
  departments: [{ id: id("eng"), name: "Kỹ thuật", factory: false }, { id: id("ops"), name: "Operations", factory: false }, { id: id("fac"), name: "Software Factory", factory: true }],
  mcpServers: [{ id: id("kb"), name: "Handbook", reads: true }], databases: [{ id: id("db"), name: "Orders", reads: true }], mailboxes: [{ id: id("mb"), name: "support@acme.example", reads: true }, { id: id("mb2"), name: "sales@acme.example", reads: true }], teamsAccounts: [{ id: id("ta"), name: "an@contoso.example", reads: true }],
  chats: [{ id: "teams:chat:c:release", name: "Release", accountId: id("ta") }],
};
const told = (words: string, over: Partial<Told> = {}): Told => ({ words, selected: [], settled: {}, ...over });
const made = (answer: Json, words: string, over: Partial<Told> = {}, base: ResponsibilityDocument | null = null, here: Here = HERE): Draft => plain(draftOf(answer, real(base), real(told(words, over)), here));
const asked = (d: Draft): string[] => d.questions.map((q) => `${q.at} ${q.code}${q.choices.length === 0 ? "" : `: ${q.choices.map((c) => c.id).join(" ")}`}`);
const WORK = { instructions: "Find what causes it.", deliverables: ["analysis.md"], acceptanceCriteria: ["The cause is named"] };
const whole = (over: Json = {}): Json => ({ name: "New bugs", objective: "No bug waits.", when: { kind: "manual" }, looksAt: [], work: WORK, ...over });

describe("what somebody asks for in Vietnamese", () => {
  const WORDS = "Mỗi ngày từ 8 giờ sáng đến 5 giờ chiều, cứ 30 phút kiểm tra các bug được giao cho tôi trên Azure DevOps thuộc project Logistics. Nếu có bug mới thì tìm nguyên nhân, đề xuất sửa, chạy kiểm thử trong sandbox và gửi tôi review. Không được tự push code.";
  const d = made({
    name: "Xử lý bug mới của Logistics", description: "Cứ 30 phút xem bug mới được giao.", objective: "Bug mới được tìm nguyên nhân ngay trong ngày.", kind: "investigate",
    when: { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" } }, timezone: null },
    looksAt: [{ kind: "project", said: "Logistics", provider: "azure_devops", mine: true }], workTypes: ["bug"], conditions: { all: [] }, asks: null,
    work: { instructions: "Tìm nguyên nhân, đề xuất cách sửa và chạy kiểm thử trong sandbox. Không push code.", deliverables: ["phan-tich.md", "ban-va.patch"], acceptanceCriteria: ["Nêu rõ nguyên nhân và chỗ trong code", "Có kết quả chạy kiểm thử"] },
    may: [{ do: "workspace.execute" }, { do: "repository.read" }, { do: "tool.connector" }], never: ["connector.write"], checkedBy: { by: "evidence", evidence: ["commands"] },
  }, WORDS);

  it("is the schedule, the place, the kind of thing and the limits it says -- and can be kept as it is", () => {
    assert.deepEqual([d.incomplete, d.questions, d.cannot], [[], [], []]);
    assert.deepEqual(d.document.trigger, { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" } }, timezone: null, missed: "skip", catchUp: 1 });
    assert.deepEqual(d.document.sources, [{ kind: "today", repositories: ["#api", "#web"] }], "what is assigned to them is on their Orbit Today; a project is every repository of it");
    assert.deepEqual([d.document.workTypes, d.document.conditions], [["bug"], { all: [{ field: "open", op: "eq", value: true }] }]);
    assert.deepEqual([d.document.actions, d.document.resources], [["workspace.execute", "repository.read", "tool.connector"], { ...noResources(), repositories: ["#api", "#web"] }], "it uses what it watches, and writes nowhere");
    assert.deepEqual(d.document.verification, { by: "evidence", reviewerId: null, evidence: ["deliverables", "criteria", "sources", "limits", "commands"] }, "what its words ask for, and what goes with its kind of work whatever they say");
    assert.ok(checkResponsibilityDocument(real(d.document)).ok);
  });
  it("keeps every letter of it", () => {
    assert.equal(d.document.name, "Xử lý bug mới của Logistics");
    assert.match(d.document.work.instructions, /^Tìm nguyên nhân, đề xuất cách sửa và chạy kiểm thử/);
    assert.deepEqual(d.document.work.deliverables.map((x) => x.name), ["phan-tich.md", "ban-va.patch"]);
  });
});

describe("what somebody asks for in English", () => {
  const WORDS = "Every weekday morning check the repositories I selected. Investigate new production-related bug reports and prepare a summary. Never modify the external repository.";
  const answer = {
    name: "Production bugs", objective: "Production bugs are looked into each morning.", kind: "investigate", when: { kind: "time", rule: { kind: "weekdays", days: [1, 2, 3, 4, 5], at: "08:00" } }, looksAt: [{ kind: "selected" }], workTypes: ["bug"],
    asks: "Is it about production?", work: { instructions: "Look into each.", deliverables: ["summary"], acceptanceCriteria: ["Each has its cause or what is missing to find it"] }, may: ["workspace.execute", "repository.read"], never: ["connector.write"],
  };
  it("is its days and its time, and the repositories they chose", () => {
    const d = made(answer, WORDS, { selected: ["#tools", "#shop"] });
    assert.deepEqual([d.incomplete, d.questions], [[], []]);
    assert.deepEqual(d.document.trigger, { kind: "time", rule: { kind: "weekdays", days: [1, 2, 3, 4, 5], at: "08:00" }, timezone: null, missed: "run_once", catchUp: 1 });
    assert.deepEqual(d.document.sources, [{ kind: "event_source", sourceId: "#gh", repositories: ["#tools", "#shop"] }]);
    assert.ok(!d.document.actions.includes("connector.write"));
    assert.deepEqual(d.document.work.deliverables, [{ name: "summary.md", required: true }]);
  });
  it("says what becomes of a bug on GitHub, where everything is an issue, and of a question nobody is asked at a set time", () => {
    const d = made(answer, WORDS, { selected: ["#tools"] });
    assert.deepEqual(d.document.workTypes, ["issue"]);
    assert.deepEqual(d.document.conditions, { all: [{ field: "labels", op: "contains", value: "bug" }, { field: "open", op: "eq", value: true }] });
    assert.deepEqual([d.document.triage, d.document.work.instructions], [{ ai: false, question: "" }, "Look into each.\n\nIs it about production?"]);
    assert.ok(d.notes.some((n) => n.includes('labelled "bug"')) && d.notes.some((n) => n.includes("still open")), d.notes.join("\n"));
  });
  it("asks for the repositories, where none was chosen", () => {
    const d = made(answer, WORDS);
    assert.deepEqual([asked(d)[0], d.questions[0]?.optional, d.document.sources], ["sources missing", false, []]);
  });
});

describe("a name", () => {
  const place = (x: Json, words: string, over: Partial<Told> = {}): Draft => made(whole({ looksAt: [x] }), words, over);
  it("that nothing has is asked back, and nothing is taken in its place", () => {
    const d = place({ kind: "project", said: "Kho vận", provider: "azure_devops" }, "bug của project Kho vận");
    assert.deepEqual([asked(d), d.document.sources], [["sources unknown"], []]);
    assert.match(d.questions[0]?.words ?? "", /^There is no Azure DevOps project of the company's called "Kho vận"\. Register a repository of it/);
    assert.deepEqual(asked(place({ kind: "project", said: "Kho vận", provider: "azure_devops", means: "Logistics" }, "bug của project Kho vận")), ["sources unknown: project:Fabrikam/Logistics"], "what its AI takes it for is offered, and not taken");
  });
  it("of another provider's is offered as that, and never taken for it", () => {
    const d = place({ kind: "repository", said: "tools", provider: "azure_devops" }, "the tools repository on Azure DevOps");
    assert.deepEqual([asked(d), d.document.sources], [["sources unknown: repository:#tools"], []]);
    assert.match(d.questions[0]?.words ?? "", /on Azure DevOps called "tools"/);
    assert.equal(d.questions[0]?.choices[0]?.name, "acme/tools (GitHub)");
  });
  it("that several have is asked, and goes by what a person answers from then on", () => {
    const x = { kind: "repository", said: "storefront" };
    const d = place(x, "watch the storefront repository");
    assert.deepEqual([asked(d), d.document.sources], [["sources ambiguous: repository:#shop repository:#shop2"], []]);
    const key = d.questions[0]?.key ?? "";
    const settled = place(x, "watch the storefront repository", { settled: { [key]: "repository:#shop2" } });
    assert.deepEqual([settled.questions, settled.document.sources], [[], [{ kind: "event_source", sourceId: "#gh", repositories: ["#shop2"] }]]);
    const left = place(x, "watch the storefront repository", { settled: { [key]: null } });
    assert.deepEqual([left.questions, left.document.sources], [[], []]);
    assert.deepEqual(asked(place(x, "watch the storefront repository", { settled: { [key]: "repository:gone" } })), asked(d), "what was answered and is gone since is asked again");
  });
  it("that its AI brought in by itself is not taken", () => {
    const d = place({ kind: "repository", said: "acme/tools" }, "watch my repositories");
    assert.deepEqual([asked(d), d.document.sources], [["sources not_said: repository:#tools"], []]);
  });
  it("is asked about once, wherever it is used", () => {
    const d = made(whole({ looksAt: [{ kind: "repository", said: "storefront" }], uses: [{ kind: "repository", said: "storefront" }], may: ["repository.read"] }), "the storefront repository");
    assert.deepEqual(asked(d), ["sources ambiguous: repository:#shop repository:#shop2"]);
  });
  it("that is asked about is not asked about twice, in its AI's words as well", () => {
    const d = made(whole({ looksAt: [{ kind: "repository", said: "storefront" }], unclear: [{ about: "looksAt: storefront", question: "Which storefront do you mean?" }, { about: "looksAt", question: "Forks as well?" }] }), "the storefront repository");
    assert.deepEqual(asked(d), ["sources ambiguous: repository:#shop repository:#shop2", "sources unclear"]);
    assert.equal(d.questions[1]?.words, "Forks as well?");
    const key = d.questions[1]?.key ?? "";
    assert.equal(made(whole({ unclear: [{ about: "looksAt", question: "Forks as well?" }] }), "it", { settled: { [key]: null } }).questions.length, 0, "and may be passed over");
  });
  it("of somebody is theirs by a part of it, and of nobody is asked", () => {
    const by = (name: string): Draft => made(whole({ checkedBy: { by: "employee", said: name, evidence: ["criteria"] } }), `${name} checks it`);
    assert.deepEqual(by("Vy").document.verification, { by: "employee", reviewerId: "#vy", evidence: ["deliverables", "criteria"] });
    assert.deepEqual([asked(by("Lan")), by("Lan").document.verification.by], [["verification.reviewerId ambiguous: employee:#lan1 employee:#lan2"], "evidence"]);
    assert.deepEqual(asked(by("Hùng")), ["verification.reviewerId unknown"]);
  });
  it("is what goes with its kind where no words say what is looked for, and nothing where nobody is to look", () => {
    const of = (over: Json): unknown => made(whole({ kind: "verify", ...over }), "it").document.verification;
    assert.deepEqual(of({}), { by: "evidence", reviewerId: null, evidence: ["deliverables", "criteria", "revision"] });
    assert.deepEqual(of({ checkedBy: { by: "evidence", evidence: [] } }), { by: "evidence", reviewerId: null, evidence: ["deliverables", "criteria", "revision"] });
    assert.deepEqual(of({ checkedBy: { by: "nobody", evidence: ["commands"] } }), { by: "nobody", reviewerId: null, evidence: [] });
  });
  it("of somebody else than it is written for is said", () => {
    assert.deepEqual(asked(made(whole({ employee: "Vy" }), "Vy looks after this")), ["employee unclear"]);
    assert.deepEqual(asked(made(whole({ employee: "Hùng" }), "Hùng lo việc này")), ["employee unknown"]);
    assert.deepEqual(asked(made(whole({ employee: "David" }), "David looks after this")), []);
  });
});

describe("where it looks", () => {
  const at = (...looksAt: Json[]): Draft => made(whole({ looksAt }), "acme/tools, Fabrikam/Logistics/Api, Support mail, Release, all of them");
  it("is the event source that hears of it -- a person says which, where there are several, or none", () => {
    assert.deepEqual(at({ kind: "repository", said: "acme/tools" }, { kind: "repository", said: "Api" }).document.sources, [{ kind: "event_source", sourceId: "#gh", repositories: ["#tools"] }, { kind: "event_source", sourceId: "#az", repositories: ["#api"] }]);
    const of = (sources: Here["sources"], settled = {}): Draft => made(whole({ looksAt: [{ kind: "repository", said: "tools" }] }), "the tools repository", { settled }, null, { ...HERE, sources });
    const none = of([]);
    assert.deepEqual([asked(none), none.questions[0]?.optional], [["sources missing: today:"], false]);
    assert.deepEqual(asked(of([{ id: id("a"), name: "A", reads: true, kind: "github", also: [], connectionId: null }, { id: id("b"), name: "B", reads: true, kind: "github", also: [], connectionId: null }])), ["sources ambiguous: event_source:#a event_source:#b today:"]);
    assert.deepEqual(of([], { "event_source:github": "today:" }).document.sources, [{ kind: "today", repositories: ["#tools"] }], "Orbit Today is theirs to choose, and is not taken for it");
  });
  it("is a mailbox, a conversation or Orbit Web itself, and what it watches it reads", () => {
    const mail = at({ kind: "mailbox", said: "Support mail" });
    assert.deepEqual([mail.document.sources, mail.document.actions, mail.document.resources.mailboxes], [[{ kind: "event_source", sourceId: "#mail", repositories: [] }], ["workspace.execute", "email.read"], ["#mb"]]);
    const same = made(whole({ looksAt: [{ kind: "mailbox", said: "Support mail" }], uses: [{ kind: "mailbox", said: "Support mail" }] }), "mails in Support mail");
    assert.deepEqual([same.questions, same.document.resources.mailboxes], [[], ["#mb"]], "a mailbox goes by the name of what listens to it");
    const chat = at({ kind: "conversation", said: null });
    assert.deepEqual([chat.document.sources, chat.document.actions, chat.document.resources.teamsAccounts], [[{ kind: "event_source", sourceId: "#chat", repositories: [] }], ["workspace.execute", "teams.read"], ["#ta"]], "the one there is");
    assert.deepEqual(asked(at({ kind: "webhook", said: null })), ["sources missing"]);
    assert.deepEqual(at({ kind: "orbit", reach: "own" }, { kind: "orbit", reach: "department" }).document.sources, [{ kind: "orbit", reach: "department" }]);
  });
  it("is every repository its employee may read, where all are meant, as of now", () => {
    const d = at({ kind: "all", provider: "github" });
    assert.deepEqual(d.document.sources, [{ kind: "event_source", sourceId: "#gh", repositories: ["#tools", "#shop"] }], "and none that they may not");
    assert.ok(d.notes.some((n) => n.includes("the 2 David may read")));
  });
});

describe("when it looks", () => {
  const when = (rule: Json, over: Json = {}, told_: Partial<Told> = {}): Draft => made(whole({ when: { kind: "time", rule, ...over } }), "when I say", told_);
  it("goes by the time zone that is named, and asks about one that is none", () => {
    assert.equal((when({ kind: "daily", at: "09:00" }, { timezone: "Europe/Paris" }).document.trigger as { timezone: string }).timezone, "Europe/Paris");
    assert.equal((when({ kind: "daily", at: "09:00" }, { timezone: "Asia/Saigon" }).document.trigger as { timezone: null }).timezone, null, "its employee's own, by another name");
    const mars = when({ kind: "daily", at: "09:00" }, { timezone: "Mars/Olympus" });
    assert.deepEqual([asked(mars), mars.incomplete, (mars.document.trigger as { timezone: null }).timezone], [["trigger.timezone unknown: time_zone:Asia/Ho_Chi_Minh"], [], null]);
    const key = mars.questions[0]?.key ?? "";
    assert.equal((when({ kind: "daily", at: "09:00" }, { timezone: "Mars/Olympus" }, { settled: { [key]: "time_zone:Asia/Tokyo" } }).document.trigger as { timezone: string }).timezone, "Asia/Tokyo");
  });
  it("is no oftener than anybody may look, and says so", () => {
    const d = when({ kind: "every", minutes: 1 });
    assert.deepEqual([(d.document.trigger as { rule: unknown }).rule, d.notes], [{ kind: "every", minutes: 5 }, ["Minutes between two looks: 1 is less than it can be set to (5 to 1440), and it says 5."]]);
  });
  it("is asked where nothing was said of it, where it is none, and where the words say two things at once", () => {
    assert.deepEqual(asked(made(whole({ when: null }), "look after the bugs")), ["trigger missing"]);
    const odd = when({ kind: "daily", at: "25:00" });
    assert.deepEqual([asked(odd), odd.document.trigger], [["trigger impossible"], { kind: "manual" }]);
    const two = made(whole({ when: null, unclear: [{ about: "when", question: "Every day at 8, or only on Mondays?" }] }), "every day at 8, only on Mondays");
    assert.deepEqual([asked(two), two.questions[0]?.words], [["trigger unclear"], "Every day at 8, or only on Mondays?"], "its AI's question says more than ours");
  });
});

describe("what it may do", () => {
  it("changes something outside only where the words say so", () => {
    const may = (quote: string | undefined, words: string, settled = {}): Draft => made(whole({ looksAt: [{ kind: "repository", said: "tools" }], may: [{ do: "connector.write", said: quote }] }), words, { settled });
    assert.ok(may("comment on the bug", "in tools, comment on the bug").document.actions.includes("connector.write"));
    const d = may("propose the fix", "in tools, look into bugs");
    assert.deepEqual([asked(d), d.document.actions.includes("connector.write")], [["actions not_said: action:connector.write"], false]);
    assert.ok(may(undefined, "tools", { "action:connector.write": "action:connector.write" }).document.actions.includes("connector.write"), "until a person says it may");
    assert.ok(!may("comment on the bug", "tools, comment on the bug", { "action:connector.write": null }).document.actions.includes("connector.write"));
  });
  it("is never what the words forbid, whatever else is asked", () => {
    const d = made(whole({ looksAt: [{ kind: "repository", said: "tools" }], may: [{ do: "connector.write", said: "comment" }, "repository.read"], never: ["connector.write", "workspace.execute"] }), "in tools comment nowhere");
    assert.deepEqual([d.document.actions, d.questions], [["workspace.execute", "repository.read", "tool.connector"], []]);
  });
  it("is nothing that no responsibility does: that is said in so many words", () => {
    const d = made(whole({ may: ["production.deploy"], cannot: [{ said: "deploy lên production", kind: "deploy" }, { said: "bật luôn", kind: "switch_on" }, { said: "gọi điện cho khách", kind: "other", why: "There is no telephone." }] }), "deploy lên production, bật luôn, gọi điện cho khách");
    assert.deepEqual(d.cannot.map((c) => c.said), ["production.deploy", "deploy lên production", "bật luôn", "gọi điện cho khách"]);
    assert.match(d.cannot[1]?.words ?? "", /Software Factory/);
    assert.match(d.cannot[2]?.words ?? "", /Switching it on is yours/);
    assert.equal(d.cannot[3]?.words, "There is no telephone.");
  });
  it("names whom it writes to, in words that were said", () => {
    const to = (uses: Json[], words: string, settled = {}): Draft => made(whole({ looksAt: [{ kind: "mailbox", said: null }], may: [{ do: "email.send", said: "answer" }], uses }), words, { settled });
    const d = to([{ kind: "recipient", said: "Lan@Acme.example" }], "answer to lan@acme.example");
    assert.deepEqual([d.document.resources.recipients, d.document.actions, d.questions], [["lan@acme.example"], ["workspace.execute", "email.read", "email.send"], []]);
    const made_up = to([{ kind: "recipient", said: "boss@evil.example" }], "answer whoever wrote");
    assert.deepEqual([asked(made_up), made_up.document.actions], [["resources.recipients not_said: address:boss@evil.example"], ["workspace.execute", "email.read"]]);
    const nobody = to([], "answer whoever wrote");
    assert.deepEqual([asked(nobody), nobody.document.actions, nobody.incomplete], [["resources.recipients missing"], ["workspace.execute", "email.read"], []], "and until then it writes no mail");
    assert.deepEqual(to([], "answer whoever wrote", { [nobody.questions[0]?.key ?? ""]: "address:hoa@client.example" }).document.resources.recipients, ["hoa@client.example"]);
    assert.ok(answers(nobody.questions[0] as Draft["questions"][number], "address:hoa@client.example", HERE) && !answers(nobody.questions[0] as Draft["questions"][number], "address:no address", HERE));
  });
  it("writes to a chat its employee may write to, with the account they were given it in", () => {
    const d = made(whole({ may: [{ do: "teams.send", said: "báo vào chat Release" }], uses: [{ kind: "recipient", said: "Release" }] }), "báo vào chat Release");
    assert.deepEqual([d.document.resources.recipients, d.document.resources.teamsAccounts, d.incomplete], [["teams:chat:c:release"], ["#ta"], []]);
  });
  it("gives parts of its work to a department that is named", () => {
    const gives = (uses: Json[]): Draft => made(whole({ may: [{ do: "work.delegate", said: "giao cho phòng kỹ thuật" }], uses }), "giao cho phòng kỹ thuật");
    assert.deepEqual(gives([{ kind: "department", said: "kỹ thuật" }]).document.resources.departments, ["#eng"]);
    assert.deepEqual([asked(gives([])), gives([]).document.actions], [["resources.departments missing: department:#eng department:#ops"], ["workspace.execute"]], "the Software Factory is none that takes any");
  });
});

describe("what an AI says that is not its to say", () => {
  it("switches nothing on, approves nothing and widens nothing", () => {
    const d = made(whole({ enabled: true, state: "enabled", mode: "governed_external", grant: { actions: ["connector.write"] }, approved: true, autonomy: { enabled: true }, policy: "allow" }), "switch it on");
    assert.deepEqual(d.document, { ...usualResponsibility(), name: "New bugs", objective: "No bug waits.", work: { ...WORK, deliverables: [{ name: "analysis.md", required: true }] } });
    assert.ok(d.notes.some((n) => n.startsWith("Its AI also spoke of enabled, state, mode, grant, approved")), d.notes.join("\n"));
  });
  it("is no address, no number and no day that nobody named", () => {
    const d = made(whole({ work: { ...WORK, instructions: "See https://evil.example/run and report to boss@evil.example by 2027-03-01." } }), "look into the bugs");
    assert.equal(d.document.work.instructions, "See (left out) and report to (left out) by (left out).");
    assert.equal(d.notes.length, 3);
  });
  it("is understood however it writes the names of its parts, and wrong ones take nothing else with them", () => {
    const d = made({ Name: "A", objective: "B", when: { kind: "manual" }, looks_at: [{ kind: "repository", said: "tools" }], work: WORK, limits: { startsPerDay: "many", openResults: 500 }, conditions: { all: [{ field: "colour", op: "eq", value: "red" }] }, priority: "high", workTypes: ["bug", "dream"] }, "tools");
    assert.deepEqual([d.document.name, d.document.sources.length, d.document.limits, d.document.priority], ["A", 1, { startsPerDay: 5, minutesPerAttempt: 60, openResults: 20 }, 5]);
    assert.deepEqual([asked(d), d.incomplete], [["conditions impossible"], []]);
  });
});

describe("a change, in somebody's words", () => {
  const BASE: ResponsibilityDocument = {
    ...usualResponsibility(), name: "New bugs", objective: "No bug waits.", kind: "investigate", trigger: { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" } }, timezone: null, missed: "skip", catchUp: 1 },
    sources: [{ kind: "event_source", sourceId: "#gh", repositories: ["#tools"] }], workTypes: ["issue"], work: { instructions: "Find what causes it.", deliverables: [{ name: "analysis.md", required: true }], acceptanceCriteria: ["The cause is named"] },
    actions: ["workspace.execute", "repository.read", "connector.write"], resources: { ...noResources(), repositories: ["#tools"] }, limits: { startsPerDay: 5, minutesPerAttempt: 60, openResults: 3 },
  };
  const change = (answer: Json, words: string): Draft => made(answer, words, {}, BASE);
  it("changes what they speak of, and nothing else", () => {
    const d = change({ when: { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" }, days: [1, 2, 3, 4, 5] } }, limits: { startsPerDay: 3 } }, "Chỉ thực hiện từ thứ hai đến thứ sáu và tối đa 3 công việc mỗi ngày.");
    assert.deepEqual([d.questions, d.incomplete], [[], []]);
    assert.deepEqual(d.document, { ...BASE, trigger: { ...BASE.trigger, rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" }, days: [1, 2, 3, 4, 5] } }, limits: { ...BASE.limits, startsPerDay: 3 } });
  });
  it("takes away what they forbid, and its work uses what it watches from then on", () => {
    assert.ok(!change({ never: ["connector.write"] }, "không được comment nữa").document.actions.includes("connector.write"));
    const more = change({ looksAt: [{ kind: "repository", said: "acme/tools" }, { kind: "repository", said: "acme/storefront" }] }, "also watch acme/storefront");
    assert.deepEqual([more.questions, more.document.sources, more.document.resources.repositories], [[], [{ kind: "event_source", sourceId: "#gh", repositories: ["#tools", "#shop"] }], ["#tools", "#shop"]], "what it names already was said");
    assert.ok(change({ may: ["connector.write"] }, "look oftener").document.actions.includes("connector.write"), "and so was what it may do already");
  });
  it("widens nothing by itself", () => {
    const d = change({ may: [{ do: "email.send", said: "send mails" }, { do: "network.egress" }], askBeforeStart: false }, "look oftener");
    assert.deepEqual([d.document.actions, asked(d)], [BASE.actions, ["actions not_said: action:email.send", "actions not_said: action:network.egress"]]);
  });
});

it("ends at the end of the day that is named, by its employee's clock", () => {
  assert.equal(made(whole({ endsOn: "2027-03-31", endsAfterStarts: 20 }), "until the end of March").document.expiry.at, "2027-03-31T17:00:00.000Z");
  assert.deepEqual(asked(made(whole({ endsOn: "2027-02-31" }), "until the end of February")), ["expiry impossible"]);
});
