// MICROSOFT, for the UI evidence and the UI flows (0.9.0): what a browser meets at Microsoft's own pages, and this
// installation's app put to work as its owner does it. Microsoft is the tests' own (`boot().microsoft`), which holds Orbit
// Web to what Microsoft does: it checks each request with the very certificate file that was downloaded and uploaded.
import assert from "node:assert/strict";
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

// A person adds an account of theirs, through the pages' own routes.
export async function addAccount(ctx, b, person) {
  const { authorizationUrl } = ok(await b.send("POST", ACCOUNTS, { loginHint: person.username, connectionId: null }), "sign in at Microsoft");
  return ok(await b.send("POST", `${ACCOUNTS}/finish`, ctx.microsoft.signIn(authorizationUrl, person)), "finish the sign-in at Microsoft");
}

// For the evidence: the app is entered and waits for its certificate. Then (`works`, done once) it has it, and `username`
// has two accounts of theirs: one that signs them in to Orbit Web too, and one whose organization ended the sign-in.
export async function seedMicrosoft(ctx, username) {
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
    const first = await addAccount(ctx, b, microsoft.person(theirs, "ann@kite-commerce.example", "Ann Nguyen"));
    ok(await b.send("POST", `${at(first)}/orbit-sign-in`, { on: true, password }), "let it sign her in");
    const there = microsoft.person(microsoft.directory("Harbour Logistics"), "ann.nguyen@harbour-logistics.example", "Ann Nguyen");
    const second = await addAccount(ctx, b, there);
    microsoft.revoke(there);
    // What Microsoft gave a moment ago is still good for a while: an hour later it is not.
    ctx.clock.ahead += 3_600_000;
    await b.send("POST", `${at(second)}/check`);
    ctx.clock.ahead -= 3_600_000;
    const { teams } = ok(await b.get("/api/today/connections"), "her connections");
    assert.deepEqual(teams.map((a) => [a.connection.state, a.signsIn]), [["connected", true], ["reauth_required", false]], "one of her accounts works and the other waits for her");
  };
  return { works: () => (done ??= works()) };
}
