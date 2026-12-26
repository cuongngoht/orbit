// THE MAILBOX PROVIDERS OF AN INSTALLATION (0.8.2): one adapter per registration its operator set, none for one it did
// not, and the address a provider sends a person back to -- Orbit Web's own page at its public origin. Microsoft without a
// registration of the operator's (0.9.0) is the installation's one app: asked for each time, back to that app's own page
// with a state that says it is a mailbox's, by one adapter for as long as the app and its certificate stay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EMAIL_CALLBACK_PATH } from "@orbit-web/contracts";
import type { MicrosoftAppInUse } from "../../../infra/microsoft/app-in-use.js";
import { bySecret, OAuthError } from "../../../infra/oauth/oauth.js";
import { scriptedHttp } from "../../../testing/scripted-http.js";
import { EmailProviderError } from "../application/email-provider.port.js";
import { GoogleMail } from "./google.js";
import { MicrosoftMail } from "./microsoft.js";
import { MailboxProviders } from "./providers.js";

const http = scriptedHttp().port;
const noApp = { current: () => Promise.resolve(null) };
const CLIENT = "3f2a1c04-1111-4222-8333-0123456789ab";
const REDIRECT = "https://orbit.example/oauth/microsoft/callback.html";
const appOf = (over: Partial<MicrosoftAppInUse> = {}): MicrosoftAppInUse => ({ clientId: CLIENT, tenantId: CLIENT, audience: "organizations", authority: "organizations", redirectUri: REDIRECT, app: bySecret({ clientId: CLIENT, clientSecret: "s" }), ...over });

test("an installation with no registration, no app and no public origin connects no mailbox", async () => {
  const r = new MailboxProviders({ publicOrigin: null, email: { microsoft: null, google: null } }, http, noApp);
  assert.deepEqual([await r.get("microsoft"), await r.get("google"), r.redirectUri], [null, null, null]);
});

test("each registration of the operator's is its provider's adapter, and a person is sent back to the mailboxes' own page", async () => {
  const never = { current: () => Promise.reject(new Error("the app was asked for, though the operator registered Orbit Web themselves")) };
  const r = new MailboxProviders(
    { publicOrigin: "https://orbit.example", email: { microsoft: { clientId: "ms-client-id", clientSecret: "s", tenant: "common" }, google: { clientId: "g-client-id", clientSecret: "s" } } },
    http,
    never,
  );
  const [microsoft, google] = [await r.get("microsoft"), await r.get("google")];
  assert.ok(microsoft?.provider instanceof MicrosoftMail);
  assert.ok(google?.provider instanceof GoogleMail);
  assert.equal(EMAIL_CALLBACK_PATH, "/oauth/email/callback.html");
  for (const p of [microsoft, google]) assert.deepEqual([p.redirectUri, p.errand, p.approvalUrl], [`https://orbit.example${EMAIL_CALLBACK_PATH}`, "", null]);
  assert.equal(r.throughTheApp, false);
  const one = new MailboxProviders({ publicOrigin: "https://orbit.example", email: { microsoft: null, google: { clientId: "g-client-id", clientSecret: "s" } } }, http, noApp);
  assert.deepEqual([await one.get("microsoft"), (await one.get("google"))?.provider.kind, one.throughTheApp], [null, "google", true]);
});

test("without one, Microsoft is the installation's app as it is now: one adapter until the app or its certificate changes", async () => {
  let now: MicrosoftAppInUse | OAuthError = appOf();
  const r = new MailboxProviders({ publicOrigin: "https://orbit.example", email: { microsoft: null, google: null } }, http, { current: () => (now instanceof OAuthError ? Promise.reject(now) : Promise.resolve(now)) });
  const first = await r.get("microsoft");
  assert.ok(first?.provider instanceof MicrosoftMail);
  assert.deepEqual([first.redirectUri, first.errand], [REDIRECT, "mailbox."]);
  assert.equal(new URL(first.provider.authorizationUrl({ state: "mailbox.s", codeChallenge: "c", redirectUri: REDIRECT, send: false, loginHint: null })).pathname, "/organizations/oauth2/v2.0/authorize");
  assert.equal((await r.get("microsoft"))?.provider, first.provider);
  const link = (send: boolean): string[] => (new URL(first.approvalUrl?.(send) ?? "").searchParams.get("scope") ?? "").split(" ");
  assert.deepEqual([link(false).includes("https://graph.microsoft.com/Mail.Read"), link(false).some((s) => /Send/.test(s)), link(true).includes("https://graph.microsoft.com/Mail.Send")], [true, false, true]);

  const renewed = appOf({ app: bySecret({ clientId: CLIENT, clientSecret: "another" }) });
  now = renewed;
  const second = await r.get("microsoft");
  assert.notEqual(second?.provider, first.provider, "another certificate");
  now = { ...renewed, authority: CLIENT, audience: "tenant" };
  assert.notEqual((await r.get("microsoft"))?.provider, second?.provider, "another audience");
  now = new OAuthError("registration", "The Microsoft app's certificate has run out");
  await assert.rejects(r.get("microsoft"), (err: unknown) => err instanceof EmailProviderError && err.problem === "registration" && /run out/.test(err.message));
});
