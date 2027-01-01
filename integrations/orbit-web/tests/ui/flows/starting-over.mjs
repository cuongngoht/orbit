// STARTING OVER (0.9.1, ADR 0068): somebody deletes their whole company -- its CEO, its people, their desks and everything
// they did -- and makes it again under the same name, by keyboard alone. They find it from the office; nothing is asked before
// its name is typed back; then the page says how far it is and what it waits for, here and in the office, while the storage
// gives no answer and through a start of the server, and it says by itself when nothing is left. What was theirs before they
// had a company -- their AI connection, their policy, the record of what was done -- is there for the next one, whose CEO they
// hire and whose first mission is done. Somebody else's company on the same installation loses nothing by it.
import assert from "node:assert/strict";
import { THEMES, VIEWPORTS } from "../lib/browser.mjs";
import { byKeyboard } from "../lib/keyboard.mjs";
import { controlProblemsOf, widerOf } from "../lib/layout.mjs";
import { handIn, ok, Org } from "../lib/org.mjs";

const NAME = "Công ty An";
const never = () => new Promise(() => undefined);

// A company with somebody at each rank: one thing handed in, which waits for its owner, and one being done.
async function company(ctx, browser, name) {
  const org = new Org(ctx, browser);
  await org.start(name);
  await org.department("Vận hành");
  await org.hire("Mai", { title: "Chief executive", lead: true });
  await org.hire("Hùng", { department: "Vận hành", title: "Operations manager", lead: true });
  for (const who of ["Lan", "Tú"]) await org.hire(who, { department: "Vận hành", title: "Analyst" });
  await org.ready();
  await org.appoint("ceo", "Mai");
  await org.appoint("manager", "Hùng", "Vận hành");
  const stateOf = async (mission) => (await org.missionDetail(mission)).assignments.find((a) => a.parentId === null)?.state;
  const done = await org.mission("Quarter in numbers", "[over-hands-in] Put the quarter in numbers.", { kind: "employee", name: "Lan" });
  const open = await org.mission("Stock count", "[over-at-work] Count what is in stock.", { kind: "employee", name: "Tú" });
  await ctx.eventually(async () => [await stateOf(done), await stateOf(open)], ([a, b]) => a === "AWAITING_ACCEPTANCE" && b === "RUNNING", 30_000);
  return { org, stateOf, done, open };
}

export default async function startingOver({ ctx, open, step }) {
  const { h } = ctx;
  const mine = new Org(ctx);
  mine.on("[over-hands-in]", (t) => handIn(t, "report.md", "The quarter in numbers"));
  mine.on("[over-at-work]", never);
  const theirs = await company(ctx, await h.as("bao", { fullName: "Bảo Trần" }), "Công ty Bảo");
  const first = await company(ctx, h.owner, NAME);
  const account = h.owner.accountId;
  const count = async (table) => (await h.sql(`SELECT count(*)::int AS n FROM ${table} WHERE account_id = $1`, [account]))[0].n;
  const kept = { connections: await count("app.ai_connections"), audit: await count("governance.audit_events") };
  const desks = ctx.sandbox.sandboxesOf(account).length;
  assert.equal(desks, 4);

  const { page, problems } = await open({ user: h.user });
  const keys = byKeyboard(page);
  const region = (name, on = page) => on.getByRole("region", { name, exact: true });
  const button = (name, on = page) => on.getByRole("button", { name, exact: true });
  const says = (text, on = page) => on.getByText(text, { exact: typeof text === "string" }).first().waitFor();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const going = region(`${NAME} is being deleted`);
  const stands = (name, how) => going.getByRole("list", { name: "Steps" }).getByRole("listitem").filter({ hasText: `${name}: ${how}` }).waitFor();

  await step("the company's own settings say where it is deleted, and there is what it holds and what goes with it", async () => {
    await page.goto(`${h.url}/#/office/company`);
    await keys.press(page.getByRole("link", { name: "Delete this company in Settings" }));
    const holds = dialog.getByLabel(`What ${NAME} holds`);
    await holds.waitFor();
    assert.match((await holds.innerText()).replace(/\s+/g, " "), /^Employees 4 Departments 1 Missions 2\b/);
    await says("2 missions are still open. They are stopped.", dialog);
    await dialog.getByRole("list", { name: "Kept" }).getByText("Your chats, research, skills, plugins and MCP servers").waitFor();
  });

  await step("its name is asked for, and until it is typed there is no going on; left alone, nothing happened", async () => {
    await keys.press(button(`Delete ${NAME}…`, dialog));
    const typed = dialog.getByRole("textbox", { name: /Company name/ });
    await keys.rests(typed);
    await page.keyboard.type("Công ty Bảo");
    assert.equal(await button("Delete for good", dialog).isDisabled(), true);
    await keys.press(button("Cancel", dialog));
    await keys.goesOn();
    assert.equal(ok(await h.owner.get("/api/office/deletion"), "the company").deletion, null);
    assert.equal(await first.stateOf(first.open), "RUNNING");
  });

  await step("the same on a tablet and on a phone, in the light and in the dark", async () => {
    for (const theme of THEMES)
      for (const [size, viewport] of Object.entries(VIEWPORTS)) {
        const small = await open({ user: h.user, viewport, theme });
        await small.page.goto(`${h.url}/#/?settings=company`);
        await button(`Delete ${NAME}…`, small.page).click();
        await small.page.getByRole("textbox", { name: /Company name/ }).fill(NAME);
        assert.equal(await button("Delete for good", small.page).isEnabled(), true);
        assert.deepEqual([await controlProblemsOf(small.page), await widerOf(small.page)], [[], []], `${size}, ${theme}`);
        await small.context.close();
      }
  });

  await step("asked for, what was being done is stopped; the storage gives no answer, and the page says that it waits for it", async () => {
    ctx.sandbox.deleteAccountFails = new Error("the sandbox service does not answer");
    await keys.press(button(`Delete ${NAME}…`, dialog));
    await keys.rests(dialog.getByRole("textbox", { name: /Company name/ }));
    await page.keyboard.type(NAME);
    await keys.press(button("Delete for good", dialog));
    await stands("Stop its work", "done");
    await stands("Remove its employees' desks", "under way");
    await going.getByRole("status").getByText("The sandbox service does not answer. Orbit checks again by itself.").waitFor();
    await keys.goesOn();
    // (At Bảo's somebody of the same name is at the same work: that goes on.)
    assert.equal(await theirs.stateOf(theirs.open), "RUNNING");
  });

  await step("so does the office, whatever page of the company's is opened; its CEO is nobody to talk to any more", async () => {
    for (const hash of ["#/office", "#/office/workforce", "#/office/inbox", `#/office/mission/${first.done}`, "#/ceo", "#/objectives"]) {
      await page.goto(`${h.url}/${hash}`);
      await going.waitFor();
    }
    assert.match(page.url(), /#\/office$/);
    const sidebar = page.getByRole("navigation", { name: "Orbit" });
    await button("Office", sidebar).waitFor();
    assert.equal(await button("CEO Chat", sidebar).count(), 0);
    for (const theme of THEMES)
      for (const [size, viewport] of Object.entries(VIEWPORTS)) {
        const small = await open({ user: h.user, viewport, theme });
        await small.page.goto(`${h.url}/#/office`);
        await region(`${NAME} is being deleted`, small.page).waitFor();
        assert.deepEqual([await controlProblemsOf(small.page), await widerOf(small.page)], [[], []], `${size}, ${theme}`);
        await small.context.close();
      }
  });

  await step("through a start of the server it goes on, and the page that was open says by itself that there is no company", async () => {
    await ctx.restart();
    await stands("Remove its employees' desks", "under way");
    ctx.sandbox.deleteAccountFails = null;
    await page.getByRole("form", { name: "Activate your company" }).waitFor({ timeout: 60_000 });
    for (const table of ["workforce.offices", "workforce.employees", "workforce.missions", "workforce.runs", "workforce.appointments"]) assert.equal(await ctx.h.sql(`SELECT count(*)::int AS n FROM ${table} WHERE account_id = $1`, [account]).then((r) => r[0].n), 0, table);
    assert.deepEqual(ctx.sandbox.sandboxesOf(account), []);
    // All a browser had to say of it is that for a moment nobody answered.
    assert.deepEqual(problems.filter((x) => !x.includes("net::ERR_")), []);
    problems.length = 0;
  });

  await step("nothing else of theirs went with it, and the record of what was done stays", async () => {
    await page.goto(`${ctx.h.url}/#/?settings=company`);
    await says("You have no company", dialog);
    const has = async (table) => (await ctx.h.sql(`SELECT count(*)::int AS n FROM ${table} WHERE account_id = $1`, [account]))[0].n;
    assert.equal(await has("app.ai_connections"), kept.connections);
    assert.ok((await has("governance.audit_events")) > kept.audit);
    await page.goto(`${ctx.h.url}/#/governance/audit`);
    await says(/^Office deleted: Công ty An: its 4 employees and everything else it held are gone\./);
  });

  await step("the same company again, by its name, and its CEO with it", async () => {
    await page.goto(`${ctx.h.url}/#/office`);
    const form = page.getByRole("form", { name: "Activate your company" });
    const name = form.getByRole("textbox", { name: /Company name/ });
    await keys.to(name);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(NAME);
    await keys.press(button("Activate the company", form));
    await says("Nobody works here yet");
    await keys.press(button("Open the workforce").first());
    await keys.press(button("Hire CEO").first());
    const wizard = page.getByRole("dialog", { name: "Hire CEO" });
    await keys.write(wizard.getByRole("textbox", { name: /^Name/ }), "Mai");
    for (const ready of [/Role title/, null, null]) {
      await keys.press(button("Next", wizard));
      if (ready !== null) await wizard.getByRole("textbox", { name: ready }).waitFor();
    }
    await wizard.getByRole("radio").first().waitFor();
    await keys.press(button("Next", wizard));
    await keys.press(button("Hire & appoint CEO", wizard));
    await wizard.waitFor({ state: "detached" });
    const roster = await ctx.eventually(async () => ok(await ctx.h.owner.get("/api/office/roster"), "the office"), (r) => r.ceo !== null, 30_000);
    assert.deepEqual([roster.office.name, roster.office.deletion, roster.counts.employees], [NAME, null, 1]);
    await button("CEO Chat", page.getByRole("navigation", { name: "Orbit" })).waitFor();
  });

  await step("its first mission is done, by somebody new of the same name", async () => {
    const again = new Org(ctx, await ctx.h.browser());
    again.connection = first.org.connection;
    await again.hire("Lan", { title: "Analyst" });
    await again.ready();
    const mission = await again.mission("Quarter in numbers", "[over-hands-in] Put the quarter in numbers.", { kind: "employee", name: "Lan" });
    await ctx.eventually(() => again.missionDetail(mission), (m) => m.assignments[0]?.state === "AWAITING_ACCEPTANCE", 30_000);
    await page.goto(`${ctx.h.url}/#/office/mission/${mission}/handoffs`);
    await keys.press(page.getByRole("button", { name: "Accept…" }));
    const accept = page.getByRole("dialog", { name: "Accept revision 1?" });
    await keys.press(accept.getByRole("button", { name: "Accept revision 1" }));
    await accept.waitFor({ state: "detached" });
    await ctx.eventually(() => again.missionDetail(mission), (m) => m.state === "completed", 30_000);
  });

  await step("Bảo's company is as it was, and works on", async () => {
    const other = await open({ user: await ctx.h.account("bao") });
    await other.page.goto(`${ctx.h.url}/#/office/workforce`);
    for (const name of ["Mai", "Hùng", "Lan", "Tú"]) await other.page.getByRole("button", { name, exact: true }).first().waitFor();
    const b = await ctx.h.signIn("bao");
    const root = async (id) => ok(await b.get(`/api/missions/${id}`), "a mission of Bảo's").assignments[0];
    assert.deepEqual([(await root(theirs.done)).state, ctx.sandbox.sandboxesOf(b.accountId).length], ["AWAITING_ACCEPTANCE", 4]);
    // What was being done there stopped with the server, as anything does, and is done again once it is asked for.
    const stopped = await root(theirs.open);
    assert.match(stopped.reason, /Orbit Web was shut down while this attempt ran/);
    ok(await b.send("POST", `/api/assignments/${stopped.id}/retry`, {}, { "if-match": `"${stopped.version}"` }), "done again");
    await ctx.eventually(() => root(theirs.open), (a) => a.state === "RUNNING", 30_000);
  });
}
