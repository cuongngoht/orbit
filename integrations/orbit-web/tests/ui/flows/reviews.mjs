// REVIEWS PREPARED BY A RULE (0.9.0, F7), as the person they wait for lives it: "when a review of a pull request in this
// repository has waited for me for 4 hours, have Engineering prepare a draft". They write that as one thing, see what it would
// do with what waits now, and turn it on. From then on nobody has to do or send anything: hours pass, and each review that
// waited long enough has its draft, of the version there is. They read it, make it their own and copy it; a new commit makes it
// one of a version before; given at GitHub, the review ends the work on it. Nothing Orbit does is written at GitHub.
import assert from "node:assert/strict";
import { ok, Org } from "../lib/org.mjs";
import { codeOf, lineOf, reviewersOf } from "../lib/reviews.mjs";
import { signInAt } from "../lib/today.mjs";

const EXPORT = `export function exportOf(rows) {
  const lines = [];
  for (let i = 0; i < rows.length - 1; i += 1) lines.push(rows[i].join(";"));
  return lines.join("\\n");
}
`;
const KEEPS = EXPORT.replace("rows.length - 1", "rows.length").replace('.join("\\n")', '.join("\\n") + "\\n"');
const AGAIN = KEEPS.replace(' + "\\n"', "");
const CURRENCY = `${EXPORT}export const currencyOf = (row) => row[3] ?? "EUR";\n`;
const LATE = `${EXPORT}export const nameOf = (day) => \`export-\${day}.csv\`;\n`;

const [LAST, SAY, NAME] = ["Keep the last row of an export", "Say the currency in an export", "Name an export by its day"];

const draftOf = (text, words, o) => ({
  summary: o.summary,
  findings: [{ severity: "major", area: "compatibility", file: "src/export.js", side: "new", line: lineOf(text, words), title: o.title, evidence: o.evidence, effect: o.effect, fix: o.fix, test: o.test }],
  read: ["src/export.js, as the change leaves it"],
  unverified: ["Whether somebody reads the export line by line."],
});

export default async function reviews({ ctx, open, step }) {
  const { h, github } = ctx;
  const b = h.owner;
  const at = (instant) => (ctx.clock.ahead = Date.parse(instant) - Date.now());
  const ann = github.person("ann-codes", { name: "Ann Nguyen" });
  const binh = github.person("binh-codes", { name: "Binh Tran" });
  const tools = github.repository("acme/tools", { readers: [ann, binh], defaultBranch: "trunk" });
  const code = codeOf(ctx, "acme/tools", { "src/export.js": EXPORT, "README.md": "# Tools\n" }, "trunk");
  const asked = { by: binh, reviewers: [ann] };
  // A Tuesday: one waits since three in the morning, one since seven.
  at("2027-01-05T03:00:00Z");
  const last = code.pull(tools, LAST, { "src/export.js": KEEPS }, asked);
  at("2027-01-05T07:00:00Z");
  code.pull(tools, SAY, { "src/export.js": CURRENCY }, asked);
  at("2027-01-05T08:00:00Z");

  const org = new Org(ctx, b);
  await org.start("Kite Commerce");
  await org.department("Engineering");
  await org.hire("Mai", { department: "Engineering", title: "Engineer" });
  await org.ready();
  await org.appoint("manager", "Mai", "Engineering");
  const engineers = reviewersOf(org);
  // The work on the first stops here until the flow has looked at Today meanwhile.
  const gate = { reached: false, open: () => undefined };
  const waits = () => new Promise((resolve) => Object.assign(gate, { reached: true, open: resolve }));
  engineers.knows("rows.length;", { waits, draft: draftOf(KEEPS, "return lines.join", { summary: "The last row is kept. The file ends differently from before.", title: "The export ends with an empty line now", evidence: "The return adds a line break after the last row.", effect: "Whoever splits the file at its line breaks reads one row more, which is empty.", fix: "Leave the line break out, or say so in the release notes.", test: "An export of two rows splits into two lines." }) });
  engineers.knows("currencyOf", { draft: draftOf(CURRENCY, "currencyOf", { summary: "The currency can be read of a row.", title: "A row without a currency is said to be in euro", evidence: "The fourth column falls back to EUR.", effect: "A shop that sells in dollars exports euro.", fix: "Fall back to the shop's currency.", test: "A row without a currency takes the shop's." }) });

  ok(await b.send("POST", "/api/company/repositories", { source: "github", id: "acme/tools" }), "the company's repository");
  const connection = await signInAt(ctx, b, "github", (allow) => github.approve(allow, ann));
  ok(await b.send("POST", "/api/today/sources", { connectionId: connection.id, scopes: [{ kind: "github_repository", organization: "acme", project: null, name: "tools", scopeKey: null }] }), "watch acme/tools");
  await ctx.eventually(async () => ok(await b.get("/api/today"), "today"), ({ counts }) => counts.today === 2, 30_000);

  const missions = async (state) => ok(await b.get(`/api/missions?state=${state}`), "missions").missions;
  const { page } = await open({ user: h.user });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(h.url).origin });
  const region = (name) => page.getByRole("region", { name, exact: true });
  const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");
  const today = () => page.goto(`${h.url}/#/office/today`);
  const row = (title) => region("Today").getByRole("listitem").filter({ has: page.getByRole("link", { name: title }) });
  const pull = async (title) => {
    await today();
    await page.getByRole("main").getByRole("link", { name: title }).first().click();
    await page.getByRole("heading", { name: title }).waitFor();
  };
  const card = page.getByRole("listitem", { name: "Reviews that wait for me" });
  const rules = async () => {
    await page.goto(`${h.url}/#/office/automation/rules`);
    await page.getByRole("button", { name: "New rule about reviews" }).waitFor();
  };
  const draft = region("Draft of the review");
  // Nobody has written anything at GitHub but the people of the flow.
  const wroteNothing = () => assert.deepEqual(github.writes(), []);

  await step("a review that waits says on its page that a department could prepare it, and leads to where that is said", async () => {
    await pull(LAST);
    await page.getByText("A department can prepare drafts of reviews that wait too long for you.").waitFor();
    await region("Work in Orbit").getByRole("link", { name: "Trigger rules" }).click();
    // Nothing of Automation was made yet: an ordinary rule has to wait for that, this one makes its own.
    await page.getByRole("button", { name: "New rule about reviews" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "New rule", exact: true }).isDisabled(), true);
  });

  await step("the rule is written as one thing, and says what it would do with the two that wait, before there is one", async () => {
    await page.getByRole("button", { name: "New rule about reviews" }).click();
    const form = region("New rule about reviews");
    assert.equal(await form.getByRole("checkbox", { name: "acme/tools" }).isChecked(), true);
    assert.equal(await form.getByRole("spinbutton", { name: "Prepare it once it has waited" }).inputValue(), "4");
    await form.getByRole("option", { name: "Mai, its manager, shares it out" }).waitFor({ state: "attached" });
    await form.getByRole("spinbutton", { name: "Drafts an hour" }).fill("10");
    await form.getByRole("button", { name: "See what it would do now" }).click();
    const shown = form.getByRole("region", { name: "What it would do now" });
    await shown.getByText("1 of 2 would be prepared now.").waitFor();
    const lines = await Promise.all((await shown.getByRole("list", { name: "Reviews that wait for you" }).getByRole("listitem").all()).map(said));
    assert.match(lines[0], new RegExp(`^Would be prepared now #1 ${LAST} acme/tools · asked 5 hours ago · it has waited 5 h$`));
    assert.match(lines[1], new RegExp(`^Not yet #2 ${SAY} acme/tools · asked 1 hour ago · it has waited 1 h of 4 h$`));
    assert.equal((await missions("open")).length, 0);
  });

  await step("made, it is off: nothing is prepared however long it waits", async () => {
    await region("New rule about reviews").getByRole("button", { name: "Create rule" }).click();
    await card.getByText("Disabled", { exact: true }).waitFor();
    for (const text of ["Reviews asked of you in acme/tools", "it has waited 4 h, into any branch, no drafts, not from forks", "30 min, 1 vCPU and 2 GiB an attempt; it runs no command"]) await card.getByText(text).waitFor();
    assert.equal(await card.getByText(/no longer listed/).count(), 0);
    await ctx.minute();
    assert.equal((await missions("open")).length, 0);
  });

  await step("enabled, the one that waited long enough is prepared, and only that; Today says so as it goes", async () => {
    await card.getByRole("button", { name: "Enable" }).click();
    await card.getByText("Enabled", { exact: true }).waitFor();
    await today();
    await row(LAST).waitFor();
    await ctx.minute();
    await row(LAST).getByText("A draft of the review is being prepared.").waitFor();
    await ctx.eventually(async () => gate.reached, (yes) => yes, 30_000);
    gate.open();
    await row(LAST).getByText("A draft of the review is ready.").waitFor();
    assert.equal(await row(SAY).getByText(/draft of the review/).count(), 0);
    assert.deepEqual((await missions("open")).map((m) => m.title), [`Review of #1 of acme/tools (${last.pull.head.sha.slice(0, 8)})`]);
    // Its draft waits for them on the pull request, and is no second thing to decide.
    assert.equal(ok(await b.get("/api/today"), "today").counts.decide, 0);
  });

  await step("the draft says which version it is about, names the line of the change itself, and what was only read", async () => {
    await row(LAST).getByRole("link", { name: LAST }).first().click();
    await draft.getByText("The last row is kept. The file ends differently from before.").waitFor();
    await draft.getByText(`commit ${last.pull.head.sha.slice(0, 8)} into trunk`).waitFor();
    await draft.getByText("1 file; lines added: 2, taken away: 2").waitFor();
    const text = await said(draft);
    for (const x of ["Major The export ends with an empty line now", "Compatibility · src/export.js:4", 'return lines.join("\\n") + "\\n";', "None: its rule lets it only read.", "Whether somebody reads the export line by line."]) assert.ok(text.includes(x), `${x}: ${text}`);
    await draft.getByText(/nothing of it is sent to GitHub/).waitFor();
    wroteNothing();
  });

  await step("they make it their own and copy that; the draft is still there to be read", async () => {
    await draft.getByRole("button", { name: "Write your own from it" }).click();
    const field = draft.getByRole("textbox", { name: "Your text" });
    assert.match(await field.inputValue(), /^The last row is kept\./);
    await field.fill("Thanks! Could the file end as it did before? Somebody may split it at its line breaks.");
    await draft.getByRole("button", { name: "Save" }).click();
    await draft.getByRole("button", { name: "Copy your text" }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Thanks! Could the file end as it did before? Somebody may split it at its line breaks.");
    assert.equal(await draft.getByText("The export ends with an empty line now").count(), 0);
    await draft.getByRole("button", { name: "Show the draft as it was handed in" }).click();
    await draft.getByText("The export ends with an empty line now").waitFor();
    wroteNothing();
  });

  await step("a new commit makes it one of a version before; once that has stood, the new version has a draft of its own", async () => {
    engineers.knows('return lines.join("\\n");', { draft: { ...draftOf(AGAIN, "rows.length;", { summary: "The last row is kept, and the file ends as it did.", title: "-", evidence: "-", effect: "-", fix: "-", test: "-" }), findings: [] } });
    // Five minutes before the repository is read again, half an hour after the first time.
    ctx.clock.ahead += 26 * 60_000;
    code.push(last, { "src/export.js": AGAIN });
    await ctx.later(5);
    await draft.getByText("The pull request has new commits: this is about the version before.").waitFor();
    assert.equal((await missions("open")).length, 0);
    await ctx.later(16);
    await ctx.minute();
    await draft.getByText("The last row is kept, and the file ends as it did.").waitFor();
    await draft.getByText(`commit ${last.pull.head.sha.slice(0, 8)} into trunk`).waitFor();
    await draft.getByRole("heading", { name: "It found nothing to say against the change." }).waitFor();
    await draft.getByRole("button", { name: "Show earlier versions (1)" }).click();
    await draft.getByText("Thanks! Could the file end as it did before?").waitFor();
  });

  await step("the other one is prepared when its four hours are over, with nobody sending or opening anything", async () => {
    await page.goto("about:blank");
    at("2027-01-05T11:01:00Z");
    await ctx.minute();
    await ctx.eventually(() => missions("open"), (list) => list.length === 2, 30_000);
    await today();
    await row(SAY).getByText("A draft of the review is ready.").waitFor();
  });

  await step("switched off, nothing more is prepared; what is ready stays, and what it started can be looked up", async () => {
    await rules();
    await card.getByRole("button", { name: "Disable" }).click();
    await card.getByText("Disabled", { exact: true }).waitFor();
    code.pull(tools, NAME, { "src/export.js": LATE }, asked);
    at("2027-01-05T16:00:00Z");
    await ctx.later(1);
    await ctx.minute();
    await today();
    await row(NAME).waitFor();
    assert.equal(await row(NAME).getByText(/draft of the review/).count(), 0);
    await row(SAY).getByText("A draft of the review is ready.").waitFor();
    await rules();
    await card.getByRole("link", { name: "What it started" }).click();
    const its = page.getByRole("link", { name: "Open the mission" });
    await its.nth(2).waitFor();
    assert.equal(await its.count(), 3);
  });

  await step("they give their review at GitHub: that ends the work, and leaves them no draft to accept", async () => {
    github.work.review(last, ann);
    await ctx.later(31);
    await today();
    await region("Handled").getByRole("link", { name: LAST }).first().waitFor();
    assert.deepEqual((await missions("open")).map((m) => m.title.slice(0, 14)), ["Review of #2 o"]);
    assert.equal((await missions("cancelled")).length, 2);
    wroteNothing();
  });
}
