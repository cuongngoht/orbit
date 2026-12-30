// A RULE AND AN EMPLOYEE AT WORK ON A TEAMS CONVERSATION (0.9.0, F9), as the person whose account it is goes through it. They
// let the account send, let a department read one group chat, have Orbit Web listen to it, and write a rule. Colleagues write
// three messages one after another, and one piece of work comes of it. What the employee proposes to answer waits for the
// person, who puts it in their own words; it is sent once, as them, and the conversation is answered. The next time
// Microsoft gives no word of whether it took the message: it is looked for, never sent again by itself, and Orbit Today asks
// the person once nobody else can know. Taken back, what was let starts nothing more.
import assert from "node:assert/strict";
import { answering, answersIn, quiet, SAYS, TIMED_OUT, writes } from "../lib/conversations.mjs";
import { addAccount, Installation, microsoftPages } from "../lib/microsoft.mjs";
import { ok, Org } from "../lib/org.mjs";

const PROPOSED = "Build 4.2 is ready. Please check it before noon.";
const MINE = "Build 4.2 is ready. Can you both check it before noon? Thank you!";
const AGAIN = "It is build 4.2.1.";

export default async function conversations({ ctx, open, step }) {
  const { h, microsoft } = ctx;
  const b = h.owner;
  const contoso = microsoft.directory("Contoso");
  const ann = microsoft.person(contoso, "ann@contoso.example", "Ann Nguyen");
  const lan = microsoft.person(contoso, "lan@contoso.example", "Lan Pham");
  const binh = microsoft.person(contoso, "binh@contoso.example", "Binh Tran");
  const release = microsoft.chat("group", [ann, lan, binh], { topic: "Release 4" });
  microsoft.chat("oneOnOne", [ann, lan]);
  const its = new Installation(ctx);
  await its.entered(contoso);
  await its.works();
  await addAccount(ctx, b, ann);

  const org = new Org(ctx, b);
  await org.start("Contoso Shop");
  await org.department("Engineering");
  await org.hire("Mai", { department: "Engineering", title: "Release manager" });
  await org.ready();
  await org.appoint("manager", "Mai", "Engineering");
  const mai = answering(org);
  mai.says = () => PROPOSED;

  const { context, page } = await open({ user: h.user });
  await microsoftPages(context, ctx, (address) => microsoft.signIn(address, ann));
  const go = (hash) => page.goto(`${h.url}/${hash}`);
  const region = (name) => page.getByRole("region", { name, exact: true });
  const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");
  const settings = () => go("#/settings/connections");
  const today = () => go("#/office/today");
  const row = (group, title) => region(group).getByRole("listitem").filter({ has: page.getByRole("link", { name: title }) });
  const missions = async () => ok(await b.get("/api/missions?state=open"), "missions").missions;
  // What stands in the chat because Orbit Web wrote it there.
  const written = () => release.messages.filter((m) => m.through !== null).map((m) => [m.by.name, m.html]);
  const grants = region("ann@contoso.example");
  const letThem = async () => {
    await go(`#/office/department/${org.dept.Engineering}/conversations`);
    return grants.getByRole("switch", { name: "Let Engineering's members read conversations of ann@contoso.example" });
  };
  const message = region("The message it would send");

  await step("an account sends nothing for anybody until its person allows it at Microsoft, once they read what it means", async () => {
    await settings();
    const account = region("Microsoft Teams").getByRole("listitem", { name: "ann@contoso.example" });
    const sends = account.getByRole("switch", { name: "Send messages employees propose: ann@contoso.example" });
    assert.equal(await sends.isChecked(), false);
    assert.equal(await region("Messages employees proposed").count(), 0);
    await sends.click();
    const ask = account.getByRole("group", { name: "Send messages employees propose" });
    await ask.getByText(/once you approved its exact words/).waitFor();
    await ask.getByRole("button", { name: "Sign in to allow it" }).click();
    await page.getByText("Ann Nguyen (ann@contoso.example) is connected.").waitFor();
    assert.equal(await sends.isChecked(), true);
    await region("Messages employees proposed").getByText("No message here.").waitFor();
  });

  await step("a department reads nothing of it until a conversation is chosen for them, and then that one alone", async () => {
    await (await letThem()).click();
    await grants.getByText("Nothing is chosen yet.").waitFor();
    await grants.getByRole("button", { name: "Choose conversations" }).click();
    await grants.getByRole("checkbox", { name: /^Lan Pham/ }).waitFor();
    await grants.getByRole("checkbox", { name: /^Release 4/ }).click();
    await grants.getByRole("checkbox", { name: "May propose messages to these chats" }).click();
    await grants.getByRole("button", { name: "Save" }).click();
    await grants.getByText("Saved.", { exact: true }).waitFor();
    await grants.getByText(/^let read since/).waitFor();
  });

  await step("Orbit Web listens to that conversation, and says how it hears of what is written there", async () => {
    await go("#/office/automation/sources");
    await page.getByRole("button", { name: "New source" }).click();
    const form = region("New event source");
    await form.getByRole("textbox", { name: "Name" }).fill("Release chat");
    await form.getByRole("combobox", { name: "Kind" }).selectOption({ label: "Teams conversation" });
    await form.getByRole("combobox", { name: "Teams account" }).selectOption({ label: "ann@contoso.example" });
    const listed = form.getByRole("option", { name: /^Release 4 \(Group chat/ });
    await listed.waitFor({ state: "attached" });
    await form.getByRole("combobox", { name: "Conversation it listens to" }).selectOption(await listed.getAttribute("value"));
    await form.getByRole("button", { name: "Create source" }).click();
    const card = page.getByRole("listitem", { name: "Release chat" });
    await card.getByText("Group chat: Release 4, read as ann@contoso.example").waitFor();
    await card.getByText(/at once, when Microsoft says so/).waitFor();
  });

  const card = page.getByRole("listitem", { name: "Answers in Release 4" });
  await step("a rule has Engineering answer what they did not answer themselves; made, it is off, and what is written starts nothing", async () => {
    const [source] = ok(await b.get("/api/automation/sources"), "sources");
    await answersIn(org, source, "Engineering");
    await go("#/office/automation/rules");
    await page.getByRole("button", { name: "New rule", exact: true }).click();
    const form = region("New trigger rule");
    await form.getByRole("textbox", { name: "Name" }).fill("Answers in Release 4");
    await form.getByRole("combobox", { name: "Event source" }).selectOption({ label: "Release chat (Teams conversation)" });
    await form.getByRole("checkbox", { name: "TeamsMessageReceived" }).click();
    await form.getByRole("button", { name: "Add a condition" }).click();
    const only = form.getByRole("group", { name: "Condition 1" });
    await only.getByRole("textbox", { name: "Event field" }).fill("answered");
    await only.getByRole("combobox", { name: "Value kind" }).selectOption({ label: "True or false" });
    await only.getByRole("combobox", { name: "Value", exact: true }).selectOption({ label: "false" });
    await form.getByRole("combobox", { name: "Mission template" }).selectOption({ label: "Answer in Teams" });
    await form.getByRole("group", { name: "conversation" }).getByRole("textbox", { name: "Event field" }).fill("conversation.key");
    await form.getByText(/^What is written in Release 4 starts work only for somebody who may read it/).waitFor();
    await form.getByRole("combobox", { name: "Grant", exact: true }).selectOption({ label: "Answers in Teams" });
    await form.getByRole("button", { name: "Create rule" }).click();
    await card.getByText("Disabled", { exact: true }).waitFor();
    await writes(ctx, release, binh, "Good morning, all.");
    await quiet(ctx);
    assert.equal((await missions()).length, 0);
  });

  await step("on, three messages one after another are one piece of work, which is told where to read and not a word of it", async () => {
    await card.getByRole("button", { name: "Enable" }).click();
    await card.getByText("Enabled", { exact: true }).waitFor();
    for (const [person, text] of [[binh, "Is build 4.2 ready?"], [lan, "And who checks it?"], [binh, "We wait for it."]]) {
      await writes(ctx, release, person, text);
      ctx.clock.ahead += 10_000;
    }
    await quiet(ctx);
    const open = await ctx.eventually(missions, (all) => all.length > 0, 30_000);
    assert.deepEqual(open.map((m) => m.title), ["Answer what was asked in Teams"]);
    await ctx.eventually(async () => mai.read.length, (n) => n === 1, 30_000);
    for (const text of ["Is build 4.2 ready?", "And who checks it?", "We wait for it."]) assert.ok(mai.read[0].includes(text), text);
    assert.ok(!JSON.stringify(await org.missionDetail(open[0].id)).includes("4.2"), "the mission says nothing of what was written");
  });

  await step("the answer it proposes waits for the person: who, from where, to whom, and its very words", async () => {
    await today();
    const waits = row("Needs your decision", /Mai proposes a message from ann@contoso\.example to a group chat with 2 other people/);
    await waits.getByRole("link", { name: /^Decide: / }).click();
    await message.getByText("Group chat: Release 4").waitFor();
    await message.getByText(/^Who reads it: (Lan Pham, Binh Tran|Binh Tran, Lan Pham)$/).waitFor();
    assert.equal(await message.getByRole("region", { name: "Its text" }).innerText(), PROPOSED);
    assert.deepEqual(written(), []);
  });

  const approve = async () => {
    await page.getByRole("button", { name: "Approve…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve and send" }).click();
    await message.waitFor({ state: "detached" });
  };
  await step("they put it in their own words, which takes the place of what was asked; approved, exactly that is sent, once and as them", async () => {
    await message.getByRole("button", { name: "Change the text" }).click();
    assert.equal(await page.getByRole("button", { name: "Approve…" }).isDisabled(), true);
    await message.getByRole("textbox", { name: "The text to send" }).fill(MINE);
    await message.getByRole("button", { name: "Save the text" }).click();
    await message.getByText("These are your words: you changed what Mai wrote.").waitFor();
    assert.equal(await message.count(), 1, "what was asked before waits no more");
    await approve();
    await settings();
    const sent = region("Messages employees proposed").getByRole("listitem", { name: "Group chat: Release 4" });
    await sent.getByText("Sent", { exact: true }).waitFor();
    assert.equal(new URL(await sent.getByRole("link", { name: "Open in Teams" }).getAttribute("href")).origin, "https://teams.microsoft.com");
    assert.deepEqual(written(), [["Ann Nguyen", MINE]]);
  });

  const accept = async () => {
    await today();
    await region("Needs your decision").getByRole("link", { name: /^Review the result: / }).click();
    await page.getByRole("button", { name: "Accept…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Accept revision 1" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
  };
  await step("with that the conversation is answered, as if they had written it in Teams", async () => {
    await ctx.later(1);
    await today();
    await row("Handled", "Release 4").getByText(/^you answered/).waitFor();
    assert.equal(await row("Today", "Release 4").count(), 0);
    await accept();
    await ctx.eventually(missions, (all) => all.length === 0, 30_000);
  });

  await step("the next one gets no word from Microsoft: it is looked for and not sent again, and nobody is asked meanwhile", async () => {
    mai.says = () => AGAIN;
    await writes(ctx, release, lan, "Which build is it exactly?");
    await quiet(ctx);
    await today();
    await row("Needs your decision", /^Decide: Mai proposes a message/).getByRole("link", { name: /^Decide: / }).click();
    await message.getByRole("region", { name: "Its text" }).getByText(AGAIN).waitFor();
    microsoft.fault(SAYS, TIMED_OUT);
    await approve();
    await settings();
    const unsure = region("Messages employees proposed").getByRole("listitem").filter({ hasText: "Not known whether sent" });
    await unsure.getByText(/Orbit Web looks there in a minute/).waitFor();
    await today();
    await region("Needs your decision").waitFor();
    assert.equal(await page.getByRole("link", { name: "Say whether it was sent: Release 4" }).count(), 0);
    assert.equal(microsoft.asked(SAYS).length, 2);
  });

  await step("looked for twice and not there, it is the person's to say; Today leads to where they do", async () => {
    for (const minutes of [1.1, 4.2]) {
      ctx.clock.ahead += minutes * 60_000;
      await ctx.minute();
    }
    const unsure = row("Needs your decision", "Say whether it was sent: Release 4");
    await unsure.getByText(/Orbit Web looked in the chat twice, and it was not there/).waitFor();
    assert.match(await said(unsure), /Teams message/);
    assert.equal(microsoft.asked(SAYS).length, 2, "nothing was sent again by itself");
    await unsure.getByRole("link", { name: "Say whether it was sent: Release 4" }).click();
    const unknown = region("Messages employees proposed").getByRole("listitem").filter({ hasText: "Not known whether sent" });
    await unknown.getByRole("button", { name: "It is not: send it" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Send this message now?" });
    await dialog.getByText(/people read it twice/).waitFor();
    await dialog.getByRole("button", { name: "It is not: send it" }).click();
    await ctx.eventually(async () => written().length, (n) => n === 2, 15_000);
    await unknown.waitFor({ state: "detached" });
    assert.deepEqual(written(), [["Ann Nguyen", MINE], ["Ann Nguyen", AGAIN]]);
    await accept();
  });

  await step("taken back, what was let starts nothing more, and what became of it says why", async () => {
    await (await letThem()).click();
    await grants.getByRole("button", { name: "Save" }).click();
    await grants.getByText("Saved.", { exact: true }).waitFor();
    await writes(ctx, release, binh, "One more thing: who tells the customer?");
    await quiet(ctx);
    await go("#/office/automation/history");
    const refused = page.getByRole("listitem", { name: /^Answers in Release 4/ }).filter({ hasText: "Refused" });
    await refused.getByText(/Mai may not read "Release 4" of ann@contoso\.example/).waitFor();
    assert.equal((await missions()).length, 0);
    assert.equal(mai.read.length, 2);
  });
}
