// THE ENTERPRISE API'S DOOR (0.8.2), end to end through HTTP: /api/v1 takes a live key of one of an account's service
// accounts and nothing else -- never a cookie, never the access token -- and a key is taken there alone; every route
// under it is the Enterprise API's, and every Enterprise API route is under it; a key's rate and its account's are held
// (429, Retry-After), an address that keeps failing waits; a trial does not offer it; a malformed cookie is nobody.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { HOOK_PATH_PREFIX, type Department, type EnterpriseCallerView, type IssuedApiKey, type MissionTemplateView, type ServiceAccountView } from "@orbit-web/contracts";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";
import { routesOf } from "../../src/testing/routes.js";

const SA = "/api/enterprise/service-accounts";

async function keyFor(b: Browser, name: string, scopes: string[] = ["missions:create", "missions:read"]): Promise<{ account: ServiceAccountView; key: IssuedApiKey }> {
  const dept = await b.send("POST", "/api/office/departments", { name: `${name} department` });
  assert.equal(dept.status, 201, JSON.stringify(dept.body));
  const departmentId = (dept.body as Department).id;
  const t = await b.send("POST", "/api/automation/templates", { name: `${name} request`, document: { title: `${name} request`, goal: "Answer it.", target: { kind: "department", departmentId }, deliverables: [{ name: "report.md", required: true }] } });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  const made = await b.send("POST", SA, { name, grant: { departmentId, scopes, templateIds: [(t.body as MissionTemplateView).id] } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const issued = await b.send("POST", `${SA}/${(made.body as ServiceAccountView).id}/keys`, { expiresInDays: null });
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  return { account: made.body as ServiceAccountView, key: issued.body as IssuedApiKey };
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  headers: Headers;
}

const call = (h: Harness, path: string, init: RequestInit = {}): Promise<Response> => fetch(`${h.url}${path}`, init);
const answer = async (r: Response): Promise<Answer> => ({ status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown>, headers: r.headers });
const codeOf = (r: { body: unknown }): string => String(((r.body as { error?: { code?: string } } | null)?.error?.code) ?? "");
const bearer = (secret: string): Record<string, string> => ({ authorization: `Bearer ${secret}` });

describe("the Enterprise API's door", () => {
  let h: Harness;
  let b: Browser;

  before(async () => {
    h = await startHarness({ env: { ORBIT_WEB_API_RATE_PER_KEY: "5" } });
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Door office" })).status, 200);
  });
  after(async () => h?.close());

  test("every route under /api/v1 is the Enterprise API's -- or, under /api/v1/hooks, a source's webhook -- and every one of theirs is there", () => {
    const routes = routesOf(h);
    assert.ok(routes.some((r) => r.external), "the Enterprise API has routes");
    assert.ok(routes.some((r) => r.hook), "a source's webhook has a route");
    for (const r of routes) {
      assert.equal(r.path.startsWith("/api/v1/"), r.external || r.hook, `${r.method} ${r.path}`);
      assert.equal(r.path.startsWith(HOOK_PATH_PREFIX), r.hook, `${r.method} ${r.path}`);
    }
  });

  test("a live key, and only a key: who it is; no key, or not a live one, is nobody -- whatever cookie comes with it", async () => {
    const { account, key } = await keyFor(b, "Ticketing");
    const me = await answer(await call(h, "/api/v1/me", { headers: bearer(key.secret) }));
    assert.equal(me.status, 200, JSON.stringify(me.body));
    assert.deepEqual(me.body as unknown as EnterpriseCallerView, { serviceAccountId: account.id, name: "Ticketing", departmentId: account.grant.departmentId, scopes: ["missions:create", "missions:read"], grantRevision: 1 });
    assert.equal(me.headers.get("cache-control"), "no-store");
    // The scheme's name is case-insensitive (RFC 9110 11.1): the same key under "bearer" or "BEARER" is the same key.
    for (const scheme of ["bearer", "BEARER"]) {
      const anyCase = await answer(await call(h, "/api/v1/me", { headers: { authorization: `${scheme} ${key.secret}` } }));
      assert.equal(anyCase.status, 200, `${scheme}: ${JSON.stringify(anyCase.body)}`);
    }
    const none = await answer(await call(h, "/api/v1/me"));
    assert.deepEqual([none.status, codeOf(none)], [401, "api_key_required"]);
    assert.match(String(none.headers.get("www-authenticate")), /^Bearer realm=/);
    const wrong = await answer(await call(h, "/api/v1/me", { headers: bearer(`${key.secret.slice(0, -2)}xx`) }));
    assert.deepEqual([wrong.status, codeOf(wrong)], [401, "api_key_invalid"]);
    const notAKey = await answer(await call(h, "/api/v1/me", { headers: bearer("hello") }));
    assert.deepEqual([notAKey.status, codeOf(notAKey)], [401, "api_key_invalid"]);
    // The owner's own browser session is nobody here.
    const cookie = await b.get("/api/v1/me");
    assert.deepEqual([cookie.status, codeOf(cookie)], [401, "api_key_required"]);
    // A key its owner revoked is nobody at once.
    const revoked = await b.send("POST", `${SA}/${account.id}/keys/${key.key.id}/revoke`, { reason: "rotated" });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    const after = await answer(await call(h, "/api/v1/me", { headers: bearer(key.secret) }));
    assert.deepEqual([after.status, codeOf(after)], [401, "api_key_invalid"]);
  });

  test("a key anywhere but /api/v1 is refused, even beside a live session -- and a change through one is recorded", async () => {
    const { key } = await keyFor(b, "Stray");
    const stray = await b.get(SA, bearer(key.secret));
    assert.deepEqual([stray.status, codeOf(stray)], [401, "api_key_not_here"]);
    const change = await b.send("POST", "/api/office/departments", { name: "Through a key" }, bearer(key.secret));
    assert.deepEqual([change.status, codeOf(change)], [401, "api_key_not_here"]);
    const departments = await h.sql("SELECT count(*) AS n FROM workforce.departments WHERE name = 'Through a key'");
    assert.equal(Number(departments[0]?.n), 0, "nothing was made");
    const recorded = await h.sql("SELECT data FROM governance.audit_events WHERE event_type = 'authz.denied' AND data->>'cause' = 'api_key_elsewhere'");
    assert.equal(recorded.length, 1, "the stray change is recorded");
    // The key is no access token either: a bare request with it reaches nothing of the owner's.
    const bare = await answer(await call(h, "/api/office/roster", { headers: bearer(key.secret) }));
    assert.deepEqual([bare.status, codeOf(bare)], [401, "api_key_not_here"]);
  });

  test("a change through /api/v1 needs no page header and no origin, and its body is JSON", async () => {
    const { key } = await keyFor(b, "Bodies");
    const text = await answer(await call(h, "/api/v1/me", { method: "POST", headers: { ...bearer(key.secret), "content-type": "text/plain" }, body: "hello" }));
    assert.deepEqual([text.status, codeOf(text)], [415, "json_required"]);
    // A form is a webhook's alone (GitHub's way of sending JSON): anywhere else on the door it is no JSON.
    const form = await answer(await call(h, "/api/v1/me", { method: "POST", headers: { ...bearer(key.secret), "content-type": "application/x-www-form-urlencoded" }, body: "payload=%7B%7D" }));
    assert.deepEqual([form.status, codeOf(form)], [415, "json_required"]);
    // Without the page's header and from another origin, a POST reaches the router (no such route), never the page rules.
    const bare = await call(h, "/api/v1/me", { method: "POST", headers: { ...bearer(key.secret), "content-type": "application/json", origin: "https://elsewhere.example" }, body: "{}" });
    await bare.arrayBuffer();
    assert.equal(bare.status, 404);
  });

  test("a key's rate is held (429, Retry-After)", async () => {
    const { key } = await keyFor(b, "Busy");
    const statuses: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 7; i += 1) {
      const r = await call(h, "/api/v1/me", { headers: bearer(key.secret) });
      statuses.push(r.status);
      if (r.status === 429) retryAfter = r.headers.get("retry-after");
      await r.arrayBuffer();
    }
    // A minute's window may turn while the seven are made: then the next window counts the rest.
    assert.ok(statuses.filter((s) => s === 200).length >= 5 && statuses.includes(429), statuses.join(","));
    assert.ok(Number(retryAfter) >= 1 && Number(retryAfter) <= 60, String(retryAfter));
  });

  test("a malformed cookie is nobody, never a 500", async () => {
    const r = await answer(await call(h, "/api/office/roster", { headers: { cookie: "orbit_web_session=%E0%A4%A" } }));
    assert.deepEqual([r.status, codeOf(r)], [401, "sign_in_required"]);
  });
});

describe("the Enterprise API where it is turned off, behind an access token, and against an address that keeps failing", () => {
  test("an address that keeps failing waits (429), and a minute's failures of it are recorded once", async () => {
    const h = await startHarness({ env: { ORBIT_WEB_API_FAILURES_PER_MINUTE: "4" } });
    try {
      const failures: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const r = await call(h, "/api/v1/me", { headers: bearer("orbk_00000000-0000-4000-8000-000000000000_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA") });
        failures.push(r.status);
        await r.arrayBuffer();
      }
      // A minute's window may turn while the six are made: then the next window counts the rest.
      assert.ok(failures.includes(429), failures.join(","));
      assert.deepEqual(failures.slice(0, 2), [401, 401], failures.join(","));
      const audited = await h.sql("SELECT count(*) AS n FROM governance.audit_events WHERE event_type = 'authz.denied' AND data->>'cause' = 'api_key_invalid'");
      assert.ok(Number(audited[0]?.n) >= 1 && Number(audited[0]?.n) <= 2, `recorded ${String(audited[0]?.n)} times`);
    } finally {
      await h.close();
    }
  });

  test("ORBIT_WEB_ENTERPRISE_API=0: /api/v1 answers that it is not offered, a key or not", async () => {
    const h = await startHarness({ env: { ORBIT_WEB_ENTERPRISE_API: "0" } });
    try {
      const b = h.owner as Browser;
      assert.equal((await b.send("POST", "/api/office/setup", { name: "Off office" })).status, 200);
      const { key } = await keyFor(b, "Off");
      for (const headers of [{}, bearer(key.secret)]) {
        const r = await answer(await call(h, "/api/v1/me", { headers }));
        assert.deepEqual([r.status, codeOf(r)], [404, "enterprise_api_off"]);
      }
      // Nor a source's webhook: no event comes in.
      const made = await b.send("POST", "/api/automation/sources", { name: "Off hook", kind: "generic_webhook" });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const hook = await answer(await call(h, `/api/v1/hooks/${(made.body as { source: { id: string } }).source.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
      assert.deepEqual([hook.status, codeOf(hook)], [404, "enterprise_api_off"]);
    } finally {
      await h.close();
    }
  });

  test("with an access token set, /api/v1 takes a key without it -- and the rest still needs it; a malformed one is nobody", async () => {
    const h = await startHarness({ env: { ORBIT_WEB_ACCESS_TOKEN: "door-test-access-token-0123456789" } });
    try {
      const b = h.owner as Browser;
      assert.equal((await b.send("POST", "/api/office/setup", { name: "Token office" })).status, 200);
      const { key } = await keyFor(b, "Behind a token");
      const viaKey = await answer(await call(h, "/api/v1/me", { headers: bearer(key.secret) }));
      assert.equal(viaKey.status, 200, JSON.stringify(viaKey.body));
      const owner = await answer(await call(h, "/api/office/roster"));
      assert.deepEqual([owner.status, codeOf(owner)], [401, "access_token_required"]);
      const malformed = await answer(await call(h, "/api/office/roster", { headers: { cookie: "orbit_web_access=%E0%A4%A" } }));
      assert.deepEqual([malformed.status, codeOf(malformed)], [401, "access_token_required"]);
      // The access token is taken under any case of its scheme's name, as a key is.
      const lower = await answer(await call(h, "/api/office/roster", { headers: { authorization: "bearer door-test-access-token-0123456789" } }));
      assert.notEqual(codeOf(lower), "access_token_required", JSON.stringify(lower.body));
    } finally {
      await h.close();
    }
  });
});
