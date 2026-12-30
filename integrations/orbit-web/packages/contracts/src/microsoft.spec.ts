// WHAT A PAGE ASKS OF THE MICROSOFT PART (0.9.0): the app's two ids as its Overview page shows them, who a person adds, and
// what Microsoft sent them back with -- each held to what it can be, and nothing else taken.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkFinishMicrosoftSignIn, checkSaveMicrosoftApp, checkStartMicrosoftSignIn, isTeamsId, MICROSOFT_ANSWER_KEYS, MICROSOFT_CALLBACK_PATH, MICROSOFT_ERRANDS, type Checked } from "./index.js";

const CLIENT = "3f2a1c04-1111-4222-8333-0123456789ab";
const TENANT = "aaaaaaaa-0000-4000-8000-000000000001";
const CONNECTION = "22222222-2222-4222-8222-222222222222";
const errorsOf = <T>(c: Checked<T>): string => (c.ok ? "" : c.errors.join("; "));

describe("the installation's Microsoft app, as a page asks for it", () => {
  test("its two ids are taken as they are copied, in lower case and without the spaces around them", () => {
    assert.deepEqual(checkSaveMicrosoftApp({ clientId: ` ${CLIENT.toUpperCase()}\n`, tenantId: TENANT, audience: "organizations" }), { ok: true, value: { clientId: CLIENT, tenantId: TENANT, audience: "organizations" } });
    assert.equal(checkSaveMicrosoftApp({ clientId: CLIENT, tenantId: TENANT, audience: "tenant" }).ok, true);
  });

  test("an id that is none, the same one twice, a domain for a directory and anything else are refused by name", () => {
    assert.match(errorsOf(checkSaveMicrosoftApp({ clientId: "my app", tenantId: TENANT, audience: "organizations" })), /^clientId must be the Application \(client\) ID/);
    assert.match(errorsOf(checkSaveMicrosoftApp({ clientId: CLIENT, tenantId: "contoso.example", audience: "organizations" })), /^tenantId must be the Directory \(tenant\) ID/);
    assert.match(errorsOf(checkSaveMicrosoftApp({ clientId: CLIENT, tenantId: CLIENT, audience: "organizations" })), /two different ids/);
    assert.match(errorsOf(checkSaveMicrosoftApp({ clientId: CLIENT, tenantId: TENANT, audience: "common" })), /audience must be one of organizations, tenant/);
    assert.match(errorsOf(checkSaveMicrosoftApp({ clientId: CLIENT, tenantId: TENANT, audience: "tenant", clientSecret: "x" })), /clientSecret is not a field of this request/);
    assert.match(errorsOf(checkSaveMicrosoftApp(null)), /JSON object/);
  });

  test("a sign-in names nobody, or the address to suggest, and the account it is again", () => {
    assert.deepEqual(checkStartMicrosoftSignIn(undefined), { ok: true, value: { loginHint: null, connectionId: null, channels: false, sending: false } });
    assert.deepEqual(checkStartMicrosoftSignIn({ loginHint: " lan@contoso.example ", connectionId: CONNECTION }), { ok: true, value: { loginHint: "lan@contoso.example", connectionId: CONNECTION, channels: false, sending: false } });
    assert.deepEqual(checkStartMicrosoftSignIn({ loginHint: "  " }), { ok: true, value: { loginHint: null, connectionId: null, channels: false, sending: false } });
    for (const loginHint of ["lan", "@contoso.example", "a@b@c", "lan@contoso.example\u0000", "la n@contoso.example", 7, `${"a".repeat(201)}@b.example`]) assert.match(errorsOf(checkStartMicrosoftSignIn({ loginHint })), /loginHint/, String(loginHint));
    assert.match(errorsOf(checkStartMicrosoftSignIn({ connectionId: "1" })), /connectionId must be/);
    assert.match(errorsOf(checkStartMicrosoftSignIn({ scope: "Mail.Read" })), /scope is not a field/);
  });

  test("channels and sending are more than chats: each is asked for with an account that is there, and only when it is said", () => {
    assert.deepEqual(checkStartMicrosoftSignIn({ connectionId: CONNECTION, channels: true }), { ok: true, value: { loginHint: null, connectionId: CONNECTION, channels: true, sending: false } });
    assert.deepEqual(checkStartMicrosoftSignIn({ connectionId: CONNECTION, sending: true }), { ok: true, value: { loginHint: null, connectionId: CONNECTION, channels: false, sending: true } });
    for (const more of ["channels", "sending"]) {
      assert.match(errorsOf(checkStartMicrosoftSignIn({ [more]: true })), new RegExp(`${more} is asked for with an account that is there already: name its connectionId`));
      assert.match(errorsOf(checkStartMicrosoftSignIn({ connectionId: CONNECTION, [more]: "yes" })), new RegExp(`${more} must be true or false`));
    }
  });

  test("an id of Teams is one part of an address, and nothing that leaves it", () => {
    for (const id of ["19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.v2", "48:notes", "1616964509832", "19:meeting_MjdhNjM4YzUtYzExZi00@thread.v2", "x"]) assert.equal(isTeamsId(id), true, id);
    for (const id of ["", "../me", "a/b", "19:x@thread.v2?$expand=members", "a b", "a%2Fb", ".hidden", "x".repeat(151), 7, null]) assert.equal(isTeamsId(id), false, String(id));
  });

  test("what Microsoft sent back is the state with a code or with its own word, never both and never its sentence", () => {
    assert.deepEqual(checkFinishMicrosoftSignIn({ state: "teams.abc", code: "0.AXoA.x-y_z" }), { ok: true, value: { state: "teams.abc", code: "0.AXoA.x-y_z", error: null } });
    assert.deepEqual(checkFinishMicrosoftSignIn({ state: "teams.abc", error: "access_denied" }), { ok: true, value: { state: "teams.abc", code: null, error: "access_denied" } });
    assert.match(errorsOf(checkFinishMicrosoftSignIn({ state: "teams.abc", code: "c", error: "access_denied" })), /one of the two/);
    assert.match(errorsOf(checkFinishMicrosoftSignIn({ state: "teams.abc", error: "access_denied", error_description: "x" })), /error_description is not a field/);
  });

  test("a person comes back to one page, and what they went for is a word that cannot be mistaken for another", () => {
    assert.equal(MICROSOFT_CALLBACK_PATH, "/oauth/microsoft/callback.html");
    for (const errand of MICROSOFT_ERRANDS) assert.match(errand, /^[a-z_]+$/, "a word with a dot in it would not end where the state's random part begins");
    assert.equal(new Set(Object.values(MICROSOFT_ANSWER_KEYS)).size, Object.keys(MICROSOFT_ANSWER_KEYS).length);
  });
});
