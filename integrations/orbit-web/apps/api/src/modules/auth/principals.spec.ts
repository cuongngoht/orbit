// WHO A REQUEST IS FROM, at the Enterprise API's door (0.8.2), without a server: a live key there is its service
// account; a cookie is never read there; nothing from a run's own network is anybody there -- the agent's network in
// the governed deployment, or an attempt's (the ranges ORBIT_WEB_ATTEMPT_SUBNETS names) -- and a key anywhere else is
// STRAY, never a person's session.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RUN_TOKEN_HEADER } from "@orbit-web/contracts";
import type { Request } from "express";
import type { AppConfig } from "../../config/config.js";
import type { ApiKeyStore, PresentedKey } from "../../infra/enterprise/api-keys.js";
import type { RunBindingStore } from "../../infra/governance/stores.js";
import type { AccountsService } from "./accounts.service.js";
import type { Owner } from "./principal.js";
import { PrincipalResolver, SESSION_COOKIE } from "./principals.js";

const KEY = "orbk_6f1b0c7e-6c43-4f7e-9d38-2b1c4f1f0a11_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const PRESENTED: PresentedKey = { accountId: "acc-1", serviceAccountId: "sa-1", credentialId: "6f1b0c7e-6c43-4f7e-9d38-2b1c4f1f0a11", name: "Ticketing", departmentId: "dept-1", scopes: ["missions:create"], grantRevision: 2 };
const OWNER = { kind: "owner", accountId: "acc-1", userId: "user-1" } as unknown as Owner;

interface Seen {
  cookies: number;
  keys: number;
}

function resolver(o: { governed?: string[]; attempts?: string } = {}): { r: PrincipalResolver; seen: Seen } {
  const seen: Seen = { cookies: 0, keys: 0 };
  const config = {
    governance: o.governed === undefined ? { deployment: "single", agentNetworks: [] } : { deployment: "governed", agentNetworks: o.governed },
    sourceEnv: o.attempts === undefined ? {} : { ORBIT_WEB_ATTEMPT_SUBNETS: o.attempts },
  } as unknown as AppConfig;
  const accounts = { resolve: async () => (seen.cookies++, { owner: OWNER }) } as unknown as AccountsService;
  const runs = { byToken: async () => null } as unknown as RunBindingStore;
  const keys = { verify: async (key: string) => (seen.keys++, key === KEY ? PRESENTED : null) } as unknown as ApiKeyStore;
  return { r: new PrincipalResolver(config, accounts, runs, keys), seen };
}

const request = (path: string, from: string, headers: Record<string, string> = {}): Request => ({ path, headers, socket: { remoteAddress: from } }) as unknown as Request;

test("on the door, a live key is its service account -- and a cookie beside it, or alone, is never read", async () => {
  const { r, seen } = resolver();
  const withKey = await r.resolve(request("/api/v1/me", "203.0.113.7", { authorization: `Bearer ${KEY}`, cookie: `${SESSION_COOKIE}=s3ss10n` }));
  assert.deepEqual([withKey.principal, withKey.apiKey, withKey.presented], [{ kind: "external", accountId: "acc-1", serviceAccountId: "sa-1", credentialId: PRESENTED.credentialId, name: "Ticketing" }, "presented", PRESENTED]);
  const cookieOnly = await r.resolve(request("/api/v1/me", "203.0.113.7", { cookie: `${SESSION_COOKIE}=s3ss10n` }));
  assert.deepEqual([cookieOnly.principal.kind, cookieOnly.apiKey, cookieOnly.sessionToken], ["anonymous", "none", null]);
  const notLive = await r.resolve(request("/api/v1/me", "203.0.113.7", { authorization: `Bearer ${KEY.slice(0, -1)}H` }));
  assert.deepEqual([notLive.principal.kind, notLive.apiKey, seen.keys], ["anonymous", "invalid", 2]);
  for (const other of ["orbk_nope", "some-access-token"]) {
    const notAKey = await r.resolve(request("/api/v1/me", "203.0.113.7", { authorization: `Bearer ${other}` }));
    assert.deepEqual([notAKey.apiKey, seen.keys], ["invalid", 2], `${other}: what is not shaped like a key is not looked up`);
  }
  assert.equal(seen.cookies, 0, "no cookie is read on the door");
});

test("anywhere else, a key is stray -- whatever session comes with it -- and a session is its owner", async () => {
  const { r, seen } = resolver();
  const stray = await r.resolve(request("/api/office/roster", "203.0.113.7", { authorization: `Bearer ${KEY}`, cookie: `${SESSION_COOKIE}=s3ss10n` }));
  assert.deepEqual([stray.principal.kind, stray.apiKey, stray.sessionToken, seen.keys, seen.cookies], ["anonymous", "stray", null, 0, 0]);
  const owner = await r.resolve(request("/api/office/roster", "203.0.113.7", { cookie: `${SESSION_COOKIE}=s3ss10n` }));
  assert.deepEqual([owner.principal, owner.apiKey, owner.sessionToken], [OWNER, "none", "s3ss10n"]);
});

test("nothing from a run's own network is anybody on the door: the agent's (governed) and an attempt's", async () => {
  const governed = resolver({ governed: ["172.31.249.0/24"] });
  const agent = await governed.r.resolve(request("/api/v1/me", "::ffff:172.31.249.10", { authorization: `Bearer ${KEY}` }));
  assert.deepEqual([agent.principal, agent.apiKey, governed.seen.keys], [{ kind: "anonymous", agentNetwork: true }, "none", 0]);
  const attempts = resolver({ attempts: "10.231.0.0/16" });
  const attempt = await attempts.r.resolve(request("/api/v1/me", "10.231.4.2", { authorization: `Bearer ${KEY}` }));
  assert.deepEqual([attempt.principal, attempt.apiKey, attempts.seen.keys], [{ kind: "anonymous", agentNetwork: true }, "none", 0]);
  // A source's webhook too (0.8.2): nothing a run sends from its own network is an event of any source.
  const hook = await attempts.r.resolve(request("/api/v1/hooks/0b9f6c1e-3d2a-4c5b-8e7f-123456789abc", "10.231.4.2", {}));
  assert.deepEqual(hook.principal, { kind: "anonymous", agentNetwork: true });
  const outside = await attempts.r.resolve(request("/api/v1/me", "10.232.0.2", { authorization: `Bearer ${KEY}` }));
  assert.equal(outside.apiKey, "presented", "an address outside the ranges is not a run's");
  // Elsewhere the attempt's ranges change nothing (its doors are the run token's).
  const elsewhere = await attempts.r.resolve(request("/api/office/roster", "10.231.4.2", { cookie: `${SESSION_COOKIE}=s3ss10n` }));
  assert.equal(elsewhere.principal.kind, "owner");
  const unparsable = resolver({ attempts: "not-a-range" });
  assert.equal((await unparsable.r.resolve(request("/api/v1/me", "10.231.4.2", { authorization: `Bearer ${KEY}` }))).apiKey, "presented", "ranges that do not parse run no attempt");
});

test("a run token is read first, on the door too: never a key's, never a session's", async () => {
  const { r, seen } = resolver();
  const run = await r.resolve(request("/api/v1/me", "203.0.113.7", { [RUN_TOKEN_HEADER]: "tok-1", authorization: `Bearer ${KEY}` }));
  assert.deepEqual([run.principal.kind, run.invalidRunToken, run.apiKey, seen.keys], ["anonymous", true, "none", 0]);
});
