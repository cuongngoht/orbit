// A COMPLETED MISSION'S RESULT, DELIVERED (0.8.2, P5-2), end to end on PostgreSQL: a scripted employee in a fake sandbox
// hands in, the account's owner accepts it, and the one fact of that completion makes one delivery per destination its
// template names -- each made once, however often that fact is handled. A webhook is posted through Orbit Web's one way
// out (its name resolved once, every address it resolves to held to the policy -- here by a resolver and receivers of the
// test's own) and signed so that a receiver can tell it is Orbit Web's: another Orbit Web's event source takes it. A mail
// goes from a connected mailbox (a fake provider), written by Orbit Web, and is said taken -- never delivered. The
// account's policy decides each as it is made and again as it goes, and an approval binds exactly what goes: spent only
// while it still stands. What a try heard settles it -- a receipt, a pause before the next try, an end -- and a try whose
// answer nobody heard, or that a stopped worker left, waits for a person: never sent again by itself. Only a person of
// the account says what became of a delivery, on the version they read.
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import {
  DEFAULT_PRESETS,
  ORBIT_WEB_VERSION,
  type ApprovalView,
  type AssignmentView,
  type DeliveryDetail,
  type DeliveryPage,
  type DeliveryState,
  type DeliveryView,
  type DeliveryWebhookBody,
  type DestinationView,
  type DestinationWithSecret,
  type EmailConnectionView,
  type EmployeeDetail,
  type EventSourceWithSecret,
  type MissionAccepted,
  type MissionDetail,
  type MissionTemplateView,
  type RevisionView,
  type RuntimeConnection,
  type StartedEmailSignIn,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { DeliveriesService } from "../../src/contexts/delivery/application/deliveries.service.js";
import { SEND_JOB } from "../../src/contexts/delivery/application/delivery-engine.js";
import { WEBHOOK_TRANSPORT } from "../../src/contexts/delivery/application/webhook-transport.port.js";
import { PinnedWebhookTransport } from "../../src/contexts/delivery/infrastructure/webhook-transport.js";
import { EMAIL_PROVIDERS, EmailProviderError } from "../../src/contexts/email/application/email-provider.port.js";
import { OutboundRepository } from "../../src/contexts/email/infrastructure/outbound.repository.js";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { deferredOwnerActor, systemActor } from "../../src/contexts/shared/application/commands.js";
import { DomainError } from "../../src/contexts/shared/domain.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { MissionTemplatesService } from "../../src/contexts/work/application/mission-templates.service.js";
import { BY_A_PERSON } from "../../src/contexts/work/domain/origin.js";
import { EgressError } from "../../src/infra/egress/pinned-request.js";
import { chainOf } from "../../src/infra/governance/stores.js";
import { ApprovalService } from "../../src/modules/governance/approvals.service.js";
import { FakeEmail, type FakeMailbox } from "../../src/testing/fake-email.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
// Where every name the test's resolver is not told about resolves: an address on the public internet.
const PUBLIC = "93.184.216.34";
// What the employee hands in, and its digest: what a delivery names, never sends.
const DONE = "# Done\n";
const DONE_SHA = createHash("sha256").update(DONE).digest("hex");
const ADA: FakeMailbox = { subject: "ms-ada", mailbox: "ada@contoso.example", displayName: null };

const ifMatch = (v: number): Record<string, string> => ({ "if-match": `"${v}"` });
const code = (r: Reply): string => (r.body as { error?: { code?: string } }).error?.code ?? "";
const message = (r: Reply): string => (r.body as { error?: { message?: string } }).error?.message ?? "";
const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

// One POST a webhook delivery made, as the receiver saw it.
interface Posted {
  url: string;
  host: string;
  // The address it was made to: the one the name resolved to, and was checked.
  address: string;
  headers: Record<string, string>;
  body: string;
}
type Answer = { status: number; retryAfter: string | null };
// How a receiver answers one POST.
type Receiver = (p: Posted) => Promise<Answer>;
const answering =
  (status: number, retryAfter: string | null = null): Receiver =>
  async () => ({ status, retryAfter });
// A receiver that read the request and never answered: the try ran out of time once it was sent.
const silent =
  (host: string): Receiver =>
  async () => {
    throw new EgressError("timeout", "no answer came within 30000 ms", true, { host, port: 443, address: PUBLIC, code: null });
  };
// Another Orbit Web, here: what is posted to it is posted on to `base`, as it came.
const forwardingTo =
  (base: string): Receiver =>
  async (p) => {
    const u = new URL(p.url);
    const r = await fetch(`${base}${u.pathname}${u.search}`, { method: "POST", headers: p.headers, body: p.body });
    await r.arrayBuffer();
    return { status: r.status, retryAfter: null };
  };

// Orbit-Signature checked as a receiver checks it: t=<seconds>,v1=<HMAC-SHA256 of the time, the event's headers and the
// body, keyed by the whole secret>.
function signedBy(secret: string, p: Posted): boolean {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(p.headers["orbit-signature"] ?? "");
  if (m === null) return false;
  const said = [p.headers["orbit-event-id"], p.headers["orbit-event-type"], p.headers["orbit-causal-depth"], p.headers["orbit-correlation-id"]].map((v) => v ?? "");
  return createHmac("sha256", secret).update(`${[m[1], ...said].join("\n")}\n`).update(p.body).digest("hex") === m[2];
}

describe("a completed mission's result, delivered: decided, sent once, settled by what was heard -- and a person's word", () => {
  const fake = new FakeEmail();
  const sandbox = new FakeSandboxProvider();
  // The test's own resolver -- a name answers what `names` says, in turn, its last answer for ever after (a name it is
  // not told about is public); every lookup counted -- and receivers (one answer each, in turn; a host with none left
  // answers 204).
  const names = new Map<string, string[][]>();
  const lookups = new Map<string, number>();
  const receivers = new Map<string, Receiver[]>();
  const posted: Posted[] = [];
  const transport = new PinnedWebhookTransport(null, {
    resolve: async (host) => {
      lookups.set(host, (lookups.get(host) ?? 0) + 1);
      const said = names.get(host);
      if (said === undefined) return [PUBLIC];
      return (said.length > 1 ? said.shift() : said[0]) ?? [];
    },
    send: async (url, to, o) => {
      const p: Posted = { url: url.href, host: url.hostname, address: to.address, headers: Object.fromEntries(Object.entries(o.headers).map(([k, v]) => [k.toLowerCase(), v])), body: o.body?.toString("utf8") ?? "" };
      posted.push(p);
      const next = receivers.get(url.hostname)?.shift();
      return next === undefined ? { status: 204, retryAfter: null } : next(p);
    },
  });
  const postsTo = (host: string): Posted[] => posted.filter((p) => p.host === host);

  let h: Harness;
  let b: Browser;
  let accountId: string;
  let ana: EmployeeDetail;
  let jobs: JobQueue;
  let approvals: ApprovalService;
  // The delivery.send rule's effect in the policy in effect (a new account's default: allow).
  let effect: "allow" | "deny" | "require_approval" = "allow";
  let made = 0;

  const ok = <T>(r: Reply, status = 200): T => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body as T;
  };
  // The account's owner, acting through the service as their own click does (a template's mission given by a person).
  const person = () => deferredOwnerActor({ kind: "owner", accountId, userId: "u", sessionId: "s", username: "octo", fullName: "Octo", email: "o@x", csrfToken: "c", expiresAt: new Date(Date.now() + 60_000).toISOString() }, `test:${Date.now()}`);
  const hire = async (name: string): Promise<EmployeeDetail> => {
    const connection = ok<{ connections: RuntimeConnection[] }>(await b.get("/api/connections")).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    const hired = await b.send("POST", "/api/employees", {
      name,
      profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "A summary.", reportingRule: "Say what was done.", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    return eventually(async () => ok<EmployeeDetail>(await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)), (d) => d.sandbox.state === "READY");
  };
  // A person of the account whose address is verified, planted as the accounts keep one.
  const plantPerson = async (email: string): Promise<void> => {
    const id = randomUUID();
    await h.sql(
      `INSERT INTO app.users (id, account_id, username, full_name, email, email_verified_at, role, password_hash, password_changed_at, disabled_at, created_at, updated_at)
       VALUES ($1, $2, $3, 'A planted person', $4, now(), 'owner', 'not-a-password', now(), NULL, now(), now())`,
      [id, accountId, `p${id.slice(0, 8)}`, email],
    );
  };
  // A revision drafted from the policy in effect, with the delivery.send rule given `to`, validated and published.
  const publish = async (to: typeof effect): Promise<void> => {
    if (to === effect) return;
    const drafted = await b.send("POST", "/api/governance/revisions", {});
    assert.ok(drafted.status === 200 || drafted.status === 201, JSON.stringify(drafted.body));
    const draft = drafted.body as RevisionView;
    const document = draft.document as Constitution;
    assert.ok(document.rules.some((r) => r.action === "delivery.send"), "a new account's policy names delivery.send");
    const edited: Constitution = { ...document, rules: document.rules.map((r) => (r.action === "delivery.send" ? { ...r, effect: to } : r)) };
    ok<RevisionView>(await b.send("PUT", `/api/governance/revisions/${draft.id}`, { document: edited, expectedDigest: draft.digest }));
    const read = ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/validate`));
    ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: read.base, acknowledgedRisk: read.impact?.risk ?? null }));
    effect = to;
  };

  const destination = async (body: Record<string, unknown>): Promise<DestinationWithSecret> => ok<DestinationWithSecret>(await b.send("POST", "/api/automation/destinations", body), 201);
  const webhook = (name: string, url: string): Promise<DestinationWithSecret> => destination({ name, settings: { kind: "webhook", url, private: false } });
  const patchDestination = async (id: string, body: Record<string, unknown>): Promise<DestinationView> => {
    const now = ok<DestinationView>(await b.get(`/api/automation/destinations/${id}`));
    return ok<DestinationView>(await b.send("PATCH", `/api/automation/destinations/${id}`, body, ifMatch(now.version)));
  };
  // A template whose missions Ana does, sending their results to `destinationIds`.
  const template = async (name: string, destinationIds: string[]): Promise<MissionTemplateView> =>
    ok<MissionTemplateView>(
      await b.send("POST", "/api/automation/templates", { name, document: { title: name, goal: "Write the report.", target: { kind: "employee", employeeId: ana.id }, deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Done"], destinationIds } }),
      201,
    );
  const mission = async (id: string): Promise<MissionDetail> => ok<MissionDetail>(await b.get(`/api/missions/${id}`));
  const rootOf = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  // A mission made from `t` by a person, handed in by Ana and accepted by the account's owner: its id.
  const completed = async (t: MissionTemplateView): Promise<string> => {
    const answer = await h.app.get(MissionTemplatesService).createMission(person(), { id: t.id, revision: t.revision }, {}, `deliveries-test:${(made += 1)}`, BY_A_PERSON);
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    const id = (answer.body as MissionAccepted).missionId;
    const m = await eventually(() => mission(id), (x) => rootOf(x).state === "AWAITING_ACCEPTANCE", 30_000);
    const root = rootOf(m);
    const handed = m.handoffs.filter((x) => x.assignmentId === root.id).at(-1);
    ok(await b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: handed?.digest }, ifMatch(root.version)));
    return id;
  };
  // The deliveries a completion made (waited for until there are `count`).
  const deliveriesOf = (missionId: string, count: number): Promise<DeliveryView[]> =>
    eventually(async () => (await mission(missionId)).deliveries, (ds) => ds.length >= count, 15_000);
  const toDestination = (ds: DeliveryView[], dest: { id: string }): string => {
    const d = ds.find((x) => x.destination?.id === dest.id);
    assert.ok(d !== undefined, `no delivery to destination ${dest.id}`);
    return d.id;
  };
  const detail = async (id: string): Promise<DeliveryDetail> => ok<DeliveryDetail>(await b.get(`/api/deliveries/${id}`));
  const until = (id: string, state: DeliveryState, timeoutMs = 20_000): Promise<DeliveryDetail> => eventually(() => detail(id), (x) => x.delivery.state === state, timeoutMs);
  const resolve = async (id: string, outcome: "delivered" | "resend" | "cancel", reason: string): Promise<Reply> => b.send("POST", `/api/deliveries/${id}/resolve`, { outcome, reason }, ifMatch((await detail(id)).delivery.version));
  const approval = async (id: string): Promise<ApprovalView> => ok<ApprovalView>(await b.get(`/api/governance/approvals/${id}`));
  const grant = async (id: string): Promise<Reply> => b.send("POST", `/api/governance/approvals/${id}/grant`, { fingerprint: (await approval(id)).fingerprint });
  const reject = async (id: string): Promise<Reply> => b.send("POST", `/api/governance/approvals/${id}/reject`, { fingerprint: (await approval(id)).fingerprint });
  const execute = (id: string): Promise<Reply> => b.send("POST", `/api/governance/approvals/${id}/execute`);
  const approvalOf = (d: DeliveryView): string => {
    assert.ok(d.approvalId !== null, `delivery ${d.id} waits on no approval`);
    return d.approvalId;
  };
  // A delivery's Needs-me item, its latest.
  const item = async (deliveryId: string): Promise<{ state: string; resolution: string | null; reason: string } | null> => {
    const [row] = await h.sql("SELECT state, resolution, reason FROM workforce.decisions WHERE account_id = $1 AND dedup_key = $2 ORDER BY created_at DESC LIMIT 1", [accountId, `delivery:${deliveryId}`]);
    return row === undefined ? null : { state: String(row.state), resolution: row.resolution === null ? null : String(row.resolution), reason: String(row.reason) };
  };
  // The jobs whose death is recorded on the account's chain, oldest first.
  const deadJobs = async (): Promise<string[]> => (await h.sql("SELECT data->>'jobId' AS id FROM governance.audit_events WHERE account_id = $1 AND event_type = 'job.dead' ORDER BY seq", [accountId])).map((r) => String(r.id));
  // How a delivery settled, by its audit records, oldest first.
  const settledAs = async (deliveryId: string): Promise<string[]> =>
    (await h.sql("SELECT data->>'state' AS state FROM governance.audit_events WHERE account_id = $1 AND event_type = 'delivery.settled' AND data->>'deliveryId' = $2 ORDER BY seq", [accountId, deliveryId])).map((r) => String(r.state));

  before(async () => {
    h = await startHarness({ overrides: [[EMAIL_PROVIDERS, fake], [SANDBOX_PROVIDER, sandbox], [WEBHOOK_TRANSPORT, transport]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    jobs = h.app.get(JobQueue);
    approvals = h.app.get(ApprovalService);
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Delivery office" })).status, 200);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        await t.call("write_file", { path: "/output/report.md", content: DONE });
        await t.call("submit_handoff", { summary: "Done." });
      }),
    });
    ana = await hire("Ana");
  });
  after(async () => h?.close());

  test("a webhook the policy asks the owner about waits for an approval that binds exactly what goes -- its address shown by its origin alone -- and once granted is posted once, signed, settled by the receiver's 2xx; the completion handled again delivers nothing more", async () => {
    await publish("require_approval");
    const { destination: dest, secret } = await webhook("Ticketing", "https://hooks.example.com/in/orbit?token=abc123secret");
    assert.ok(secret !== null);
    const missionId = await completed(await template("Monthly report", [dest.id]));
    const ds = await deliveriesOf(missionId, 1);
    assert.equal(ds.length, 1);
    const waiting = await until(toDestination(ds, dest), "AWAITING_APPROVAL");
    const d = waiting.delivery;
    assert.deepEqual([d.route, d.recipient, d.destination, d.attempts, d.missionTitle], ["webhook", "https://hooks.example.com", { id: dest.id, name: "Ticketing", kind: "webhook", revision: 1 }, 0, "Monthly report"]);
    assert.match(d.detail ?? "", /^The account's policy asks its owner to approve it before it is sent/);
    const a = await approval(approvalOf(d));
    assert.deepEqual([a.action, a.state], ["delivery.send", "pending"]);
    assert.equal(a.summary, 'Deliver the accepted result of "Monthly report" to the webhook "Ticketing" (https://hooks.example.com).');
    assert.deepEqual(a.params, { deliveryId: d.id, destination: dest.id, destinationRevision: 1, recipient: "https://hooks.example.com", operation: "webhook.post", artifactDigest: d.digest, payloadDigest: d.payloadDigest });
    for (const leak of ["abc123secret", "/in/orbit", secret]) assert.ok(!JSON.stringify([a, waiting]).includes(leak), `${leak} is shown`);
    // Exactly what goes: the result by its files' names, sizes and digests -- never their content.
    assert.equal(waiting.content?.kind, "webhook");
    const text = (waiting.content as { body: string }).body;
    assert.equal(digestOf(text), d.payloadDigest);
    const body = JSON.parse(text) as DeliveryWebhookBody;
    assert.deepEqual([body.deliveryId, body.type, body.mission.id, body.mission.title, body.result.digest], [d.id, "MissionCompleted", missionId, "Monthly report", d.digest]);
    const report = body.result.artifacts.find((x) => x.name === "report.md");
    assert.deepEqual([report?.size, report?.sha256], [7, DONE_SHA]);
    assert.ok(!text.includes("# Done"), "a file's content is never sent");
    assert.equal(postsTo("hooks.example.com").length, 0, "nothing goes before the owner approves it");

    assert.equal(ok<ApprovalView>(await grant(a.id)).state, "consumed");
    const sent = await until(d.id, "SENT");
    const [post, ...again] = postsTo("hooks.example.com");
    assert.ok(post !== undefined && again.length === 0, "posted once");
    assert.deepEqual([post.url, post.address], ["https://hooks.example.com/in/orbit?token=abc123secret", PUBLIC]);
    assert.deepEqual(
      [post.headers["orbit-event-id"], post.headers["orbit-event-type"], post.headers["orbit-causal-depth"], post.headers["orbit-correlation-id"], post.headers["user-agent"], post.headers["content-type"]],
      [d.id, "MissionCompleted", "1", `mission:${missionId}`, `OrbitWeb/${ORBIT_WEB_VERSION}`, "application/json"],
    );
    assert.ok(signedBy(secret, post), post.headers["orbit-signature"]);
    assert.ok(!signedBy("orbdl_not-its-secret", post));
    assert.equal(post.body, text, "what goes is exactly what was approved");
    assert.match(sent.delivery.receipt ?? "", /^https:\/\/hooks\.example\.com answered 204 at \d{4}-\d\d-\d\dT/);
    assert.deepEqual(
      sent.attempts.map((x) => [x.attempt, x.state, x.httpStatus, x.outcome]),
      [[1, "succeeded", 204, sent.delivery.receipt]],
    );
    assert.equal(sent.delivery.approvalId, a.id);
    assert.deepEqual(await settledAs(d.id), ["SENT"]);
    assert.equal((await mission(missionId)).state, "completed");

    // The completion's fact kept twice -- handled again -- delivers nothing more.
    const copy = await h.sql(
      `INSERT INTO workforce.events (id, account_id, type, schema_version, aggregate_type, aggregate_id, aggregate_version, ordinal, actor, occurred_at, correlation_id, causation_id, mission_id, payload)
       SELECT gen_random_uuid(), account_id, type, schema_version, aggregate_type, aggregate_id, aggregate_version + 1000, ordinal, actor, now(), correlation_id, causation_id, mission_id, payload
       FROM workforce.events WHERE account_id = $1 AND type = 'MissionCompleted' AND aggregate_id = $2 RETURNING id`,
      [accountId, missionId],
    );
    assert.equal(copy.length, 1);
    const copied = String(copy[0]?.id);
    h.app.get(EventDispatcher).wake();
    await eventually(async () => (await h.sql("SELECT 1 FROM workforce.consumer_inbox WHERE consumer_id = 'delivery.completed' AND event_id = $1", [copied])).length, (n) => n === 1, 15_000);
    await jobs.drained();
    assert.equal((await mission(missionId)).deliveries.length, 1);
    assert.equal(postsTo("hooks.example.com").length, 1);
  });

  test("let go by the policy, a webhook is posted at once and settled by what its receiver answered: a busy one tried again after its own Retry-After, a redirect never followed, a refusal -- or a status HTTP does not define -- the end, the mission accepted all along", async () => {
    await publish("allow");
    const flaky = (await webhook("Flaky", "https://flaky.example.com/in")).destination;
    const moved = (await webhook("Moved", "https://moved.example.com/in")).destination;
    const refuses = (await webhook("Refuses", "https://refuses.example.com/in")).destination;
    const odd = (await webhook("Odd", "https://odd.example.com/in")).destination;
    receivers.set("flaky.example.com", [answering(503, "1"), answering(200)]);
    receivers.set("moved.example.com", [answering(302)]);
    receivers.set("refuses.example.com", [answering(400)]);
    receivers.set("odd.example.com", [answering(999)]);
    const missionId = await completed(await template("Weekly figures", [flaky.id, moved.id, refuses.id, odd.id]));
    const ds = await deliveriesOf(missionId, 4);

    const busy = await until(toDestination(ds, flaky), "SENT", 30_000);
    const [second, first, ...more] = busy.attempts;
    assert.ok(first !== undefined && second !== undefined && more.length === 0, JSON.stringify(busy.attempts));
    assert.deepEqual([first.attempt, first.state, first.httpStatus, first.outcome], [1, "failed", 503, "https://flaky.example.com answered 503: it is tried again later."]);
    assert.deepEqual([second.attempt, second.state, second.httpStatus], [2, "succeeded", 200]);
    assert.ok(Date.parse(second.startedAt) - Date.parse(first.endedAt ?? "") >= 900, "tried again only once the second its receiver asked for passed");
    assert.equal(postsTo("flaky.example.com").length, 2);

    const redirected = await until(toDestination(ds, moved), "FAILED");
    assert.match(redirected.delivery.detail ?? "", /^https:\/\/moved\.example\.com answered 302, a redirect: a delivery never follows one\. Set the destination/);
    assert.deepEqual(redirected.attempts.map((x) => [x.attempt, x.state, x.httpStatus]), [[1, "failed", 302]]);
    const refused = await until(toDestination(ds, refuses), "FAILED");
    assert.equal(refused.delivery.detail, "https://refuses.example.com refused it (400).");
    // A status HTTP does not define is a refusal as plainly: said, and kept as no status -- never taken for a try whose
    // answer was lost.
    const undefinedStatus = await until(toDestination(ds, odd), "FAILED");
    assert.equal(undefinedStatus.delivery.detail, "https://odd.example.com refused it (999).");
    assert.deepEqual(undefinedStatus.attempts.map((x) => [x.attempt, x.state, x.httpStatus, x.outcome]), [[1, "failed", null, "https://odd.example.com refused it (999)."]]);
    for (const [d, name, origin] of [
      [redirected.delivery, "Moved", "https://moved.example.com"],
      [refused.delivery, "Refuses", "https://refuses.example.com"],
      [undefinedStatus.delivery, "Odd", "https://odd.example.com"],
    ] as const) {
      assert.deepEqual(await item(d.id), { state: "open", resolution: null, reason: `"${name}" (${origin}): ${d.detail}` });
      assert.deepEqual(await settledAs(d.id), ["FAILED"]);
    }
    await jobs.drained();
    assert.deepEqual([postsTo("moved.example.com").length, postsTo("refuses.example.com").length, postsTo("odd.example.com").length], [1, 1, 1], "an end is never tried again");
    assert.equal((await mission(missionId)).state, "completed", "a delivery that failed leaves the mission accepted");
  });

  test("a try sent with no answer may have arrived: it waits for a person, never sent again by itself, and a person's resend posts the same event again", async () => {
    await publish("allow");
    const { destination: dest, secret } = await webhook("Slow", "https://slow.example.com/in");
    receivers.set("slow.example.com", [silent("slow.example.com")]);
    const missionId = await completed(await template("Slow report", [dest.id]));
    const ds = await deliveriesOf(missionId, 1);
    const lost = await until(toDestination(ds, dest), "NEEDS_RECONCILIATION");
    const d = lost.delivery;
    assert.equal(d.detail, "It was sent and no answer came (no answer came within 30000 ms): it may have arrived. Orbit Web never sends it again by itself -- ask the receiver, then mark it delivered, or send it again.");
    assert.deepEqual(lost.attempts.map((x) => [x.attempt, x.state, x.httpStatus]), [[1, "unknown", null]]);
    assert.deepEqual(await item(d.id), { state: "open", resolution: null, reason: `"Slow" (https://slow.example.com): ${d.detail}` });
    await jobs.drained();
    assert.equal(postsTo("slow.example.com").length, 1, "never sent again by itself");

    ok(await resolve(d.id, "resend", "The receiver says it never got it."));
    assert.deepEqual(await item(d.id), { state: "resolved", resolution: "sent again", reason: `"Slow" (https://slow.example.com): ${d.detail}` });
    const sent = await until(d.id, "SENT");
    const [first, second, ...more] = postsTo("slow.example.com");
    assert.ok(first !== undefined && second !== undefined && more.length === 0);
    assert.deepEqual([second.headers["orbit-event-id"], second.body], [first.headers["orbit-event-id"], first.body], "the same event: its receiver keeps it once");
    assert.ok(signedBy(secret as string, second));
    assert.deepEqual(sent.attempts.map((x) => [x.attempt, x.state]), [
      [2, "succeeded"],
      [1, "unknown"],
    ]);
    assert.deepEqual(await settledAs(d.id), ["NEEDS_RECONCILIATION", "SENT"]);
    for (const [outcome, refusal] of [
      ["delivered", "delivery_not_attestable"],
      ["cancel", "delivery_not_cancellable"],
      ["resend", "delivery_not_resendable"],
    ] as const) {
      const r = await resolve(d.id, outcome, "Once more.");
      assert.deepEqual([r.status, code(r)], [409, refusal], outcome);
    }
    assert.equal(postsTo("slow.example.com").length, 2);
  });

  test("a try a stopped worker left -- sent, its answer not yet heard -- is never sent again: a job of another key leaves it be, the next try of its own job finds it under way and leaves it for a person, and the first try's answer, when it comes, changes nothing", async () => {
    await publish("allow");
    const dest = (await webhook("Held", "https://held.example.com/in")).destination;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    receivers.set("held.example.com", [
      async () => {
        await gate;
        return { status: 200, retryAfter: null };
      },
    ]);
    try {
      const missionId = await completed(await template("Held report", [dest.id]));
      const id = toDestination(await deliveriesOf(missionId, 1), dest);
      const sending = await until(id, "SENDING");
      assert.deepEqual(sending.attempts.map((x) => [x.attempt, x.state]), [[1, "sending"]]);
      await eventually(() => postsTo("held.example.com").length, (n) => n === 1);
      // A job of another key -- one a person's word or a cancellation left behind -- is not the delivery's: its try under
      // way is its own job's, never taken for one a stopped worker left.
      const stale = await jobs.enqueue(accountId, SEND_JOB, `${id}:stale`, { deliveryId: id });
      await eventually(async () => (await jobs.get(accountId, stale.id))?.state, (s) => s === "done");
      const untouched = await detail(id);
      assert.deepEqual([untouched.delivery.state, untouched.delivery.version], ["SENDING", sending.delivery.version]);
      assert.deepEqual(untouched.attempts.map((x) => [x.attempt, x.state]), [[1, "sending"]]);
      // Its worker stopped: its lease runs out, and its job is taken again.
      const expired = await h.sql(
        "UPDATE workforce.jobs SET lease_until = now() - interval '1 second' WHERE account_id = $1 AND kind = $2 AND state = 'leased' AND dedup_key = (SELECT send_job FROM delivery.deliveries WHERE account_id = $1 AND id = $3) RETURNING id",
        [accountId, SEND_JOB, id],
      );
      assert.equal(expired.length, 1);
      jobs.kick();
      const left = await until(id, "NEEDS_RECONCILIATION");
      assert.match(left.delivery.detail ?? "", /^Orbit Web sent it and stopped before it heard the answer/);
      assert.deepEqual(left.attempts.map((x) => [x.attempt, x.state]), [[1, "unknown"]]);
      assert.equal((await item(id))?.state, "open");
      release();
      await jobs.drained();
      const later = await detail(id);
      assert.deepEqual([later.delivery.state, later.delivery.version, later.delivery.attempts], ["NEEDS_RECONCILIATION", left.delivery.version, 1], "what the first try heard after changes nothing");
      assert.equal(postsTo("held.example.com").length, 1, "never sent again");
    } finally {
      release();
    }
  });

  test("a webhook's name is looked up once for each try, every address it resolves to held to the policy and the POST made to the address checked: a name that turns into the metadata service after its lookup is posted to where it pointed when checked; one that resolves to the metadata service, or to a private address beside a public one, is never posted to; one that resolves to nothing is tried again -- never by a job of another key -- until a person calls it off", async () => {
    await publish("allow");
    names.set("rebind.example.net", [[PUBLIC], ["169.254.169.254"]]);
    names.set("metadata.example.net", [["169.254.169.254"]]);
    names.set("mixed.example.net", [[PUBLIC, "10.0.0.5"]]);
    names.set("nowhere.example.net", [[]]);
    const rebind = (await webhook("Rebind", "https://rebind.example.net/in")).destination;
    const metadata = (await webhook("Metadata", "https://metadata.example.net/in")).destination;
    const mixed = (await webhook("Mixed", "https://mixed.example.net/in")).destination;
    const nowhere = (await webhook("Nowhere", "https://nowhere.example.net/in")).destination;
    const missionId = await completed(await template("Name checks", [rebind.id, metadata.id, mixed.id, nowhere.id]));
    const ds = await deliveriesOf(missionId, 4);
    // Looked up once, and posted to the address that was checked: a second lookup would have reached the metadata service.
    await until(toDestination(ds, rebind), "SENT");
    assert.deepEqual(postsTo("rebind.example.net").map((x) => x.address), [PUBLIC]);
    const toMetadata = await until(toDestination(ds, metadata), "FAILED");
    assert.equal(toMetadata.delivery.detail, "It is never sent there: metadata.example.net:443 resolves to 169.254.169.254, which this request may not reach.");
    const toMixed = await until(toDestination(ds, mixed), "FAILED");
    assert.equal(toMixed.delivery.detail, "It is never sent there: mixed.example.net:443 resolves to 10.0.0.5, which this request may not reach.");
    const waiting = await until(toDestination(ds, nowhere), "RETRY_WAIT");
    const id = waiting.delivery.id;
    // Its own job's next try is held off while the test looks (it would look the name up again).
    await eventually(
      () => h.sql("UPDATE workforce.jobs SET run_at = now() + interval '1 hour' WHERE account_id = $1 AND kind = $2 AND state = 'retry_wait' AND dedup_key = (SELECT send_job FROM delivery.deliveries WHERE account_id = $1 AND id = $3) RETURNING id", [accountId, SEND_JOB, id]),
      (rows) => rows.length === 1,
    );
    assert.equal(waiting.delivery.detail, "It could not be sent (nowhere.example.net does not resolve): it is tried again later.");
    assert.ok(waiting.delivery.nextAttemptAt !== null, "it says when it is tried again");
    assert.equal(await item(id), null, "a try again asks nobody");
    assert.deepEqual(
      ["rebind.example.net", "metadata.example.net", "mixed.example.net", "nowhere.example.net"].map((n) => lookups.get(n)),
      [1, 1, 1, 1],
      "one lookup for each try",
    );
    // A job of another key -- one a person's word or a cancellation left behind -- is not the one its row names: waiting
    // for its own job's next try, it is not tried now.
    await jobs.enqueue(accountId, SEND_JOB, `${id}:stale`, { deliveryId: id });
    await jobs.drained();
    const still = await detail(id);
    assert.deepEqual([still.delivery.state, still.delivery.attempts, still.delivery.version, lookups.get("nowhere.example.net")], ["RETRY_WAIT", 1, waiting.delivery.version, 1]);
    ok(await resolve(id, "cancel", "The receiver is gone."));
    const cancelled = await detail(id);
    assert.deepEqual([cancelled.delivery.state, cancelled.delivery.detail, cancelled.delivery.nextAttemptAt], ["CANCELLED", "Cancelled by a person of the account: The receiver is gone.", null]);
    const job = await h.sql("SELECT state FROM workforce.jobs WHERE account_id = $1 AND kind = $2 AND payload->>'deliveryId' = $3", [accountId, SEND_JOB, id]);
    assert.ok(job.length > 0 && job.every((j) => ["cancelled", "done"].includes(String(j.state))), JSON.stringify(job));
    await jobs.drained();
    assert.equal((await detail(id)).delivery.state, "CANCELLED");
    assert.deepEqual(await settledAs(id), ["CANCELLED"]);
    assert.deepEqual(
      ["rebind.example.net", "metadata.example.net", "mixed.example.net", "nowhere.example.net"].map((n) => postsTo(n).length),
      [1, 0, 0, 0],
    );
  });

  test("an email destination's mail goes from its mailbox, written by Orbit Web, and is said taken -- never delivered -- and a reply to it is known for Orbit Web's own; refused, it ends; its answer lost, it waits for a person", async () => {
    await publish("allow");
    const started = ok<StartedEmailSignIn>(await b.send("POST", "/api/email/sign-ins", { provider: "microsoft", send: true }), 201);
    const ada = ok<EmailConnectionView>(await b.send("POST", "/api/email/sign-ins/finish", fake.microsoft.signIn(started.authorizationUrl, ADA)));
    const board = (await destination({ name: "Board", settings: { kind: "email", connectionId: ada.id, recipients: ["cfo@example.com", "board@example.org"] } })).destination;
    const t = await template("Board pack", [board.id]);
    const missionId = await completed(t);
    const id = toDestination(await deliveriesOf(missionId, 1), board);
    const taken = await until(id, "ACCEPTED_BY_PROVIDER");
    const messageId = `<${id}@contoso.example>`;
    assert.deepEqual([taken.delivery.route, taken.delivery.recipient, taken.delivery.attempts], ["email", "cfo@example.com, board@example.org", 1]);
    const receipt = taken.delivery.receipt ?? "";
    assert.ok(receipt.startsWith("ada@contoso.example's provider took it to send at ") && receipt.endsWith(` (Message-ID ${messageId}); nothing says anyone received it.`), receipt);
    assert.deepEqual(taken.attempts.map((x) => [x.attempt, x.state, x.outcome]), [[1, "succeeded", "its mailbox's provider took it to send"]]);
    const [mail, ...more] = fake.microsoft.sent.filter((m) => m.headers["x-orbit-web-outbound"] === id);
    assert.ok(mail !== undefined && more.length === 0, "handed over once");
    assert.deepEqual([mail.to, mail.cc, mail.subject, mail.headers["message-id"], mail.headers["auto-submitted"]], [["cfo@example.com", "board@example.org"], [], "Delivered: Board pack", messageId, "auto-generated"]);
    const text = mail.text.replace(/\r\n/g, "\n");
    assert.ok(text.includes("report.md") && text.includes(DONE_SHA) && !text.includes("# Done"), text);
    assert.deepEqual(taken.content, { kind: "email", subject: mail.subject, text });
    assert.deepEqual(await settledAs(id), ["ACCEPTED_BY_PROVIDER"]);
    // A reply to it is known for Orbit Web's own: never taken in as new mail, as deep in automation as the mission it delivered.
    const outbound = h.app.get(OutboundRepository);
    assert.equal(await outbound.exists(accountId, id), true);
    assert.equal(await outbound.answeredDepth(accountId, ada.id, [messageId], null), 0);

    // Refused by its provider: it ends, and a person is asked.
    fake.microsoft.next.send = new EmailProviderError("refused", "Sending the mail: the provider refused it (403)");
    const again = toDestination(await deliveriesOf(await completed(t), 1), board);
    const refused = await until(again, "FAILED");
    assert.equal(refused.delivery.detail, "Not sent: its mailbox's provider refused it (Sending the mail: the provider refused it (403)).");
    assert.equal(fake.microsoft.sent.filter((m) => m.headers["x-orbit-web-outbound"] === again).length, 0);
    assert.equal((await item(again))?.state, "open");
    // Sent again, its answer lost on the way back: taken or not, nobody knows -- it waits for a person.
    fake.microsoft.answersLost = 1;
    ok(await resolve(again, "resend", "The mailbox may send again."));
    const unknown = await until(again, "NEEDS_RECONCILIATION");
    assert.match(unknown.delivery.detail ?? "", /^Its mailbox's provider may have taken it to send, and whether it did is not known/);
    assert.deepEqual(unknown.attempts.map((x) => [x.attempt, x.state]), [
      [2, "unknown"],
      [1, "failed"],
    ]);
    await jobs.drained();
    assert.equal(fake.microsoft.sent.filter((m) => m.headers["x-orbit-web-outbound"] === again).length, 1, "handed over once, never again by itself");
    assert.equal((await detail(again)).delivery.state, "NEEDS_RECONCILIATION");
    assert.deepEqual(await settledAs(again), ["FAILED", "NEEDS_RECONCILIATION"]);
  });

  test("an approval binds exactly what goes and is spent only while it still stands: rejected, it cancels; unanswered, it fails; a destination turned off or changed holds it; a changed body is refused -- and one granted already is carried out once the delivery stands again", async () => {
    await publish("require_approval");
    const approved = (await webhook("Approved", "https://approved.example.com/in")).destination;
    const paused = (await webhook("Paused", "https://paused.example.com/in")).destination;
    const moving = (await webhook("Moving", "https://moving.example.com/in")).destination;
    const tampered = (await webhook("Tampered", "https://tampered.example.com/in")).destination;
    const missionId = await completed(await template("Quarterly review", [approved.id, paused.id, moving.id, tampered.id]));
    const ds = await deliveriesOf(missionId, 4);
    const asked = async (id: string): Promise<DeliveryView> => (await until(id, "AWAITING_APPROVAL")).delivery;

    // Rejected: cancelled. Sent again, the owner is asked again -- and nobody answers in time: it fails.
    let a = await asked(toDestination(ds, approved));
    const first = approvalOf(a);
    ok(await reject(first));
    a = (await until(a.id, "CANCELLED")).delivery;
    assert.equal(a.detail, "The account's owner did not approve it.");
    ok(await resolve(a.id, "resend", "Ask again."));
    a = await asked(a.id);
    const second = approvalOf(a);
    assert.notEqual(second, first);
    await h.sql("UPDATE governance.approvals SET expires_at = now() - interval '1 minute' WHERE id = $1", [second]);
    await approvals.expireDue();
    a = (await until(a.id, "FAILED")).delivery;
    assert.equal(a.detail, "Nobody approved it in time: send it again to ask again.");
    // Asked a third time, and granted while its destination is turned off: it does not go, and the approval stays granted.
    ok(await resolve(a.id, "resend", "Ask once more."));
    a = await asked(a.id);
    const third = approvalOf(a);
    assert.ok(![first, second].includes(third));
    await patchDestination(approved.id, { state: "disabled" });
    const off = await grant(third);
    assert.deepEqual([off.status, code(off)], [409, "action_not_current"]);
    assert.match(message(off), /its destination "Approved" is turned off/);
    assert.equal((await approval(third)).state, "granted");
    assert.equal((await detail(a.id)).delivery.state, "AWAITING_APPROVAL");
    // Called off, its destination turned on, sent again as it was: the approval granted for exactly it is carried out.
    ok(await resolve(a.id, "cancel", "Not now."));
    await patchDestination(approved.id, { state: "enabled" });
    ok(await resolve(a.id, "resend", "Now."));
    a = await asked(a.id);
    assert.equal(a.approvalId, third, "the very approval granted for it");
    assert.match(a.detail ?? "", /^The account's owner approved exactly this already: it is sent once that approval is carried out/);
    assert.equal(postsTo("approved.example.com").length, 0);
    assert.equal(ok<ApprovalView>(await execute(third)).state, "consumed");
    await until(a.id, "SENT");
    assert.equal(postsTo("approved.example.com").length, 1);

    // Granted while its destination is turned off, carried out once it is on again.
    const p = await asked(toDestination(ds, paused));
    await patchDestination(paused.id, { state: "disabled" });
    const notNow = await grant(approvalOf(p));
    assert.deepEqual([notNow.status, code(notNow)], [409, "action_not_current"]);
    await patchDestination(paused.id, { state: "enabled" });
    assert.equal(ok<ApprovalView>(await execute(approvalOf(p))).state, "consumed");
    await until(p.id, "SENT");
    assert.equal(postsTo("paused.example.com").length, 1);

    // Its destination now delivers elsewhere: what was approved does not go there; sent again, it is asked again for where
    // it delivers now.
    let m = await asked(toDestination(ds, moving));
    const before = approvalOf(m);
    await patchDestination(moving.id, { settings: { kind: "webhook", url: "https://moving.example.com/new", private: false } });
    const changed = await grant(before);
    assert.deepEqual([changed.status, code(changed)], [409, "action_not_current"]);
    assert.match(message(changed), /its destination "Moving" changed since it was decided \(revision 1, now 2\)/);
    ok(await resolve(m.id, "cancel", "It moved."));
    ok(await resolve(m.id, "resend", "To where it is now."));
    m = await asked(m.id);
    assert.equal(m.destination?.revision, 2);
    const now = approvalOf(m);
    assert.notEqual(now, before);
    assert.equal((await approval(now)).params.destinationRevision, 2);
    assert.equal(ok<ApprovalView>(await grant(now)).state, "consumed");
    await until(m.id, "SENT");
    assert.deepEqual(
      postsTo("moving.example.com").map((x) => x.url),
      ["https://moving.example.com/new"],
    );
    const stale = await execute(before);
    assert.deepEqual([stale.status, code(stale)], [409, "action_not_current"], "the approval for where it went before never sends it");

    // What it sends changed since it was approved: refused, never sent. The database keeps a body and its digest
    // together, so a body changed alone is refused there; one rewritten with its digest is refused by the approval.
    const c = await asked(toDestination(ds, tampered));
    await assert.rejects(
      () => h.sql("UPDATE delivery.deliveries SET payload = payload || ' ' WHERE account_id = $1 AND id = $2", [accountId, c.id]),
      (err: unknown) => (err as { code?: string }).code === "23514",
    );
    await h.sql(
      "UPDATE delivery.deliveries SET payload = payload || ' ', payload_digest = encode(sha256(convert_to(payload || ' ', 'UTF8')), 'hex') WHERE account_id = $1 AND id = $2",
      [accountId, c.id],
    );
    const forged = await grant(approvalOf(c));
    assert.deepEqual([forged.status, code(forged)], [409, "fingerprint_mismatch"]);
    await jobs.drained();
    assert.equal(postsTo("tampered.example.com").length, 0);
    assert.equal((await detail(c.id)).delivery.state, "AWAITING_APPROVAL");
  });

  test("an inbox destination puts the result in each person's Needs me; to an address no person of the account has now it waits for a person, who says it was delivered", async () => {
    await plantPerson("lan@example.com");
    const people = (await destination({ name: "People", settings: { kind: "inbox", addresses: ["octo@example.com", "lan@example.com"] } })).destination;
    // Lan's access is turned off before the result is delivered.
    await h.sql("UPDATE app.users SET disabled_at = now() WHERE account_id = $1 AND email = 'lan@example.com'", [accountId]);
    const missionId = await completed(await template("Team notes", [people.id]));
    const ds = await deliveriesOf(missionId, 2);
    const to = (address: string): string => {
      const d = ds.find((x) => x.recipient === address);
      assert.ok(d !== undefined, `no delivery to ${address}`);
      return d.id;
    };
    const octo = await until(to("octo@example.com"), "SENT");
    const [owner] = await h.sql("SELECT id FROM app.users WHERE account_id = $1 AND email = 'octo@example.com'", [accountId]);
    assert.match(octo.delivery.receipt ?? "", new RegExp(`^inbox:${String(owner?.id)}:`));
    assert.deepEqual(octo.attempts.map((x) => [x.attempt, x.state, x.outcome]), [[1, "succeeded", "put in their Needs me"]]);
    const notice = await h.sql("SELECT title, state FROM workforce.decisions WHERE account_id = $1 AND kind = 'report' AND dedup_key = $2", [accountId, `report:${octo.delivery.handoffId}:octo@example.com`]);
    assert.deepEqual(notice.map((r) => [r.title, r.state]), [["Report: Team notes", "open"]]);

    const lan = await until(to("lan@example.com"), "PENDING_CHANNEL");
    assert.equal(lan.delivery.detail, "No person of this account has the verified email lan@example.com: deliver it yourself, then mark it delivered.");
    const reason = `"People" (lan@example.com): ${lan.delivery.detail}`;
    assert.deepEqual(await item(lan.delivery.id), { state: "open", resolution: null, reason });
    ok(await resolve(lan.delivery.id, "delivered", "Handed over at the meeting."));
    const attested = await detail(lan.delivery.id);
    assert.equal(attested.delivery.state, "SENT");
    assert.match(attested.delivery.receipt ?? "", /^attested by .+ at \S+: Handed over at the meeting\.$/);
    assert.deepEqual(await item(lan.delivery.id), { state: "resolved", resolution: "delivered", reason });
    assert.deepEqual(await settledAs(lan.delivery.id), ["PENDING_CHANNEL", "SENT"]);
  });

  test("only a person of the account says what became of a delivery, on the version they read: another account sees nothing of it, Orbit Web's own tasks may say nothing, and the list is filtered by state and by destination", async () => {
    const page = ok<DeliveryPage>(await b.get("/api/deliveries?limit=100"));
    const one = page.items.find((x) => x.destination?.name === "Held");
    assert.ok(one !== undefined && one.state === "NEEDS_RECONCILIATION", JSON.stringify(page.items.map((x) => [x.destination?.name, x.state])));
    const stranger = await h.as("deliveries-stranger");
    assert.equal((await stranger.send("POST", "/api/office/setup", { name: "Another office" })).status, 200);
    assert.equal((await stranger.get(`/api/deliveries/${one.id}`)).status, 404);
    assert.equal((await stranger.send("POST", `/api/deliveries/${one.id}/resolve`, { outcome: "delivered", reason: "Mine now." }, ifMatch(one.version))).status, 404);
    assert.deepEqual(ok<DeliveryPage>(await stranger.get("/api/deliveries")).items, []);
    assert.equal((await b.send("POST", `/api/deliveries/${one.id}/resolve`, { outcome: "delivered", reason: "Read nothing." })).status, 428);
    assert.equal((await b.send("POST", `/api/deliveries/${one.id}/resolve`, { outcome: "delivered", reason: "Read long ago." }, ifMatch(one.version - 1))).status, 412);
    await assert.rejects(
      () => h.app.get(DeliveriesService).resolve(systemActor(accountId, "automation:test", `test:${Date.now()}`), one.id, { outcome: "delivered", reason: "An automation says so." }, one.version),
      (err: unknown) => err instanceof DomainError && err.code === "person_only",
    );
    assert.equal((await detail(one.id)).delivery.state, "NEEDS_RECONCILIATION", "nothing was said");
    const sent = ok<DeliveryPage>(await b.get("/api/deliveries?state=SENT&limit=100"));
    assert.ok(sent.items.length > 0 && sent.items.every((x) => x.state === "SENT"), JSON.stringify(sent.items.map((x) => x.state)));
    assert.deepEqual(ok<DeliveryPage>(await b.get(`/api/deliveries?destinationId=${one.destination?.id ?? ""}`)).items.map((x) => x.id), [one.id]);
  });

  test("another Orbit Web's event source takes what a delivery posts: its secret given to the destination, never shown back -- the delivery signed with it, kept there once, as deep and as correlated as it was sent", async () => {
    await publish("allow");
    const s = ok<EventSourceWithSecret>(await b.send("POST", "/api/automation/sources", { name: "The other office's results", kind: "generic_webhook" }), 201);
    const made = await destination({ name: "Other Orbit Web", settings: { kind: "webhook", url: `https://orbit-b.example.com${s.source.hookPath as string}`, private: false }, secret: s.secret });
    assert.equal(made.secret, null, "a secret a person gave is never shown back");
    receivers.set("orbit-b.example.com", [forwardingTo(h.url)]);
    const missionId = await completed(await template("Shared results", [made.destination.id]));
    const id = toDestination(await deliveriesOf(missionId, 1), made.destination);
    const sent = await until(id, "SENT");
    assert.match(sent.delivery.receipt ?? "", /^https:\/\/orbit-b\.example\.com answered 202 at /);
    const kept = await h.sql("SELECT external_event_id, event_type, causal_depth, correlation_id FROM automation.incoming_events WHERE account_id = $1 AND source_id = $2", [accountId, s.source.id]);
    assert.deepEqual(
      kept.map((r) => [r.external_event_id, r.event_type, Number(r.causal_depth), r.correlation_id]),
      [[id, "MissionCompleted", 1, `mission:${missionId}`]],
    );
  });

  test("a send job whose worker stopped during its last attempt, its try under way, leaves its delivery to a person -- it may have arrived -- never waiting for a try that will not come", async () => {
    await publish("allow");
    const stopped = (await webhook("Stopped", "https://stopped.example.com/in")).destination;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    receivers.set("stopped.example.com", [
      async () => {
        await gate;
        return { status: 200, retryAfter: null };
      },
    ]);
    try {
      const missionId = await completed(await template("Stopped report", [stopped.id]));
      // Under way, its answer not yet heard, when its worker stopped -- on its job's last attempt.
      const underWay = toDestination(await deliveriesOf(missionId, 1), stopped);
      await until(underWay, "SENDING");
      await eventually(() => postsTo("stopped.example.com").length, (n) => n === 1);
      const [lost] = await h.sql(
        "UPDATE workforce.jobs SET max_attempts = attempts, lease_until = now() - interval '1 second' WHERE account_id = $1 AND kind = $2 AND state = 'leased' AND dedup_key = (SELECT send_job FROM delivery.deliveries WHERE account_id = $1 AND id = $3) RETURNING id",
        [accountId, SEND_JOB, underWay],
      );
      assert.ok(lost !== undefined, "its job is under way");
      jobs.kick();
      const left = await until(underWay, "NEEDS_RECONCILIATION");
      assert.equal(
        left.delivery.detail,
        "Orbit Web may have sent it, and its try ended before it was settled (its worker stopped during its last attempt): it may have arrived. Orbit Web never sends it again by itself -- ask the receiver, then mark it delivered, or send it again.",
      );
      assert.deepEqual(left.attempts.map((x) => [x.attempt, x.state, x.outcome]), [[1, "unknown", "its job died before its answer was settled: its worker stopped during its last attempt"]]);
      assert.equal((await item(underWay))?.state, "open");
      assert.equal((await jobs.get(accountId, String(lost.id)))?.state, "dead");
      release();
      await eventually(async () => (await h.sql("SELECT count(*)::int AS n FROM workforce.jobs WHERE account_id = $1 AND state = 'leased'", [accountId]))[0]?.n, (n) => n === 0);
      await jobs.drained();
      const later = await detail(underWay);
      assert.deepEqual([later.delivery.state, later.delivery.version], ["NEEDS_RECONCILIATION", left.delivery.version], "what the stopped try heard after changes nothing");
      assert.deepEqual(await settledAs(underWay), ["NEEDS_RECONCILIATION"]);
      assert.ok((await deadJobs()).includes(String(lost.id)), "its death is on the account's chain");
      assert.equal(postsTo("stopped.example.com").length, 1, "never sent again by itself");
    } finally {
      release();
    }
  });

  test("a send job whose last try fails before anything went out ends its delivery, saying why -- a person sends it again or cancels it -- never leaving it to wait for a try that will not come", async () => {
    await publish("allow");
    const busy = (await webhook("Busy", "https://busy.example.com/in")).destination;
    receivers.set("busy.example.com", [answering(503, "3600")]);
    const missionId = await completed(await template("Busy report", [busy.id]));
    // Waiting for its next try, when that try -- its job's last -- fails before anything goes out (a fault of the test's
    // own: the number the try would take is taken already, so it fails as it is written).
    const waiting = toDestination(await deliveriesOf(missionId, 1), busy);
    const paused = await until(waiting, "RETRY_WAIT");
    const [last] = await eventually(
      () => h.sql("UPDATE workforce.jobs SET max_attempts = 1, run_at = now() WHERE account_id = $1 AND kind = $2 AND state = 'retry_wait' AND dedup_key = (SELECT send_job FROM delivery.deliveries WHERE account_id = $1 AND id = $3) RETURNING id", [accountId, SEND_JOB, waiting]),
      (rows) => rows.length === 1,
    );
    assert.ok(last !== undefined);
    await h.sql("INSERT INTO delivery.attempts (account_id, delivery_id, attempt, state, started_at, ended_at, outcome) VALUES ($1, $2, 2, 'failed', now(), now(), 'planted by the test')", [accountId, waiting]);
    jobs.kick();
    const ended = await until(waiting, "FAILED");
    assert.match(ended.delivery.detail ?? "", /^Not sent: the job that sends it stopped after its last try \(.+\)\. Send it again, or cancel it\.$/);
    assert.equal(ended.delivery.version, paused.delivery.version + 1, "ended from where its last try found it");
    assert.equal((await item(waiting))?.state, "open");
    assert.equal((await jobs.get(accountId, String(last.id)))?.state, "dead");
    assert.deepEqual(await settledAs(waiting), ["FAILED"]);
    assert.ok((await deadJobs()).includes(String(last.id)), "its death is on the account's chain");
    await jobs.drained();
    assert.equal(postsTo("busy.example.com").length, 1, "nothing is sent again by itself");
  });

  test("a person's change of a destination, of its secret or of a template holds the account's audit chain before the row it changes: whatever holds the chain and then shares that row -- a delivery being decided, a mission being made from the template -- takes it at once, so the two never wait for each other", async () => {
    const dest = (await webhook("Turns", "https://turns.example.com/in")).destination;
    const t = await template("Turns report", [dest.id]);
    const chainWaits = async (): Promise<number> =>
      Number((await h.sql("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%audit_chains%'"))[0]?.n ?? 0);
    // `change`, asked while a transaction of the test's own holds the account's chain -- as a delivery being decided or a
    // mission being made holds it; once `change` waits for the chain, that transaction shares the row of `table` under
    // `id`, as they would next: at once, or never (NOWAIT).
    const behindTheChain = async (change: () => Promise<Reply>, table: string, id: string): Promise<{ shared: boolean; answer: Reply }> => {
      const client = new pg.Client({ connectionString: h.database.url });
      await client.connect();
      try {
        await client.query("BEGIN");
        assert.equal((await client.query("SELECT head_seq FROM governance.audit_chains WHERE id = $1 FOR UPDATE", [chainOf(accountId)])).rowCount, 1);
        const before = await chainWaits();
        const answer = change();
        await eventually(chainWaits, (n) => n > before, 15_000);
        const shared = await client.query(`SELECT 1 FROM ${table} WHERE account_id = $1 AND id = $2 FOR SHARE NOWAIT`, [accountId, id]).then(
          () => true,
          (err: unknown) => {
            if ((err as { code?: string }).code !== "55P03") throw err;
            return false;
          },
        );
        await client.query("COMMIT");
        return { shared, answer: await answer };
      } finally {
        // Ended, the connection lets its transaction -- and the chain -- go, whatever happened above.
        await client.end();
      }
    };
    const renamed = await behindTheChain(() => b.send("PATCH", `/api/automation/destinations/${dest.id}`, { name: "Turns, renamed" }, ifMatch(dest.version)), "delivery.destinations", dest.id);
    const rotated = await behindTheChain(() => b.send("POST", `/api/automation/destinations/${dest.id}/secret`, {}), "delivery.destinations", dest.id);
    const changed = await behindTheChain(() => b.send("PATCH", `/api/automation/templates/${t.id}`, { name: "Turns report, renamed" }, ifMatch(t.version)), "workforce.mission_templates", t.id);
    assert.deepEqual([renamed.shared, rotated.shared, changed.shared], [true, true, true], "the chain's holder shares the row at once");
    assert.equal(ok<DestinationView>(renamed.answer).name, "Turns, renamed");
    assert.match(ok<DestinationWithSecret>(rotated.answer).secret ?? "", /^orbdl_/);
    assert.equal(ok<MissionTemplateView>(changed.answer).name, "Turns report, renamed");
  });
});
