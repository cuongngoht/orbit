// THE PROVIDERS AN INSTALLATION REGISTERED (0.8.2): one adapter per registration its operator set, none for one it did
// not, and the address a provider sends a person back to -- Orbit Web's own page at its public origin, or none without
// one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EMAIL_CALLBACK_PATH } from "@orbit-web/contracts";
import { scriptedHttp } from "../../../testing/scripted-http.js";
import { GoogleMail } from "./google.js";
import { MicrosoftMail } from "./microsoft.js";
import { emailProvidersOf } from "./providers.js";

const http = scriptedHttp().port;

test("an installation with no registration and no public origin connects no mailbox", () => {
  const r = emailProvidersOf({ publicOrigin: null, email: { microsoft: null, google: null } }, http);
  assert.deepEqual([r.get("microsoft"), r.get("google"), r.redirectUri], [null, null, null]);
});

test("each registration is its provider's adapter, and a person is sent back to Orbit Web's own page", () => {
  const r = emailProvidersOf(
    { publicOrigin: "https://orbit.example", email: { microsoft: { clientId: "ms-client-id", clientSecret: "s", tenant: "common" }, google: { clientId: "g-client-id", clientSecret: "s" } } },
    http,
  );
  assert.ok(r.get("microsoft") instanceof MicrosoftMail);
  assert.ok(r.get("google") instanceof GoogleMail);
  assert.equal(r.redirectUri, `https://orbit.example${EMAIL_CALLBACK_PATH}`);
  assert.equal(EMAIL_CALLBACK_PATH, "/oauth/email/callback.html");
  const one = emailProvidersOf({ publicOrigin: "https://orbit.example", email: { microsoft: null, google: { clientId: "g-client-id", clientSecret: "s" } } }, http);
  assert.deepEqual([one.get("microsoft"), one.get("google")?.kind], [null, "google"]);
});
