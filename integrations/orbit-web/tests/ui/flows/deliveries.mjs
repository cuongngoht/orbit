// WHAT CHECKS A DELIVERY OF THE FACTORY'S (0.9.0, F8), as the owner of a company lives it. They name the checks that have to
// pass, out of what their repository has. From then on a pull request says by itself whose move it is; a result whose checks
// are not over is not theirs to decide on yet; what failed is sent back with where it failed; and what they accept is one
// commit, checked as it is. A green check of another commit counts for nothing, and neither does anybody's word for one.
//
// The repository is a real one, and so are the commits that are checked. What runs on them at GitHub and in Azure DevOps is
// started and ended here, and Orbit Web only ever reads it.
import assert from "node:assert/strict";
import { adds, checksOf, factoryOf } from "../lib/factory.mjs";
import { ok, Org } from "../lib/org.mjs";

const SUMS = "export const totals = (rows) => rows.reduce((sum, row) => sum + row, 0);\n";
const twelve = (commit) => commit.slice(0, 12);

// The page of one delivery, whoever is at it.
const standsOn = (page) => {
  const region = (name) => page.getByRole("region", { name, exact: true }).first();
  const checks = region("Checks");
  return {
    way: region("Where it stands"),
    checks,
    pull: region("Pull request"),
    // One check, with what is said of it.
    check: async (name, ...says) => {
      const one = checks.getByRole("listitem", { name, exact: true });
      for (const text of says) await one.getByText(text).first().waitFor();
    },
    step: (text) => region("Where it stands").getByRole("listitem").filter({ hasText: text }).waitFor(),
  };
};

export default async function deliveries({ ctx, open, step }) {
  const { h } = ctx;
  const org = new Org(ctx);
  await org.start("Kite Commerce");
  const office = await factoryOf(ctx, org);
  const { place } = office;
  office.lets(true);
  const { ci, lint } = checksOf(place);

  const { page } = await open({ user: h.user });
  const { way, checks, pull, check, step: at } = standsOn(page);
  const region = (name) => page.getByRole("region", { name, exact: true });
  const toMission = async (one, tab = "") => {
    await page.goto(`${h.url}/#/office/mission/${one.missionId}${tab}`);
    await way.waitFor();
  };
  // So many minutes of the server's clock, one after another, and what is due at each.
  const pass = async (minutes) => {
    for (let i = 0; i < minutes; i += 1) {
      ctx.clock.ahead += 61_000;
      await ctx.minute();
    }
  };
  // The engineer's change, verified, whose pull request opened by itself.
  const opened = async (from, fae, change, words) => {
    const answer = await fae.propose({ commitMessage: words.title, ...words });
    assert.match(answer.text, /^The pull request is open: https:/, answer.text);
    const [{ missionId }, p] = [await from.order(fae.orderId), await from.pull(fae.orderId)];
    return { fae, change, missionId, orderId: fae.orderId, number: p.number, head: p.headCommit };
  };
  const asks = async (from, project, objective, branch, file, title) => {
    const fae = await from.engineer({ project, objective });
    return opened(from, fae, await fae.verified(branch, adds(file, SUMS.replace("totals", file))), { title });
  };
  const handsIn = async (one, summary) => {
    const r = await one.fae.handsIn({ summary });
    assert.equal(r.isError, false, r.text);
  };
  const accept = async (of, revision) => {
    await of.getByRole("article", { name: `Revision ${revision}`, exact: true }).getByRole("button", { name: "Accept…" }).click();
    const dialog = of.getByRole("dialog", { name: `Accept revision ${revision}?` });
    const said = await dialog.innerText();
    await dialog.getByRole("button", { name: `Accept revision ${revision}` }).click();
    await dialog.waitFor({ state: "detached" });
    return said;
  };
  let project = null;

  await step("they choose which checks have to pass out of what their repository has, and hold one to the version that is there", async () => {
    await page.goto(`${h.url}/#/office/company/integrations`);
    const projects = region("Project bindings");
    await projects.getByRole("button", { name: "New binding" }).click();
    const form = page.getByRole("form", { name: "A new project binding" });
    await form.getByText("Choose a repository first: its checks are chosen from what it has.").waitFor();
    await form.getByRole("textbox", { name: "Name" }).fill("Tools");
    await form.getByRole("checkbox", { name: "acme/tools" }).check();
    const has = form.getByRole("group", { name: "Checks in acme/tools" });
    await has.getByRole("checkbox", { name: "CI · .github/workflows/ci.yml" }).check();
    await has.getByRole("checkbox", { name: /^Count only the version that is there now \([0-9a-f]{12}\)$/ }).check();
    await has.getByRole("checkbox", { name: "Lint · .github/workflows/lint.yml" }).check();
    await form.getByRole("textbox", { name: "What each new branch begins with" }).fill("orbit/");
    await form.getByRole("switch", { name: "Open a verified pull request without asking me" }).click();
    await form.getByRole("button", { name: "Create binding" }).click();
    await projects.getByRole("status").getByText("Tools was created.").waitFor();
    const version = place.git.git("rev-parse", `${place.base}:.github/workflows/ci.yml`);
    await projects.getByRole("listitem", { name: "Tools" }).getByText(`CI (only version ${twelve(version)}), Lint`, { exact: true }).waitFor();
    [project] = ok(await org.b.get("/api/factory/bindings"), "the projects");
    assert.deepEqual(project.config.requiredWorkflows.map((w) => [w.workflowId, w.revision]), [[ci.workflowId, version], [lint.workflowId, null]]);
  });

  let first = null;
  let red = null;
  await step("its pull request is open: once Orbit Web has asked GitHub for its checks it is GitHub's move, each told apart, on the commit that was verified", async () => {
    first = await asks(office, project, "Totals must agree in every export", "orbit/totals", "totals", "Sum the totals once");
    await toMission(first);
    await way.getByText("Orbit Web's move", { exact: true }).waitFor();
    await way.getByText("Read its checks.").waitFor();
    for (const text of ["Verification here: done", "Branch: done", "Pull request: done", "Checks: under way", "Acceptance: not yet"]) await at(text);
    await checks.getByText(`On commit ${twelve(first.head)}`).waitFor();
    for (const name of ["CI", "Lint"]) await check(name, "Not read yet");

    await pass(1);
    await way.getByText("GitHub's move", { exact: true }).waitFor();
    await way.getByText("Finish the checks that have to pass.").waitFor();
    for (const name of ["CI", "Lint"]) await check(name, "No run yet");

    red = place.starts(ci, { number: first.number });
    place.ran(lint, { number: first.number });
    await pass(2);
    // Nobody pressed anything: the page that was open says it by itself.
    await check("CI", "Running", /^Run \d+ · /);
    await check("Lint", "Passed", "On a merge of this commit onto the one it was verified on.");
  });

  await step("handed in while they run, it waits for GitHub on their day; and accepting it is refused with what is missing", async () => {
    await handsIn(first, "Every export sums its totals the same way now.");
    await page.goto(`${h.url}/#/office/today`);
    const row = region("Waiting").getByRole("listitem").filter({ has: page.getByRole("link", { name: "Review revision 1" }) });
    await row.getByText(/GitHub's move/).waitFor();
    await toMission(first, "/handoffs");
    const result = page.getByRole("article", { name: "Revision 1", exact: true });
    await result.getByText(/^It is not PR & CI Verified yet: waiting for CI \(run \d+: \w+\)\. If you accept it, Orbit Web reads it once more/).waitFor();
    assert.match(await accept(page, 1), new RegExp(`What you accept is commit ${twelve(first.head)}, as Orbit Web finds its pull request and its checks when you press\\.`));
    await result.getByText(/^It cannot be accepted as PR_VERIFIED yet: waiting for CI \(run \d+: \w+\)\.$/).waitFor();
    assert.equal((await office.order(first.orderId)).state === "ACCEPTED", false);
  });

  await step("one fails: the page says so, Needs me says so, and it goes back with which check failed, on what, and where", async () => {
    place.ends(red, "failed");
    await pass(2);
    await check("CI", "Failed", /^Run \d+ · failure/);
    await way.getByText("Your move", { exact: true }).waitFor();
    await way.getByText("Send it back with what must change, or call the work off.").waitFor();
    const run = await checks.getByRole("link", { name: "Open CI in GitHub" }).getAttribute("href");
    assert.match(run, /^https:\/\/github\.com\/acme\/tools\/actions\/runs\/\d+/);

    await page.goto(`${h.url}/#/office/inbox`);
    const waits = page.getByRole("listitem", { name: "Review revision 1" });
    await waits.getByText(/Checks: CI \(run \d+: failure\) did not pass/).waitFor();
    await waits.getByRole("button", { name: "Review the result" }).click();
    const result = page.getByRole("article", { name: "Revision 1", exact: true });
    await result.getByRole("button", { name: "Request revision" }).click();
    const must = result.getByRole("textbox", { name: /What must change/ });
    assert.match(await must.inputValue(), new RegExp(`^CI did not pass on commit ${twelve(first.head)} \\(Run \\d+ · failure\\): ${run}$`));
    await must.press("End");
    await must.pressSequentially("\nAn empty export is a total of 0.");
    await result.getByRole("button", { name: "Send the request" }).click();
    await result.getByText("Revision requested").first().waitFor();
  });

  let second = null;
  await step("mended, it is another commit: nothing that ran on the one before counts for it, not even green", async () => {
    const fae = await office.engineerOf(await office.order(first.orderId));
    fae.branch = "orbit/totals";
    const change = await fae.verifiedAgain({ "totals.mjs": SUMS.replace("rows.reduce", "(rows ?? []).reduce") }, "An empty export");
    second = await opened(office, fae, change, { title: "Sum the totals once", headBranch: "orbit/totals-2" });
    assert.notEqual(second.head, first.head);
    place.again(red);
    place.ends(red, "passed");
    await pass(1);
    await checks.getByText(`On commit ${twelve(second.head)}`).waitFor();
    for (const name of ["CI", "Lint"]) await check(name, "No run yet");
    await pull.getByText(`Others of this work`).waitFor();
    await pull.getByRole("link", { name: `#${first.number}` }).waitFor();

    // They do not wait for the next reading.
    for (const c of [ci, lint]) place.ran(c, { number: second.number });
    await checks.getByRole("button", { name: "Read them now" }).click();
    await checks.getByRole("status").getByText(`Its checks: CI, Lint passed on ${twelve(second.head)}.`).waitFor();
    for (const name of ["CI", "Lint"]) await check(name, "Passed");
    await way.getByText("The engineer's move", { exact: true }).waitFor();
  });

  await step("now it is theirs to decide on, and what they accept is that commit; whatever its checks come to later, it was accepted", async () => {
    const writes = place.writes().length;
    await handsIn(second, "An empty export is a total of 0 now.");
    await page.goto(`${h.url}/#/office/today`);
    const row = region("Needs your decision").getByRole("listitem").filter({ has: page.getByRole("link", { name: "Review revision 2" }) });
    await row.getByRole("link", { name: /^Review the result/ }).click();
    await way.getByText("Accept it, or send it back.").waitFor();
    assert.equal(await page.getByText(/It is not PR & CI Verified yet/).count(), 0);
    assert.match(await accept(page, 2), new RegExp(`What you accept is commit ${twelve(second.head)}, `));
    await way.getByText("It was accepted.").waitFor();
    await at("Acceptance: done");
    await at("Company record: done");

    place.ran(ci, { number: second.number }, "failed");
    await pass(3);
    await page.reload();
    await way.getByText("It was accepted.").waitFor();
    await check("CI", "Passed");
    assert.equal(place.writes().length, writes, "nothing was written at GitHub to know all this");
  });

  await step("somebody pushed to its branch before they pressed: what was verified is not what is there, so nothing is accepted", async () => {
    const one = await asks(office, project, "Dates must be ISO dates", "orbit/dates", "dates", "Write dates as ISO dates");
    for (const c of [ci, lint]) place.ran(c, { number: one.number });
    await pass(1);
    await handsIn(one, "Every date is an ISO date now.");
    await toMission(one, "/handoffs");
    await way.getByText("Accept it, or send it back.").waitFor();
    const pushed = place.git.commit("orbit/dates", { "sneaked.mjs": "export const sneaked = 1;\n" }, "One more thing");
    await accept(page, 1);
    await page.getByRole("article", { name: "Revision 1", exact: true }).getByText(`It cannot be accepted as PR_VERIFIED yet: the pull request is not what was verified any more: its branch is at ${twelve(pushed)} now, and ${twelve(one.head)} is what was verified.`, { exact: true }).waitFor();
    await checks.getByText("Not what was verified", { exact: true }).waitFor();
    await way.getByText("Put the pull request back as it was verified, or have the work done again.").waitFor();
    assert.equal((await office.order(one.orderId)).state === "ACCEPTED", false);
  });

  await step("the same in Azure DevOps: a pipeline is chosen, its build of exactly the two counts, and that very commit is accepted", async () => {
    const lee = await h.as("lee", { fullName: "Lee Dang" });
    const northside = new Org(ctx, lee);
    await northside.start("Northside Web");
    const web = await factoryOf(ctx, northside, "azure");
    const build = web.place.check("Web CI");
    await web.binding({ branchPrefix: "orbit/", automaticPullRequests: true }, "Web");
    const theirs = await open({ user: await h.account("lee") });
    const on = standsOn(theirs.page);
    await theirs.page.goto(`${h.url}/#/office/company/integrations`);
    const projects = theirs.page.getByRole("region", { name: "Project bindings", exact: true });
    await projects.getByRole("listitem", { name: "Web" }).getByText("None named: no pull request of its work can be accepted").waitFor();
    await projects.getByRole("button", { name: "Change Web" }).click();
    const form = theirs.page.getByRole("form", { name: "Change Web" });
    await form.getByRole("group", { name: /^Checks in / }).getByRole("checkbox", { name: `Web CI · ${build.path}` }).check();
    await form.getByRole("button", { name: "Save" }).click();
    await projects.getByRole("listitem", { name: "Web" }).getByText("Web CI", { exact: true }).waitFor();
    const [named] = ok(await lee.get("/api/factory/bindings"), "their projects");

    const one = await asks(web, named, "The page title must name the shop", "orbit/title", "title", "Name the shop in the page title");
    await theirs.page.goto(`${h.url}/#/office/mission/${one.missionId}/handoffs`);
    await on.way.getByText("Orbit Web's move", { exact: true }).waitFor();
    await pass(1);
    await on.way.getByText("Azure DevOps's move", { exact: true }).waitFor();
    web.place.ran(build, { number: one.number });
    await handsIn(one, "The title of each page begins with the name of the shop.");
    await on.checks.getByRole("button", { name: "Read them now" }).click();
    await on.check("Web CI", "Passed", "On a merge of this commit onto the one it was verified on.");
    assert.match(await on.checks.getByRole("link", { name: "Open Web CI in Azure DevOps" }).getAttribute("href"), /^https:\/\/dev\.azure\.com\/Fabrikam\/Fiber\/_build\/results\?buildId=\d+/);
    assert.match(await accept(theirs.page, 1), new RegExp(`What you accept is commit ${twelve(one.head)}, `));
    await on.way.getByText("It was accepted.").waitFor();
  });
}
