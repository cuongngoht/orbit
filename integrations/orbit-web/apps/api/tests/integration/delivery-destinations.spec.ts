// DELIVERY DESTINATIONS (0.8.2), end to end through HTTP on PostgreSQL: a person's, never Orbit Web's own tasks'; an
// inbox names people of the account by their verified address; a webhook's address kept SEALED and shown by its origin,
// its signing secret made by Orbit Web, shown once and kept only sealed -- never in a read, a revision or the audit -- and
// refused where no delivery could reach it; an email destination mails from a connected mailbox of the account whose
// sign-in may send; where a destination delivers kept as revisions that never change, a new one only when it changed; a
// retired destination forgets its secrets and takes no change; a template names only the account's destinations, none
// retired; at most so many destinations; nothing of one account seen from another.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { DELIVERY_LIMITS, type Department, type DestinationRevisionView, type DestinationView, type DestinationWithSecret, type MissionTemplateView } from "@orbit-web/contracts";
import { DestinationsService } from "../../src/contexts/delivery/application/destinations.service.js";
import { webhookUrlBinding } from "../../src/contexts/delivery/infrastructure/destination-secrets.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { SecretBox } from "../../src/infra/security/secret-box.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const BASE = "/api/automation/destinations";
const SECRET = /^orbdl_[A-Za-z0-9_-]{43}$/;
const code = (r: { body: unknown }): string => (r.body as { error?: { code?: string } }).error?.code ?? "";
const webhook = (url: string, internal = false) => ({ kind: "webhook", url, private: internal });

const ok = <T>(r: { status: number; body: unknown }, status = 200): T => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body as T;
};

// A mailbox connection of `accountId`, planted as the email context keeps one.
async function plantConnection(h: Harness, accountId: string, o: { canSend?: boolean; state?: "connected" | "reauth_required" | "disconnected"; mailbox?: string } = {}): Promise<string> {
  const id = randomUUID();
  const state = o.state ?? "connected";
  const gone = state === "disconnected";
  await h.sql(
    `INSERT INTO email.connections (id, account_id, provider, subject, mailbox, scopes, can_read, can_send, state, refresh_sealed, connected_at, connected_by, disconnected_at, disconnected_by, created_at, updated_at)
     VALUES ($1, $2, 'microsoft', $3, $4, ARRAY['Mail.Read'], true, $5, $6, $7, now(), 'test', $8, $9, now(), now())`,
    [id, accountId, `subject-${id}`, o.mailbox ?? "ops@example.com", o.canSend ?? true, state, state === "connected" ? "sealed-for-a-test" : null, gone ? new Date().toISOString() : null, gone ? "test" : null],
  );
  return id;
}

// A person of `accountId` whose address is verified, planted as the accounts keep one -- disabled when said.
async function plantPerson(h: Harness, accountId: string, email: string, o: { disabled?: boolean } = {}): Promise<void> {
  const id = randomUUID();
  await h.sql(
    `INSERT INTO app.users (id, account_id, username, full_name, email, email_verified_at, role, password_hash, password_changed_at, disabled_at, created_at, updated_at)
     VALUES ($1, $2, $3, 'A planted person', $4, now(), 'owner', 'not-a-password', now(), $5, now(), now())`,
    [id, accountId, `p${id.slice(0, 8)}`, email, o.disabled === true ? new Date().toISOString() : null],
  );
}

// This host's own IPv4 address on a network (null: it has none but loopback).
const OWN_V4 = Object.values(networkInterfaces()).flatMap((list) => list ?? []).find((i) => i.family === "IPv4" && !i.internal)?.address ?? null;

describe("delivery destinations", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;

  const create = async (body: Record<string, unknown>): Promise<DestinationWithSecret> => ok<DestinationWithSecret>(await b.send("POST", BASE, body), 201);
  const view = async (id: string): Promise<DestinationView> => ok<DestinationView>(await b.get(`${BASE}/${id}`));
  // How many statements of this database wait for a lock on a destination.
  const waitingOnDestinations = async (): Promise<number> =>
    Number((await h.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%delivery.destinations%'"))[0]?.n);

  before(async () => {
    h = await startHarness();
    b = h.owner as Browser;
    accountId = h.accountId as string;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Delivery office" })).status, 200);
  });
  after(async () => h?.close());

  test("an inbox destination names people of this account by their verified address -- nobody else, nobody of another account", async () => {
    const { destination, secret } = await create({ name: "Owners", description: "Who reads the results.", settings: { kind: "inbox", addresses: ["Octo@Example.com"] } });
    assert.equal(secret, null, "an inbox has no secret");
    assert.deepEqual([destination.kind, destination.state, destination.revision, destination.version, destination.secretSetAt, destination.previousSecretUntil], ["inbox", "enabled", 1, 1, null, null]);
    assert.deepEqual(destination.settings, { kind: "inbox", addresses: ["octo@example.com"] });
    const stranger = await b.send("POST", BASE, { name: "Stranger", settings: { kind: "inbox", addresses: ["octo@example.com", "nobody@example.com"] } });
    assert.deepEqual([stranger.status, code(stranger)], [422, "destination_not_people"]);
    assert.match(JSON.stringify(stranger.body), /nobody@example\.com is not the verified email of a person of this account/);
    const other = await h.account("dest-neighbour");
    assert.ok(other.email !== null);
    const neighbour = await b.send("POST", BASE, { name: "Neighbour", settings: { kind: "inbox", addresses: [other.email] } });
    assert.deepEqual([neighbour.status, code(neighbour)], [422, "destination_not_people"]);
    // A person whose address is not verified is no destination either.
    await h.sql("UPDATE app.users SET email_verified_at = NULL WHERE account_id = $1", [accountId]);
    try {
      const unverified = await b.send("POST", BASE, { name: "Unverified", settings: { kind: "inbox", addresses: ["octo@example.com"] } });
      assert.deepEqual([unverified.status, code(unverified)], [422, "destination_not_people"]);
    } finally {
      await h.sql("UPDATE app.users SET email_verified_at = now() WHERE account_id = $1", [accountId]);
    }
    // Nor is a person whose access was turned off, however verified their address.
    await plantPerson(h, accountId, "left@example.com", { disabled: true });
    const disabled = await b.send("POST", BASE, { name: "Left", settings: { kind: "inbox", addresses: ["left@example.com"] } });
    assert.deepEqual([disabled.status, code(disabled)], [422, "destination_not_people"]);
    const refusals = await h.sql("SELECT data->>'cause' AS cause FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.refused' AND data->>'command' = 'destination.create'", [accountId]);
    assert.ok(refusals.length >= 4 && refusals.every((r) => r.cause === "destination_not_people"), JSON.stringify(refusals));
  });

  test("a webhook's address is kept sealed and shown only by its origin; its signing secret is shown once, and in no read, revision or audit record", async () => {
    const { destination, secret } = await create({ name: "Ticketing", settings: webhook("https://Hooks.Example.com/in/orbit?token=abc123secret") });
    assert.match(secret ?? "", SECRET);
    assert.deepEqual(destination.settings, { kind: "webhook", origin: "https://hooks.example.com", private: false });
    assert.ok(destination.secretSetAt !== null);
    const reads = [await b.get(BASE), await b.get(`${BASE}/${destination.id}`), await b.get(`${BASE}/${destination.id}/revisions`)];
    for (const r of reads) {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const text = JSON.stringify(r.body);
      for (const leak of [secret as string, "orbdl_", "abc123secret", "/in/orbit"]) assert.ok(!text.includes(leak), `a read shows ${leak}`);
    }
    const [row] = await h.sql("SELECT d.secret_sealed, r.url_sealed, r.settings::text AS settings FROM delivery.destinations d JOIN delivery.destination_revisions r ON r.account_id = d.account_id AND r.destination_id = d.id WHERE d.id = $1", [destination.id]);
    assert.ok(typeof row?.secret_sealed === "string" && !String(row.secret_sealed).includes(secret as string));
    assert.ok(typeof row?.url_sealed === "string" && !String(row.url_sealed).includes("abc123secret") && !String(row.settings).includes("abc123secret"));
    assert.equal(h.app.get(SecretBox).open(String(row?.url_sealed), webhookUrlBinding(accountId, destination.id, 1)), "https://hooks.example.com/in/orbit?token=abc123secret");
    const audit = await h.sql("SELECT data::text AS d FROM governance.audit_events WHERE account_id = $1", [accountId]);
    assert.ok(audit.some((r) => String(r.d).includes("destination.create")), "the creation is audited");
    assert.ok(!audit.some((r) => [secret as string, "abc123secret", String(row?.secret_sealed), String(row?.url_sealed)].some((x) => String(r.d).includes(x))), "the audit holds a secret or the address");
  });

  test("a webhook no delivery could reach is refused: this host, loopback, the metadata service, an internal address the installation does not name", async () => {
    for (const url of ["https://127.0.0.1/in", "https://[::1]/in", "https://169.254.169.254/latest/meta-data", "https://localhost/in", "https://api.localhost/in", "https://localhost./in", "https://API.localhost./in", "https://0.0.0.0/in", "https://10.20.1.2/in", "https://2130706433/in"]) {
      const r = await b.send("POST", BASE, { name: "Nowhere", settings: webhook(url) });
      assert.deepEqual([r.status, code(r)], [422, "destination_unreachable"], url);
    }
    const internal = await b.send("POST", BASE, { name: "Internal", settings: webhook("https://hooks.corp.example/in", true) });
    assert.deepEqual([internal.status, code(internal)], [422, "destination_private_not_allowed"]);
    const { destination } = await create({ name: "Public", settings: webhook("https://hooks.example.org/in") });
    const marked = await b.send("PATCH", `${BASE}/${destination.id}`, { settings: { kind: "webhook", private: true } }, ifMatch(destination.version));
    assert.deepEqual([marked.status, code(marked)], [422, "destination_private_not_allowed"]);
  });

  test("an email destination mails from a connected mailbox of this account whose sign-in may send, and says how that mailbox stands now", async () => {
    const sender = await plantConnection(h, accountId, { mailbox: "results@example.com" });
    const { destination, secret } = await create({ name: "Board", settings: { kind: "email", connectionId: sender, recipients: ["CFO@example.com", "board@example.org"] } });
    assert.equal(secret, null);
    assert.deepEqual(destination.settings, { kind: "email", connectionId: sender, mailbox: "results@example.com", connectionState: "connected", recipients: ["cfo@example.com", "board@example.org"] });
    const readOnly = await plantConnection(h, accountId, { canSend: false });
    const gone = await plantConnection(h, accountId, { state: "disconnected" });
    const theirs = await plantConnection(h, (await h.account("dest-neighbour")).accountId);
    const cases: [string, number, string][] = [
      [readOnly, 409, "connection_cannot_send"],
      [gone, 409, "connection_disconnected"],
      [theirs, 422, "connection_unknown"],
      [randomUUID(), 422, "connection_unknown"],
    ];
    for (const [connectionId, status, why] of cases) {
      const r = await b.send("POST", BASE, { name: "Mail", settings: { kind: "email", connectionId, recipients: ["a@example.com"] } });
      assert.deepEqual([r.status, code(r)], [status, why], connectionId);
    }
    await h.sql("UPDATE email.connections SET state = 'reauth_required', refresh_sealed = NULL WHERE id = $1", [sender]);
    assert.equal(((await view(destination.id)).settings as { connectionState: string }).connectionState, "reauth_required");
  });

  test("where it delivers is kept as revisions that never change -- a new one only when it changed; its kind never changes; a change names the version it read", async () => {
    const { destination } = await create({ name: "Hook", settings: webhook("https://hooks.example.com/a") });
    const kept = ok<DestinationView>(await b.send("PATCH", `${BASE}/${destination.id}`, { settings: { kind: "webhook", private: false } }, ifMatch(destination.version)));
    assert.deepEqual([kept.revision, kept.version], [1, 2], "the same address and the same word: no new revision");
    const moved = ok<DestinationView>(await b.send("PATCH", `${BASE}/${destination.id}`, { settings: webhook("https://other.example.com/b") }, ifMatch(kept.version)));
    assert.deepEqual([moved.revision, moved.version, moved.settings], [2, 3, { kind: "webhook", origin: "https://other.example.com", private: false }]);
    const renamed = ok<DestinationView>(await b.send("PATCH", `${BASE}/${destination.id}`, { name: "Hook B", settings: { kind: "webhook", private: false } }, ifMatch(moved.version)));
    assert.deepEqual([renamed.revision, renamed.version, renamed.name], [2, 4, "Hook B"], "an address left out is the one in force");
    const revisions = ok<DestinationRevisionView[]>(await b.get(`${BASE}/${destination.id}/revisions`));
    assert.deepEqual(revisions.map((r) => [r.revision, (r.settings as { origin: string }).origin]), [[2, "https://other.example.com"], [1, "https://hooks.example.com"]]);
    const late = await b.send("PATCH", `${BASE}/${destination.id}`, { name: "Late" }, ifMatch(moved.version));
    assert.deepEqual([late.status, code(late)], [412, "stale_version"]);
    const kind = await b.send("PATCH", `${BASE}/${destination.id}`, { settings: { kind: "inbox", addresses: ["octo@example.com"] } }, ifMatch(renamed.version));
    assert.deepEqual([kind.status, code(kind)], [400, "invalid_request"]);
    const { destination: inbox } = await create({ name: "Owners again", settings: { kind: "inbox", addresses: ["octo@example.com"] } });
    const same = ok<DestinationView>(await b.send("PATCH", `${BASE}/${inbox.id}`, { settings: { kind: "inbox", addresses: ["OCTO@example.com"] } }, ifMatch(inbox.version)));
    assert.equal(same.revision, 1);
    // The same people in another order are the same inbox.
    await plantPerson(h, accountId, "second@example.com");
    const two = ok<DestinationView>(await b.send("PATCH", `${BASE}/${inbox.id}`, { settings: { kind: "inbox", addresses: ["octo@example.com", "second@example.com"] } }, ifMatch(same.version)));
    const reordered = ok<DestinationView>(await b.send("PATCH", `${BASE}/${inbox.id}`, { settings: { kind: "inbox", addresses: ["second@example.com", "octo@example.com"] } }, ifMatch(two.version)));
    assert.deepEqual([two.revision, reordered.revision], [2, 2], "the same people, reordered: no new revision");
    await assert.rejects(h.sql("UPDATE delivery.destination_revisions SET settings = settings WHERE destination_id = $1", [destination.id]), /a destination revision never changes/);
    // A change that waited for another -- one that made a new revision -- is told the destination moved on, never that it
    // is gone.
    const read = await view(inbox.id);
    const client = new pg.Client({ connectionString: h.database.url });
    await client.connect();
    let waiting: Promise<{ status: number; body: unknown }> | undefined;
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO delivery.destination_revisions (account_id, destination_id, revision, kind, settings, created_by, created_at)
         VALUES ($1, $2, $3, 'inbox', '{"kind":"inbox","addresses":["octo@example.com"]}'::jsonb, 'test', now())`,
        [accountId, inbox.id, read.revision + 1],
      );
      await client.query("UPDATE delivery.destinations SET revision = $3, version = version + 1, updated_at = now() WHERE account_id = $1 AND id = $2", [accountId, inbox.id, read.revision + 1]);
      waiting = b.send("PATCH", `${BASE}/${inbox.id}`, { name: "Renamed meanwhile" }, ifMatch(read.version));
      await eventually(() => waitingOnDestinations(), (n) => n >= 1, 15_000);
    } finally {
      await client.query("COMMIT");
      await client.end();
    }
    const waited = await waiting;
    assert.deepEqual([waited?.status, code(waited as { body: unknown })], [412, "stale_version"]);
    await assert.rejects(h.sql("DELETE FROM delivery.destination_revisions WHERE destination_id = $1", [destination.id]), /a destination revision never changes/);
  });

  test("a destination is turned off and on, and retired for ever: retiring forgets a webhook's secrets, and a retired one takes no change and no secret", async () => {
    const { destination } = await create({ name: "Short-lived", settings: webhook("https://hooks.example.com/short") });
    const rotated = ok<DestinationWithSecret>(await b.send("POST", `${BASE}/${destination.id}/secret`, { keepPreviousHours: 24 }));
    const off = ok<DestinationView>(await b.send("PATCH", `${BASE}/${destination.id}`, { state: "disabled" }, ifMatch(rotated.destination.version)));
    const on = ok<DestinationView>(await b.send("PATCH", `${BASE}/${destination.id}`, { state: "enabled" }, ifMatch(off.version)));
    assert.deepEqual([off.state, on.state, on.previousSecretUntil !== null], ["disabled", "enabled", true]);
    const retired = ok<DestinationView>(await b.send("PATCH", `${BASE}/${destination.id}`, { state: "retired" }, ifMatch(on.version)));
    assert.deepEqual([retired.state, retired.secretSetAt, retired.previousSecretUntil], ["retired", null, null]);
    const [row] = await h.sql("SELECT secret_sealed, secret_set_at, previous_secret_sealed, previous_secret_until FROM delivery.destinations WHERE id = $1", [destination.id]);
    assert.deepEqual(row, { secret_sealed: null, secret_set_at: null, previous_secret_sealed: null, previous_secret_until: null });
    const again = await b.send("PATCH", `${BASE}/${destination.id}`, { state: "enabled" }, ifMatch(retired.version));
    assert.deepEqual([again.status, code(again)], [409, "destination_retired"]);
    const secret = await b.send("POST", `${BASE}/${destination.id}/secret`, {});
    assert.deepEqual([secret.status, code(secret)], [409, "destination_retired"]);
  });

  test("a new signing secret is shown once; the one it replaces signs for as long as asked, or not at all; only a webhook has one", async () => {
    const { destination, secret } = await create({ name: "Rotating", settings: webhook("https://hooks.example.com/rotating") });
    const kept = ok<DestinationWithSecret>(await b.send("POST", `${BASE}/${destination.id}/secret`, { keepPreviousHours: 24 }));
    assert.match(kept.secret ?? "", SECRET);
    assert.notEqual(kept.secret, secret);
    const until = Date.parse(kept.destination.previousSecretUntil ?? "");
    assert.ok(Math.abs(until - (Date.now() + 24 * 3_600_000)) < 60_000, kept.destination.previousSecretUntil ?? "none");
    assert.equal(kept.destination.version, destination.version + 1);
    // Once its time is past, the one it replaced signs nothing, and the destination says none does.
    await h.sql("UPDATE delivery.destinations SET previous_secret_until = now() - interval '1 minute' WHERE id = $1", [destination.id]);
    assert.equal((await view(destination.id)).previousSecretUntil, null);
    const dropped = ok<DestinationWithSecret>(await b.send("POST", `${BASE}/${destination.id}/secret`, {}));
    assert.equal(dropped.destination.previousSecretUntil, null);
    const [none] = await h.sql("SELECT previous_secret_sealed FROM delivery.destinations WHERE id = $1", [destination.id]);
    assert.equal(none?.previous_secret_sealed, null);
    const audit = await h.sql("SELECT data::text AS d FROM governance.audit_events WHERE account_id = $1 AND data->>'command' = 'destination.secret.rotate' AND data->>'aggregateId' = $2", [accountId, destination.id]);
    assert.equal(audit.length, 2);
    assert.ok(!audit.some((r) => [kept.secret, dropped.secret].some((s) => String(r.d).includes(s as string))));
    const { destination: inbox } = await create({ name: "No secret", settings: { kind: "inbox", addresses: ["octo@example.com"] } });
    const refused = await b.send("POST", `${BASE}/${inbox.id}/secret`, {});
    assert.deepEqual([refused.status, code(refused)], [409, "destination_no_secret"]);
    const tooLong = await b.send("POST", `${BASE}/${destination.id}/secret`, { keepPreviousHours: 169 });
    assert.deepEqual([tooLong.status, code(tooLong)], [400, "invalid_request"]);
  });

  test("only a person changes a destination: Orbit Web's own tasks are refused by the policy, and the refusal is recorded", async () => {
    const service = h.app.get(DestinationsService);
    const before = Number((await h.sql("SELECT count(*) AS n FROM delivery.destinations WHERE account_id = $1", [accountId]))[0]?.n);
    await assert.rejects(service.create(systemActor(accountId, "delivery", randomUUID()), { name: "By a task", settings: { kind: "inbox", addresses: ["octo@example.com"] } }), (err: unknown) => (err as { code?: string }).code === "policy_denied");
    const after = Number((await h.sql("SELECT count(*) AS n FROM delivery.destinations WHERE account_id = $1", [accountId]))[0]?.n);
    assert.equal(after, before);
    const refusals = await h.sql("SELECT principal_type, data->>'cause' AS cause FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.refused' AND data->>'command' = 'destination.create' AND data->>'cause' = 'policy_denied'", [accountId]);
    assert.ok(refusals.length >= 1 && refusals.every((r) => r.principal_type === "system"), JSON.stringify(refusals));
    // Nor does a task change one, rotate its secret, turn it off or retire it.
    const { destination } = await create({ name: "A person's", settings: webhook("https://hooks.example.com/persons") });
    const task = () => systemActor(accountId, "delivery", randomUUID());
    const denied = (err: unknown) => (err as { code?: string }).code === "policy_denied";
    await assert.rejects(service.update(task(), destination.id, { name: "Renamed by a task" }, destination.version), denied);
    await assert.rejects(service.update(task(), destination.id, { settings: webhook("https://elsewhere.example.com/in") }, destination.version), denied);
    await assert.rejects(service.update(task(), destination.id, { state: "disabled" }, destination.version), denied);
    await assert.rejects(service.update(task(), destination.id, { state: "retired" }, destination.version), denied);
    await assert.rejects(service.rotateSecret(task(), destination.id, {}), denied);
    const still = await view(destination.id);
    assert.deepEqual([still.name, still.state, still.revision, still.version, still.secretSetAt], ["A person's", "enabled", 1, destination.version, destination.secretSetAt]);
    const commands = await h.sql(
      "SELECT DISTINCT data->>'command' AS c FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.refused' AND principal_type = 'system' AND data->>'cause' = 'policy_denied' AND data->>'aggregateId' = $2",
      [accountId, destination.id],
    );
    assert.deepEqual(commands.map((r) => r.c).sort(), ["destination.secret.rotate", "destination.update"]);
  });

  test("a template names only destinations of its own account, none retired", async () => {
    const departmentId = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Reporting" }), 201).id;
    const { destination: inbox } = await create({ name: "For the template", settings: { kind: "inbox", addresses: ["octo@example.com"] } });
    const { destination: retiring } = await create({ name: "Soon retired", settings: webhook("https://hooks.example.com/soon") });
    const document = (destinationIds: string[]) => ({ title: "Monthly report", goal: "Write the month's report.", target: { kind: "department", departmentId }, deliverables: [{ name: "report.md", required: true }], destinationIds });
    const made = ok<MissionTemplateView>(await b.send("POST", "/api/automation/templates", { name: "Monthly", document: document([inbox.id, retiring.id]) }), 201);
    assert.deepEqual(made.document.destinationIds, [inbox.id, retiring.id]);
    ok(await b.send("PATCH", `${BASE}/${retiring.id}`, { state: "retired" }, ifMatch(retiring.version)));
    const withRetired = await b.send("POST", "/api/automation/templates", { name: "Retired", document: document([retiring.id]) });
    assert.deepEqual([withRetired.status, code(withRetired)], [422, "destination_retired"]);
    const unknown = await b.send("POST", "/api/automation/templates", { name: "Unknown", document: document([randomUUID()]) });
    assert.deepEqual([unknown.status, code(unknown)], [422, "destination_unknown"]);
    const other = await h.as("dest-neighbour");
    const theirs = ok<DestinationWithSecret>(await other.send("POST", BASE, { name: "Theirs", settings: webhook("https://hooks.example.net/theirs") }), 201);
    const foreign = await b.send("POST", "/api/automation/templates", { name: "Foreign", document: document([theirs.destination.id]) });
    assert.deepEqual([foreign.status, code(foreign)], [422, "destination_unknown"]);
    const notAnId = await b.send("POST", "/api/automation/templates", { name: "Not an id", document: document(["https://hooks.example.com/x"]) });
    assert.deepEqual([notAnId.status, code(notAnId)], [400, "invalid_request"]);
    const changed = await b.send("PATCH", `/api/automation/templates/${made.id}`, { document: document([inbox.id, retiring.id, theirs.destination.id]) }, ifMatch(made.version));
    assert.deepEqual([changed.status, code(changed)], [422, "destination_unknown"]);
    // A destination it already names, retired since, does not stop a change of the rest of it; one newly named does.
    const { destination: another } = await create({ name: "Also retired", settings: { kind: "inbox", addresses: ["octo@example.com"] } });
    ok(await b.send("PATCH", `${BASE}/${another.id}`, { state: "retired" }, ifMatch(another.version)));
    const adding = await b.send("PATCH", `/api/automation/templates/${made.id}`, { document: { ...document([inbox.id, retiring.id, another.id]), goal: "Write the month's report, again." } }, ifMatch(made.version));
    assert.deepEqual([adding.status, code(adding)], [422, "destination_retired"]);
    assert.match(JSON.stringify(adding.body), new RegExp(another.id));
    assert.ok(!JSON.stringify(adding.body).includes(retiring.id), "the one it already named is not what refuses it");
    const edited = ok<MissionTemplateView>(await b.send("PATCH", `/api/automation/templates/${made.id}`, { document: { ...document([inbox.id, retiring.id]), goal: "Write the month's report, again." } }, ifMatch(made.version)));
    assert.deepEqual([edited.revision, edited.document.goal, edited.document.destinationIds], [made.revision + 1, "Write the month's report, again.", [inbox.id, retiring.id]]);
    // The revision it was saved at keeps the destinations it named, a retired one too: what it delivers to is decided
    // when a result is accepted.
    assert.deepEqual(ok<MissionTemplateView>(await b.get(`/api/automation/templates/${made.id}`)).document.destinationIds, [inbox.id, retiring.id]);
  });

  test("another account sees none of them, and cannot change them", async () => {
    const mine = (ok<DestinationView[]>(await b.get(BASE)))[0] as DestinationView;
    const other = await h.as("dest-stranger");
    assert.deepEqual((await other.get(BASE)).body, []);
    assert.equal((await other.get(`${BASE}/${mine.id}`)).status, 404);
    assert.equal((await other.get(`${BASE}/${mine.id}/revisions`)).status, 404);
    assert.equal((await other.send("PATCH", `${BASE}/${mine.id}`, { name: "Taken" }, ifMatch(mine.version))).status, 404);
    assert.equal((await other.send("POST", `${BASE}/${mine.id}/secret`, {})).status, 404);
    assert.equal((await h.anonymous.get(BASE)).status, 401);
    assert.equal((await b.get(`${BASE}/not-an-id`)).status, 404);
  });

  test("an account has at most so many destinations -- a retired one is not counted", async () => {
    const live = Number((await h.sql("SELECT count(*) AS n FROM delivery.destinations WHERE account_id = $1 AND state <> 'retired'", [accountId]))[0]?.n);
    for (let i = live; i < DELIVERY_LIMITS.destinations; i += 1) {
      const id = `00000000-0000-4000-b000-${String(i).padStart(12, "0")}`;
      await h.sql("INSERT INTO delivery.destinations (id, account_id, name, kind, state, revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, 'inbox', 'enabled', 1, 'test', now(), now())", [id, accountId, `Filler ${i}`]);
      await h.sql(`INSERT INTO delivery.destination_revisions (account_id, destination_id, revision, kind, settings, created_by, created_at) VALUES ($1, $2, 1, 'inbox', '{"kind":"inbox","addresses":["octo@example.com"]}'::jsonb, 'test', now())`, [accountId, id]);
    }
    const over = await b.send("POST", BASE, { name: "One too many", settings: { kind: "inbox", addresses: ["octo@example.com"] } });
    assert.deepEqual([over.status, code(over)], [409, "destination_limit"]);
    // One place free, two asking for it at once: one takes it.
    await h.sql("UPDATE delivery.destinations SET state = 'retired' WHERE id = $1", [`00000000-0000-4000-b000-${String(DELIVERY_LIMITS.destinations - 1).padStart(12, "0")}`]);
    const both = await Promise.all([1, 2].map((n) => b.send("POST", BASE, { name: `At once ${n}`, settings: { kind: "inbox", addresses: ["octo@example.com"] } })));
    assert.deepEqual(both.map((r) => [r.status, r.status === 201 ? "" : code(r)]).sort(), [[201, ""], [409, "destination_limit"]]);
    const counted = Number((await h.sql("SELECT count(*) AS n FROM delivery.destinations WHERE account_id = $1 AND state <> 'retired'", [accountId]))[0]?.n);
    assert.equal(counted, DELIVERY_LIMITS.destinations);
  });
});

describe("delivery destinations, where the installation names an internal network", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;

  before(async () => {
    // Beside its internal network, ranges no delivery may reach whatever is named: this host ("this network" and its own
    // address), loopback, link-local with the metadata service.
    const named = ["10.20.0.0/16", "0.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", ...(OWN_V4 === null ? [] : [`${OWN_V4}/32`])];
    h = await startHarness({ env: { ORBIT_WEB_DELIVERY_PRIVATE_ALLOW: named.join(",") } });
    b = h.owner as Browser;
    accountId = h.accountId as string;
  });
  after(async () => h?.close());

  test("an internal address is reached only inside the ranges the installation names, and only when a person marked the destination internal -- never this host, loopback or the metadata service, whatever it names", async () => {
    const made = ok<DestinationWithSecret>(await b.send("POST", BASE, { name: "Internal", settings: webhook("https://10.20.1.2/hook", true) }), 201);
    assert.deepEqual(made.destination.settings, { kind: "webhook", origin: "https://10.20.1.2", private: true });
    const cases: [string, boolean][] = [
      ["https://10.20.1.2/hook", false],
      ["https://10.30.0.1/hook", true],
      ["https://127.0.0.1/hook", true],
      ["https://169.254.169.254/hook", true],
      ["https://0.0.0.0/hook", true],
      ["https://0.1.2.3/hook", true],
      ["https://[::ffff:10.20.1.2]/hook", false],
      ...(OWN_V4 === null ? [] : [[`https://${OWN_V4}/hook`, true] as [string, boolean]]),
    ];
    for (const [url, internal] of cases) {
      const r = await b.send("POST", BASE, { name: "Refused", settings: webhook(url, internal) });
      assert.deepEqual([r.status, code(r)], [422, "destination_unreachable"], `${url} ${internal}`);
    }
    // An address left as it is is held to the rules again: unmarked, this one is never reached.
    const unmarked = await b.send("PATCH", `${BASE}/${made.destination.id}`, { settings: { kind: "webhook", private: false } }, ifMatch(made.destination.version));
    assert.deepEqual([unmarked.status, code(unmarked)], [422, "destination_unreachable"]);
    // A new address alone keeps the word that it is internal: only a person's own word changes it.
    const moved = ok<DestinationView>(await b.send("PATCH", `${BASE}/${made.destination.id}`, { settings: { kind: "webhook", url: "https://10.20.9.9/v2" } }, ifMatch(made.destination.version)));
    assert.deepEqual([moved.revision, moved.settings], [2, { kind: "webhook", origin: "https://10.20.9.9", private: true }]);
    const { destination: byName } = ok<DestinationWithSecret>(await b.send("POST", BASE, { name: "Internal by name", settings: webhook("https://hooks.corp.example/v1", true) }), 201);
    const renamed = ok<DestinationView>(await b.send("PATCH", `${BASE}/${byName.id}`, { settings: { kind: "webhook", url: "https://hooks.corp.example/v2" } }, ifMatch(byName.version)));
    assert.deepEqual([renamed.revision, renamed.settings], [2, { kind: "webhook", origin: "https://hooks.corp.example", private: true }]);
  });

  test("a webhook's address a change leaves as it is, is sealed again for the revision that keeps it", async () => {
    const { destination } = ok<DestinationWithSecret>(await b.send("POST", BASE, { name: "By name", settings: webhook("https://hooks.corp.example/in?k=v") }), 201);
    const marked = ok<DestinationView>(await b.send("PATCH", `${BASE}/${destination.id}`, { settings: { kind: "webhook", private: true } }, ifMatch(destination.version)));
    assert.deepEqual([marked.revision, marked.settings], [2, { kind: "webhook", origin: "https://hooks.corp.example", private: true }]);
    const rows = await h.sql("SELECT revision, url_sealed FROM delivery.destination_revisions WHERE destination_id = $1 ORDER BY revision", [destination.id]);
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0]?.url_sealed, rows[1]?.url_sealed);
    const box = h.app.get(SecretBox);
    assert.equal(box.open(String(rows[1]?.url_sealed), webhookUrlBinding(accountId, destination.id, 2)), "https://hooks.corp.example/in?k=v");
    assert.throws(() => box.open(String(rows[1]?.url_sealed), webhookUrlBinding(accountId, destination.id, 1)), "a revision's seal opens for that revision alone");
  });
});
