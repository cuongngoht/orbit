// MICROSOFT TEAMS (0.9.0, F9), as the person who set Orbit Web up goes through it: the app they registered is entered, the
// certificate Orbit Web made is downloaded and put on it, and only then are there accounts to add. One is their own
// organization's; the other's lets nobody allow an app by themselves, so its administrator does, from the link they were
// sent and without an account here. One account then signs its person in to Orbit Web, and a stranger's does not. Another
// certificate takes the first one's place without anybody signing in again; and once the app is removed, nothing of Teams
// is left.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { microsoftPages, REDIRECT } from "../lib/microsoft.mjs";

export default async function teams({ ctx, open, step }) {
  const { h, microsoft } = ctx;
  const contoso = microsoft.directory("Contoso");
  const fabrikam = microsoft.directory("Fabrikam", { asksAnAdministrator: true });
  const ann = microsoft.person(contoso, "ann@contoso.example", "Ann Nguyen");
  const annThere = microsoft.person(fabrikam, "ann@fabrikam.example", "Ann Nguyen");
  const guest = microsoft.person(contoso, "guest@contoso.example", "A Guest");
  // Who is at Microsoft's page when the browser comes there.
  let person = ann;

  const { context, page } = await open({ user: h.user });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(h.url).origin });
  await microsoftPages(context, ctx, (address) => microsoft.signIn(address, person));
  const card = page.getByRole("region", { name: "Microsoft Teams" });
  const row = (login) => card.getByRole("listitem", { name: login });
  const button = (name, within = card) => within.getByRole("button", { name, exact: true });
  const add = async (login) => {
    await card.getByRole("textbox", { name: "E-mail (optional)" }).fill(login);
    await button("Add account at Microsoft").click();
  };
  const upload = async (app) => {
    const [download] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: /^Download orbit-/ }).click()]);
    assert.equal(download.suggestedFilename(), `orbit-${app.clientId.slice(0, 8)}.cer`);
    microsoft.upload(app, await readFile(await download.path()));
    await button("I uploaded it: check").click();
  };

  await step("before the app is entered, nothing of Teams is offered", async () => {
    await page.goto(`${h.url}/#/settings/connections`);
    await card.getByText("Step 1 of 3").waitFor();
    assert.equal(await button("Add account at Microsoft").count(), 0);
    await card.getByText(REDIRECT(ctx.publicOrigin)).waitFor();
  });

  const app = microsoft.register(contoso, REDIRECT(ctx.publicOrigin));
  await step("the app's two IDs are entered, and Orbit Web makes the certificate", async () => {
    await card.getByRole("textbox", { name: "Application (client) ID" }).fill(app.clientId);
    await card.getByRole("textbox", { name: "Directory (tenant) ID" }).fill(contoso.id);
    await button("Save and make the certificate").click();
    await card.getByText("Step 2 of 3").waitFor();
  });

  await step("before it is on the app Microsoft says so; once it is, there are accounts to add", async () => {
    await button("I uploaded it: check").click();
    await card.getByRole("status").getByText(/certificate/i).waitFor();
    assert.equal(await button("Add account at Microsoft").count(), 0);
    await upload(app);
    await card.getByText("Ready", { exact: true }).waitFor();
    await button("Add account at Microsoft").waitFor();
  });

  await step("an account is added at Microsoft, and the page it comes back to finishes it", async () => {
    await add("ann@contoso.example");
    await card.getByText("Ann Nguyen (ann@contoso.example) is connected.").waitFor();
    await row("ann@contoso.example").getByText("Connected", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).search, "", "what Microsoft sent is not left in the address");
    /* global window -- run in the page (page.evaluate), where it is defined */
    assert.equal(await page.evaluate(() => window.sessionStorage.length), 0, "nor in the browser");
  });

  await step("another organization's administrator allows it once, from a link and with no account here", async () => {
    person = annThere;
    await add("ann@fabrikam.example");
    await card.getByText(/administrator/).first().waitFor();
    assert.equal(await row("ann@fabrikam.example").count(), 0);
    await button("Copy the approval link").click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    const theirs = await open({ user: null });
    await microsoftPages(theirs.context, ctx, (address) => microsoft.approve(address, fabrikam));
    await theirs.page.goto(link);
    await theirs.page.getByText(/Orbit Web is allowed for your organization/).waitFor();
    assert.equal(new URL(theirs.page.url()).search, "");
    await theirs.context.close();
    await add("ann@fabrikam.example");
    await row("ann@fabrikam.example").getByText("Connected", { exact: true }).waitFor();
    assert.equal(await row("ann@contoso.example").count(), 1);
  });

  await step("one account is let in to Orbit Web, with the password", async () => {
    await row("ann@contoso.example").getByRole("switch", { name: "Also signs me in to Orbit Web: ann@contoso.example" }).click();
    const ask = page.getByRole("dialog", { name: /sign you in to Orbit Web/ });
    await ask.getByLabel("Your Orbit Web password").fill(h.user.password);
    await button("Let it sign me in", ask).click();
    await ask.waitFor({ state: "detached" });
    await row("ann@contoso.example").getByRole("switch", { name: "Also signs me in to Orbit Web: ann@contoso.example", checked: true }).waitFor();
  });

  const signOut = async () => {
    await page.goto(`${h.url}/#/settings/account`);
    await page.getByRole("region", { name: "Ways to sign in" }).getByText("Microsoft: ann@contoso.example").waitFor();
    await page.getByRole("button", { name: "Sign out of this browser" }).click();
    await page.getByRole("heading", { name: "Sign in to Orbit Web" }).waitFor();
  };
  await step("signed out, that account opens Orbit Web where the person was; nobody else's does", async () => {
    await signOut();
    person = guest;
    await page.getByRole("button", { name: "Sign in with Microsoft" }).click();
    await page.getByRole("status").waitFor();
    await page.getByRole("textbox", { name: "Username" }).waitFor();
    person = ann;
    await page.goto(`${h.url}/#/office/today`);
    await page.getByRole("button", { name: "Sign in with Microsoft" }).click();
    await page.getByRole("heading", { name: "Office · Today" }).waitFor();
    assert.equal(new URL(page.url()).hash, "#/office/today");
  });

  await step("another account of this installation uses the app and sees neither it nor anybody's accounts", async () => {
    const ben = await h.account("ben");
    const his = await open({ user: ben });
    await his.page.goto(`${h.url}/#/settings/connections`);
    const teamsOf = his.page.getByRole("region", { name: "Microsoft Teams" });
    await teamsOf.getByText("Ready", { exact: true }).waitFor();
    const said = await teamsOf.innerText();
    assert.ok(!said.includes(app.clientId.slice(0, 8)) && !said.includes("contoso"), said);
    assert.equal(await button("Manage the Microsoft app", teamsOf).count(), 0);
    await his.context.close();
  });

  await step("another certificate takes the first one's place, and nobody signs in again", async () => {
    const before = microsoft.renewed.length;
    await page.goto(`${h.url}/#/settings/connections`);
    await button("Manage the Microsoft app").click();
    await button("Make another certificate").click();
    await card.getByRole("region", { name: "Another certificate" }).waitFor();
    await card.getByText("Ready", { exact: true }).waitFor();
    await upload(app);
    await card.getByRole("region", { name: "Another certificate" }).waitFor({ state: "detached" });
    await row("ann@contoso.example").getByRole("button", { name: /^More for/ }).click();
    await page.getByRole("menuitem", { name: "Check now" }).click();
    await ctx.eventually(async () => microsoft.renewed.length, (n) => n > before, 10_000);
    await row("ann@contoso.example").getByText("Connected", { exact: true }).waitFor();
    assert.equal(app.certificates.length, 2);
  });

  await step("the app is removed: its accounts go with it, nothing of Teams is offered, and the password opens Orbit Web", async () => {
    await button("Remove the app…").click();
    const ask = page.getByRole("alertdialog", { name: "Remove the Microsoft app?" });
    await ask.getByText(/2 Teams accounts/).waitFor();
    await button("Remove the app", ask).click();
    await card.getByText("Step 1 of 3").waitFor();
    assert.equal(await button("Add account at Microsoft").count(), 0);
    const earlier = page.getByRole("region", { name: "Earlier connections" });
    for (const login of ["ann@contoso.example", "ann@fabrikam.example"]) await earlier.getByText(new RegExp(`Microsoft Teams as ${login}`)).waitFor();
    const out = await open({ user: null });
    await out.page.goto(`${h.url}/#/`);
    await out.page.getByRole("textbox", { name: "Username" }).waitFor();
    assert.equal(await out.page.getByRole("button", { name: "Sign in with Microsoft" }).count(), 0);
  });
}
