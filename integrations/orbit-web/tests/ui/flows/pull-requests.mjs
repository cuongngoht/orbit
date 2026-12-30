// THE FACTORY'S PULL REQUESTS (0.9.0, F8), as the owner of a company lives them. They say what the work of a project may do to
// its repository; from then on a verified change comes to them as the very pull request it would be, and what they approve is
// there once: its branch, then itself, read back at the commit that was verified. An answer that got lost on the way never
// makes a second one: Orbit Web looks what is there, and where it cannot tell, they say what becomes of it. The repository is
// a real one, and so is everything that is pushed to it.
import assert from "node:assert/strict";
import { adds, factoryOf } from "../lib/factory.mjs";
import { ok, Org } from "../lib/org.mjs";

const TOTALS = "export const totals = (rows) => rows.reduce((sum, row) => sum + row, 0);\n";

export default async function pullRequests({ ctx, open, step }) {
  const { h } = ctx;
  const org = new Org(ctx);
  await org.start("Kite Commerce");
  const office = await factoryOf(ctx, org);
  const { place } = office;

  const { page } = await open({ user: h.user });
  const region = (name) => page.getByRole("region", { name, exact: true });
  const panel = region("Pull request").first();
  const says = (text) => panel.getByText(text, { exact: typeof text === "string" }).first().waitFor();
  const press = (name) => panel.getByRole("button", { name }).click();
  const mission = async (fae) => (await office.order(fae.orderId)).missionId;
  const toWork = async (fae) => {
    await page.goto(`${h.url}/#/office/mission/${await mission(fae)}`);
    await panel.waitFor();
  };
  const confirm = async (title, go) => {
    const ask = page.getByRole("alertdialog", { name: title });
    await ask.getByRole("button", { name: go, exact: true }).click();
    await ask.waitFor({ state: "detached" });
  };
  // So many minutes of the server's clock, one after another, and what is due at each.
  const pass = async (minutes) => {
    for (let i = 0; i < minutes; i += 1) {
      ctx.clock.ahead += 61_000;
      await ctx.minute();
    }
  };
  let project = null;
  // The engineer, at a new order of the project: a change of its own on a branch of its own, verified, and proposed.
  const asks = async (objective, branch, file, words) => {
    const fae = await office.engineer({ project, objective });
    const change = await fae.verified(branch, adds(file, TOTALS.replace("totals", file)));
    const answer = await fae.propose({ commitMessage: words.title, ...words });
    assert.equal(answer.isError, false, answer.text);
    return { fae, branch, change, answer: answer.text };
  };
  // One branch of it, one pull request, both at the commit that was verified -- however often it was sent for.
  const madeOnce = (one, pushes = 1) => {
    const out = place.out(one.branch);
    assert.deepEqual([out.pushes, out.pulls.length, out.pulls[0]?.headCommit], [pushes, 1, out.tip]);
    assert.equal(place.git.git("rev-parse", `${one.branch}^{tree}`), one.change.tree);
  };
  const projects = region("Project bindings");
  const toProjects = async () => {
    await page.goto(`${h.url}/#/office/company/integrations`);
    await projects.waitFor();
  };

  await step("a project says which repository its work may use, and how far a change may go: each pull request waits for them", async () => {
    await toProjects();
    await projects.getByText(/No project binding yet/).waitFor();
    await projects.getByRole("button", { name: "New binding" }).click();
    const form = page.getByRole("form", { name: "A new project binding" });
    await form.getByRole("button", { name: "Create binding" }).click();
    await form.getByText("Give it a name.").waitFor();
    await form.getByRole("textbox", { name: "Name" }).fill("Tools");
    await form.getByRole("checkbox", { name: "acme/tools" }).check();
    await form.getByRole("textbox", { name: "What each new branch begins with" }).fill("orbit/");
    await form.getByRole("switch", { name: "Let a change touch what is held apart, and ask me each time" }).click();
    await form.getByRole("button", { name: "Create binding" }).click();
    await projects.getByRole("status").getByText("Tools was created.").waitFor();
    const row = projects.getByRole("listitem", { name: "Tools" });
    for (const text of ["acme/tools", "each repository's default branch", "orbit/", "Each one waits for you"]) await row.getByText(text, { exact: true }).waitFor();
    [project] = ok(await org.b.get("/api/factory/bindings"), "the projects");
  });

  let first = null;
  await step("a verified change comes to them as the pull request it would be, and nothing of it is at GitHub yet", async () => {
    first = await asks("Totals must agree in every export", "orbit/totals", "totals", { title: "Sum the totals once", body: "Every export sums its totals the same way.\n\nThe test proves it." });
    assert.match(first.answer, /^Proposed, and it waits for a person/);
    await page.goto(`${h.url}/#/office/inbox`);
    await page.getByRole("heading", { name: "Approvals that wait for you" }).waitFor();
    const it = region("The pull request it would open");
    await it.getByText("Sum the totals once", { exact: true }).waitFor();
    await it.getByText("acme/tools · orbit/totals onto trunk").waitFor();
    await it.getByText("You are asked because this installation opens none without a person's approval.").waitFor();
    await it.getByRole("link", { name: "Open its work" }).click();
    await says("Waits for you");
    await says(new RegExp(`tree ${first.change.tree.slice(0, 12)} · on ${first.change.base.slice(0, 12)}$`));
    assert.deepEqual([place.out("orbit/totals"), place.writes()], [{ pushes: 0, tip: null, pulls: [] }, []]);
  });

  await step("they read its description and the change itself, approve that, and it is there once, at the commit that was verified", async () => {
    await panel.getByRole("link", { name: "Open its approval" }).click();
    const it = region("The pull request it would open");
    await it.getByText(/^Its description \(\d+ lines\)$/).click();
    await region("Its description").getByText(/Every export sums its totals the same way/).waitFor();
    await page.getByText(/^The change itself \(/).click();
    await region("The change itself").getByText(/export const totals/).waitFor();
    await page.getByRole("button", { name: "Approve…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(/Orbit Web then makes the branch and opens the pull request itself/).waitFor();
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText("Carried out").waitFor();
    await toWork(first.fae);
    await says("Open");
    const [out] = place.pulls();
    assert.equal(await panel.getByRole("link", { name: `Open #${out.number} in GitHub` }).getAttribute("href"), `https://github.com/acme/tools/pull/${out.number}`);
    assert.equal(await panel.getByRole("button").count(), 0, "there is nothing more to do about it here");
    madeOnce(first);
  });

  await step("GitHub is gone the moment its branch was sent: the page says nobody knows, and a minute later that it is open -- once", async () => {
    const one = await asks("The header must be bold", "orbit/header", "header", { title: "Make the header bold" });
    await toWork(one.fae);
    await says("Waits for you");
    // The answer to the push is lost, and so is the look that is taken right after it.
    place.loses("push", "lose");
    ctx.github.fault((a) => a.method === "GET" && a.url.pathname === "/repos/acme/tools/pulls" && place.out("orbit/header").pushes === 1, "drop");
    ok(await office.approve((await office.pull(one.fae.orderId)).approvalId), "approved");
    await says("Not known yet");
    await says(/does not send it a second time by itself/);
    await pass(1);
    // Nobody pressed anything: the page that was open says it by itself.
    await says("Open");
    madeOnce(one);
  });

  await step("one that never got there is theirs to say: Needs me leads to it, a look says what is there, and they go on with it", async () => {
    const one = await asks("The footer must be plain", "orbit/footer", "footer", { title: "Make the footer plain" });
    place.loses("push", "drop");
    ok(await office.approve((await office.pull(one.fae.orderId)).approvalId), "approved");
    await ctx.eventually(() => office.pull(one.fae.orderId), (p) => p.status === "unknown", 20_000);
    await pass(8);
    await page.goto(`${h.url}/#/office/today`);
    await page.getByRole("link", { name: /^Say what becomes of it: Say what becomes of a pull request: orbit\/footer on acme\/tools$/ }).waitFor();
    await page.goto(`${h.url}/#/office/inbox`);
    const item = page.getByRole("listitem", { name: "Say what becomes of a pull request: orbit/footer on acme/tools" });
    await item.getByRole("button", { name: "Say what becomes of it" }).click();
    await says("Needs you");
    await press("Look there now");
    await panel.getByRole("status").getByText(/^Nothing of it is on acme\/tools/).waitFor();
    assert.equal(place.out("orbit/footer").tip, null, "looking writes nothing");
    await press("Go on with it…");
    await page.getByRole("alertdialog").getByText(/What is missing it then makes: the branch orbit\/footer, and the pull request\./).waitFor();
    await confirm("Go on with it?", "Go on");
    await says("Open");
    madeOnce(one, 2);
    await page.goto(`${h.url}/#/office/inbox`);
    await page.getByRole("heading", { name: "Needs me" }).first().waitFor();
    await item.waitFor({ state: "detached" });
  });

  await step("trunk has moved since it was verified: approving it is refused with why, and nothing is sent", async () => {
    const one = await asks("Dates must be ISO dates", "orbit/dates", "dates", { title: "Write dates as ISO dates" });
    place.git.commit("trunk", { "CHANGELOG.md": "# Changes\n" }, "Somebody else's change");
    await page.goto(`${h.url}/#/governance/approvals/${(await office.pull(one.fae.orderId)).approvalId}`);
    await page.getByRole("button", { name: "Approve…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText(/^The approved action may no longer run as it stands now: The branch trunk is at [0-9a-f]{12} now, and the change was verified on [0-9a-f]{12}\.$/).waitFor();
    await toWork(one.fae);
    await says(/^The branch trunk is at [0-9a-f]{12} now, and the change was verified on [0-9a-f]{12}\.$/);
    assert.deepEqual(place.out("orbit/dates"), { pushes: 0, tip: null, pulls: [] });
  });

  await step("they call one off, saying why, and later have the same one put before them again", async () => {
    const one = await asks("Names must be sorted", "orbit/names", "names", { title: "Sort the names" });
    const before = (await office.pull(one.fae.orderId)).approvalId;
    await toWork(one.fae);
    await press("Call it off…");
    await page.getByRole("alertdialog").getByRole("textbox", { name: "Why (optional)" }).fill("After the release");
    await confirm("Call it off?", "Call it off");
    await says("Not opened");
    await says(/After the release/);
    await ctx.eventually(() => office.approval(before), (a) => a.state === "expired", 20_000);
    await press("Put it before me again");
    await says("Waits for you");
    const again = await office.pull(one.fae.orderId);
    assert.notEqual(again.approvalId, before);
    ok(await office.approve(again.approvalId), "approved");
    await says("Open");
    madeOnce(one);
  });

  await step("the project lets a verified one go by itself, once this installation does too -- and never one that touches what is held apart", async () => {
    await toProjects();
    await projects.getByRole("button", { name: "Change Tools" }).click();
    const form = page.getByRole("form", { name: "Change Tools" });
    await form.getByText(/This installation still asks you for each: whoever runs it sets ORBIT_WEB_FACTORY_AUTO_PR/).waitFor();
    await form.getByRole("switch", { name: "Open a verified pull request without asking me" }).click();
    await form.getByRole("button", { name: "Save" }).click();
    await projects.getByRole("status").getByText("Tools was changed.").waitFor();
    await projects.getByText("This installation asks you for each, though the project would let a verified one go").waitFor();
    office.lets(true);
    [project] = ok(await org.b.get("/api/factory/bindings"), "the projects");

    const one = await asks("Sums must be whole", "orbit/sums", "sums", { title: "Round the sums" });
    assert.match(one.answer, /^The pull request is open: https:\/\/github\.com\/acme\/tools\/pull\/\d+/);
    await toWork(one.fae);
    await says("Open");
    await says(/It went without your approval/);
    madeOnce(one);

    const fae = await office.engineer({ project, objective: "The build must be reproducible" });
    await fae.verified("orbit/build", { Dockerfile: "FROM scratch\n" });
    const answer = await fae.propose({ title: "Build it from nothing" });
    assert.match(answer.text, /^Proposed, and it waits for a person/);
    await page.goto(`${h.url}/#/governance/approvals/${(await office.pull(fae.orderId)).approvalId}`);
    const it = region("The pull request it would open");
    await it.getByText(/It touches files that are held apart:/).waitFor();
    await it.getByRole("listitem").getByText("Dockerfile", { exact: true }).waitFor();
    assert.deepEqual(place.out("orbit/build"), { pushes: 0, tip: null, pulls: [] });
    fae.leaves();
  });
}
