// MICROSOFT, for the UI evidence and the UI flows (0.9.0): what a browser meets at Microsoft's own pages, and this
// installation's app put to work as its owner does it. Microsoft is the tests' own (`boot().microsoft`), which holds Orbit
// Web to what Microsoft does: it checks each request with the very certificate file that was downloaded and uploaded.
import assert from "node:assert/strict";
import { seedConversations, writes } from "./conversations.mjs";
import { ok } from "./org.mjs";

const APP = "/api/microsoft/app";
const ACCOUNTS = "/api/today/microsoft/sign-in";
const CALLBACK = "/oauth/microsoft/callback.html";
const ifMatch = (v) => ({ "if-match": `"${v}"` });

// Where Orbit Web tells Microsoft to send people back to (lib/boot.mjs sets it): registered on the app.
export const REDIRECT = (origin) => `${origin}${CALLBACK}`;

// What this browser meets when Orbit Web sends it to Microsoft: `answer(address)` is what the person does there, and the
// browser is sent back with it, as Microsoft's page does -- from another site, by a redirect.
export const microsoftPages = (context, ctx, answer) =>
  context.route("https://login.microsoftonline.com/**", (route) =>
    route.fulfill({ status: 302, headers: { location: `${ctx.h.url}${CALLBACK}?${new URLSearchParams(answer(route.request().url()))}` } }),
  );

// The app of this installation, as its owner sets it up: first its ids, then its certificate.
export class Installation {
  constructor(ctx, owner = ctx.h.owner) {
    Object.assign(this, { ctx, b: owner });
  }

  app = async () => ok(await this.b.get(APP), "the Microsoft app");

  async entered(directory) {
    this.entra = this.ctx.microsoft.register(directory, REDIRECT(this.ctx.publicOrigin));
    const { version } = await this.app();
    return ok(await this.b.send("PUT", APP, { clientId: this.entra.clientId, tenantId: directory.id, audience: "organizations" }, ifMatch(version)), "enter the Microsoft app");
  }

  async works() {
    const waiting = (await this.app()).certificates.find((c) => c.state === "waiting");
    const file = await fetch(`${this.ctx.h.url}${APP}/certificates/${waiting.id}/file`, { headers: { cookie: this.b.cookie } });
    this.ctx.microsoft.upload(this.entra, Buffer.from(await file.arrayBuffer()));
    const view = ok(await this.b.send("POST", `${APP}/check`), "check the Microsoft app");
    assert.equal(view.state, "ready", "Microsoft took the certificate");
  }
}

// A person adds an account of theirs, through the pages' own routes; or signs in again to the one `again` names, for its
// channels, or to let it send what employees propose.
export async function addAccount(ctx, b, person, again = null) {
  const { id = null, channels = false, sending = false } = again ?? {};
  const asked = { loginHint: id === null ? person.username : null, connectionId: id, channels, sending };
  const { authorizationUrl } = ok(await b.send("POST", ACCOUNTS, asked), "sign in at Microsoft");
  return ok(await b.send("POST", `${ACCOUNTS}/finish`, ctx.microsoft.signIn(authorizationUrl, person)), "finish the sign-in at Microsoft");
}

// What people wrote to her, all of it before Microsoft says a word of it: it is one reading each.
function seedWritten(microsoft, { ann, binh, cuong, incidents }) {
  microsoft.atOnce = false;
  const alone = microsoft.chat("oneOnOne", [binh, ann]);
  microsoft.say(alone, ann, "The price list is yours from today.");
  microsoft.say(alone, binh, "Thanks! I will look at it this morning.");
  microsoft.say(alone, binh, "Two of the plans have no price for the year. Do we leave them out?");
  const topic = "December release";
  const group = microsoft.chat("group", [ann, binh, cuong], { topic });
  microsoft.say(group, ann, "We freeze on Thursday. Anything that is not in by then waits for January.");
  microsoft.say(group, cuong, "The payment retry is in. The invoice template needs one more look: a long address is still cut on the second page.", { attachments: [{ contentType: "reference", name: "invoice-1042.pdf" }] });
  microsoft.say(group, binh, "I can have the discount fix in by Wednesday evening if somebody reviews it.");
  microsoft.say(group, cuong, "can you decide by noon whether the invoice goes into this release?", { mentions: [ann] });
  microsoft.post(incidents, cuong, "the warehouse feed is late again. Who tells the customer?", { subject: "Warehouse feed", mentions: [ann] });
  microsoft.atOnce = true;
  void microsoft.deliver();
  return { topic, group };
}

// For the evidence: the app is entered and waits for its certificate. Then (`works`, done once) it has it, and the person
// whose `day` it is has two accounts of theirs: one that signs them in to Orbit Web too, watches a channel beside its chats
// and sends what employees propose, and one whose organization ended the sign-in. Three people wrote to the first: alone, in
// a group where one names her, and in the channel. Her company works on two of its chats (lib/conversations.mjs). Returns
// what they wrote in the group, as it stands on her list, and where that work is.
export async function seedMicrosoft(ctx, { username, org }) {
  const { microsoft } = ctx;
  const its = new Installation(ctx);
  const theirs = microsoft.directory("Kite Commerce");
  await its.entered(theirs);
  let done = null;
  const works = async () => {
    await its.works();
    const { password } = await ctx.h.account(username);
    const b = await ctx.h.signIn(username);
    const at = (c) => `/api/today/connections/${c.id}`;
    const ann = microsoft.person(theirs, "ann@kite-commerce.example", "Ann Nguyen");
    const [binh, cuong] = [microsoft.person(theirs, "binh@kite-commerce.example", "Binh Tran"), microsoft.person(theirs, "cuong@kite-commerce.example", "Cuong Le")];
    const store = microsoft.team(theirs, "Storefront", [ann, binh, cuong]);
    const withCuong = microsoft.chat("oneOnOne", [ann, cuong]);
    microsoft.say(withCuong, ann, "Thank you for the retry. I read it this morning.");
    const [, incidents] = ["General", "Incidents", "Releases"].map((name) => microsoft.channel(store, name));
    const first = await addAccount(ctx, b, ann);
    ok(await b.send("POST", `${at(first)}/orbit-sign-in`, { on: true, password }), "let it sign her in");
    await addAccount(ctx, b, ann, { id: first.id, channels: true, sending: true });
    const { scopes } = ok(await b.get(`${at(first)}/scopes?organization=${store.id}`), "the team's channels");
    const { kind, organization, project, name, scopeKey } = scopes.find((x) => x.name === incidents.name);
    ok(await b.send("POST", "/api/today/sources", { connectionId: first.id, scopes: [{ kind, organization, project, name, scopeKey }] }), "watch the channel");
    const heard = async () => ok(await b.get("/api/today/connections"), "her connections").teams[0].hearing.state;
    await ctx.eventually(heard, (state) => state === "told", 15_000);
    const written = seedWritten(microsoft, { ann, binh, cuong, incidents });
    const board = async () => ok(await b.get("/api/today"), "her day").groups.today.items.filter((i) => i.kind === "conversation");
    const waits = await ctx.eventually(board, (all) => all.length === 3 && all.every((i) => i.talk.messages > 0), 30_000);
    const group = waits.find((i) => i.title === written.topic);
    assert.equal(group.talk.mention, true, "she is named in the group");
    const ask = () => writes(ctx, written.group, binh, "And who tells the shops about the freeze?");
    const work = await seedConversations(ctx, org, { account: first, group: written.topic, cuong: cuong.name, ask });
    const there = microsoft.person(microsoft.directory("Harbour Logistics"), "ann.nguyen@harbour-logistics.example", "Ann Nguyen");
    const second = await addAccount(ctx, b, there);
    microsoft.revoke(there);
    // What Microsoft gave a moment ago is still good for a while: an hour later it is not.
    ctx.clock.ahead += 3_600_000;
    await b.send("POST", `${at(second)}/check`);
    ctx.clock.ahead -= 3_600_000;
    const { teams } = ok(await b.get("/api/today/connections"), "her connections");
    assert.deepEqual(teams.map((a) => [a.connection.state, a.signsIn, a.channels]), [["connected", true, true], ["reauth_required", false, false]], "one of her accounts works and the other waits for her");
    return { conversation: group.key, ...work };
  };
  return { works: () => (done ??= works()) };
}
