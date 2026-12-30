import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkChangeTodaySource, checkChooseTodaySources, checkSetTodaySignsIn, checkStartTodaySignIn, IDENTITY_LIMITS, SCOPE_KEY, TODAY_LIMITS, TODAY_SOURCE_LIMITS, type Checked } from "./index.js";

const ID = "6f1a7a52-3f5b-4a2e-9d0c-2b8a4f0c1d11";
const ORG = "0a6f6f8e-5a0f-4c3b-8f43-1c1a7c1f7a10";
const errorsOf = (r: Checked<unknown>): string[] => (r.ok ? [] : r.errors);

const REPO = { kind: "github_repository", organization: "acme", name: "app", scopeKey: "github:repo:42" };

describe("today's connections and sources, as a page asks for them", () => {
  test("a sign-in: a tenant only for Azure DevOps, and another identity only when it is said", () => {
    assert.deepEqual(checkStartTodaySignIn(undefined, "github"), { ok: true, value: { tenant: null, replace: false } });
    assert.deepEqual(checkStartTodaySignIn({ tenant: " fabrikam.example ", replace: true }, "azure_devops"), { ok: true, value: { tenant: "fabrikam.example", replace: true } });
    assert.deepEqual(checkStartTodaySignIn({ tenant: "" }, "github"), { ok: true, value: { tenant: null, replace: false } });
    assert.deepEqual(errorsOf(checkStartTodaySignIn({ tenant: "fabrikam.example" }, "github")), ["tenant is only for Azure DevOps"]);
    assert.deepEqual(errorsOf(checkStartTodaySignIn({ tenant: "a b", replace: "yes", token: "x" }, "azure_devops")), ["token is not a field of this request", "tenant must be a tenant id (GUID) or a domain name", "replace must be true or false"]);
    assert.equal(checkStartTodaySignIn([], "github").ok, false);
  });

  test("an account signs its person in to Orbit Web only with their password, and stops without it", () => {
    assert.deepEqual(checkSetTodaySignsIn({ on: true, password: " as typed " }), { ok: true, value: { on: true, password: " as typed " } });
    assert.deepEqual(checkSetTodaySignsIn({ on: false }), { ok: true, value: { on: false } });
    for (const password of [undefined, "", null, "x".repeat(IDENTITY_LIMITS.passwordMax + 1)]) assert.deepEqual(errorsOf(checkSetTodaySignsIn({ on: true, password })), ["password must be your Orbit Web password"]);
    assert.deepEqual(errorsOf(checkSetTodaySignsIn({ on: false, password: "x" })), ["password is not a field of this request"]);
    assert.deepEqual(errorsOf(checkSetTodaySignsIn({ on: "yes" })), ["on must be true or false"]);
    assert.equal(checkSetTodaySignsIn(null).ok, false);
  });

  test("scopes are chosen by where they are, and by the id they were listed with when it is known", () => {
    const r = checkChooseTodaySources({ connectionId: ID, scopes: [REPO, { kind: "azure_repository", organization: " fabrikam ", project: " Payments ", name: "ledger" }] });
    assert.deepEqual(r, {
      ok: true,
      value: {
        connectionId: ID,
        scopes: [
          { ...REPO, project: null },
          { kind: "azure_repository", organization: "fabrikam", project: "Payments", name: "ledger", scopeKey: null },
        ],
      },
    });
  });

  test("each scope that is wrong is named by its place", () => {
    const wrong = checkChooseTodaySources({
      connectionId: "mine",
      scopes: [{ ...REPO, project: "x" }, { kind: "azure_repository", organization: "fabrikam", name: "ledger" }, { kind: "gitlab", organization: "", name: "a\nb", scopeKey: "42", url: "https://x" }, "acme/app"],
    });
    assert.deepEqual(errorsOf(wrong), [
      "connectionId must be a connection's id",
      "scopes[0].project is only for an Azure Repos repository",
      "scopes[1].project must be 1 to 200 characters",
      "scopes[2]: url is not a field of this request",
      "scopes[2].kind must be one of github_repository, azure_project, azure_repository, teams_channel",
      "scopes[2].organization must be 1 to 120 characters",
      "scopes[2].name must be 1 to 200 characters",
      "scopes[2].scopeKey is not one",
      "scopes[3] must be an object",
    ]);
    const many = Array.from({ length: TODAY_SOURCE_LIMITS.choose + 1 }, () => REPO);
    for (const scopes of [[], many, REPO]) assert.deepEqual(errorsOf(checkChooseTodaySources({ connectionId: ID, scopes })), [`scopes must list 1 to ${TODAY_SOURCE_LIMITS.choose} scopes`]);
  });

  test("a scope's key is made of ids alone", () => {
    const channel = (id: string): string => `teams:channel:${ORG}:${ID}:${id}`;
    for (const key of ["github:repo:1", `azure:project:${ORG}:${ID}`, `azure:repo:${ORG}:${ID}`, channel("19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.tacv2"), channel("19:x_y-z=@thread.skype")]) assert.match(key, SCOPE_KEY);
    for (const key of ["github:repo:0", "github:repo:acme/app", `azure:project:fabrikam:${ID}`, `azure:repo:${ORG}`, `x azure:repo:${ORG}:${ID}`]) assert.doesNotMatch(key, SCOPE_KEY);
    for (const key of [channel("General"), channel("19:a/b@thread.tacv2"), channel("19:x@thread.tacv2/messages"), `teams:channel:${ORG}:19:x@thread.tacv2`, `teams:chats:${ORG}:${ID}`]) assert.doesNotMatch(key, SCOPE_KEY);
  });

  test("a channel is chosen as it was listed; the chats of an account come with it, and are not chosen", () => {
    const channel = { kind: "teams_channel", organization: "Platform", name: "Support", scopeKey: `teams:channel:${ORG}:${ID}:19:c@thread.tacv2` };
    assert.deepEqual(checkChooseTodaySources({ connectionId: ID, scopes: [channel] }), { ok: true, value: { connectionId: ID, scopes: [{ ...channel, project: null }] } });
    const { scopeKey: _, ...named } = channel;
    assert.deepEqual(errorsOf(checkChooseTodaySources({ connectionId: ID, scopes: [named] })), ["scopes[0].scopeKey must be the channel's, as it was listed"]);
    assert.deepEqual(errorsOf(checkChooseTodaySources({ connectionId: ID, scopes: [{ kind: "teams_chats", organization: "ann@contoso.example", name: "Chats" }] })), ["scopes[0].kind is not chosen: the chats of a Teams account come with the account"]);
  });

  test("how often a source is read: the account's own time, or one within bounds", () => {
    assert.deepEqual(checkChangeTodaySource({ syncMinutes: null }), { ok: true, value: { syncMinutes: null } });
    assert.deepEqual(checkChangeTodaySource({ syncMinutes: 5 }), { ok: true, value: { syncMinutes: 5 } });
    for (const syncMinutes of [TODAY_LIMITS.syncMinutesMin - 1, TODAY_LIMITS.syncMinutesMax + 1, 7.5, "30", undefined]) assert.equal(errorsOf(checkChangeTodaySource({ syncMinutes })).length, 1, String(syncMinutes));
    assert.equal(checkChangeTodaySource({ syncMinutes: 30, state: "active" }).ok, false);
  });
});
