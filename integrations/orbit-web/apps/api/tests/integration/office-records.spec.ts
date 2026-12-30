// THE COMPANY'S RECORDS (0.8.2 operational hardening, P10), end to end through HTTP on PostgreSQL with scripted employees.
// Accepted work becomes the company's, apart from any desk:
//
//   - the owner accepting a mission's final result makes a COMPANY record -- whatever gave the mission (a person, a
//     schedule, the CEO conversation, the Enterprise API, a trigger rule, an objective) and whoever it was given to -- and
//     a record of its producer's department when the producer belongs to one;
//   - a department's manager accepting a member's part makes a DEPARTMENT record, and so does the CEO accepting what a
//     manager integrated; a lead that manages nothing accepting its colleague's part makes none (intermediate work);
//   - an acceptance told again makes nothing new; acceptance and publication are two facts: a record is accepted when it
//     is made, published only once every file it names was read back and verified against its hash and size;
//   - a publication that cannot read its file is retried, said failed in Needs me once given up -- the record, the hand-in
//     and its bytes untouched -- and published again by a person once its file is back;
//   - replacing the CEO and releasing an assistant change no record; a record is never deleted or rewritten;
//   - records are read by a person of their account only, as its policy allows, and every read is audited with what was
//     read, never what it holds.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type AssignmentView, type Department, type EmployeeDetail, type Inbox, type MissionAccepted, type MissionDetail, type MissionTargetPreview, type ObjectiveDetail, type RecordDetail, type RecordList, type RecordSummary, type RevisionView, type RuntimeConnection, type ScheduleView } from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { RecordsService } from "../../src/contexts/records/application/records.service.js";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { ArtifactStore } from "../../src/contexts/execution/infrastructure/artifact-store.js";
import { deferredOwnerActor, systemActor } from "../../src/contexts/shared/application/commands.js";
import { eventOf } from "../../src/contexts/shared/infrastructure/outbox.js";
import { MissionsService } from "../../src/contexts/work/application/missions.service.js";
import { SchedulesService } from "../../src/contexts/work/application/schedules.service.js";
import type { MissionOrigin } from "../../src/contexts/work/domain/origin.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const key = () => ({ "idempotency-key": `records-key-${Date.now()}-${(n += 1)}` });
const codeOf = (r: Reply): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;
const unitLines = (p: string, keys: string[]): string[] => p.split("\n").filter((l) => new RegExp(`^- (${keys.join("|")}): `).test(l));
const digestOf = (line: string): string | undefined => /digest ([0-9a-f]{64})/.exec(line)?.[1];
const pending = (lines: string[]): boolean => lines.some((l) => !l.includes("awaiting acceptance") && !l.includes(", completed") && !l.includes(", cancelled"));
const hireOf = (name: string) => ({ name, title: "Assistant", duties: `${name} helps with this mission.`, skills: ["writing"], languages: ["en"] });
const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
// A word only one mission's files and summary hold: what a search finds it by, and what keeps its bytes its own.
const token = (): string => `tok${randomUUID().replace(/-/g, "").slice(0, 12)}`;

// A revision of the account's policy, drafted from the one in effect, edited, validated and published as its owner does.
async function publish(b: Browser, edit: (c: Constitution) => Constitution): Promise<void> {
  const draft = (await b.send("POST", "/api/governance/revisions", {})).body as RevisionView;
  assert.equal((await b.send("PUT", `/api/governance/revisions/${draft.id}`, { document: edit(draft.document as Constitution), expectedDigest: draft.digest })).status, 200);
  const read = (await b.send("POST", `/api/governance/revisions/${draft.id}/validate`)).body as RevisionView;
  const r = await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: read.base, acknowledgedRisk: read.impact?.risk ?? null });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
const recordsRead = (effect: "allow" | "deny") => (c: Constitution): Constitution => ({ ...c, rules: c.rules.map((r) => (r.id === "records-read" ? { ...r, effect } : r)) });

describe("the company's records: accepted work kept by the company, published once verified, read by its people", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  const sandbox = new FakeSandboxProvider();
  const ids: Record<string, string> = {};
  const dept: Record<string, string> = {};
  const said: Record<string, string[]> = {};
  const note = (k: string, v: string) => (said[k] ??= []).push(v);

  const hire = async (name: string, departmentId: string | null, o: { canDelegate?: boolean; maxAssistants?: number } = {}): Promise<void> => {
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const r = await b.send("POST", "/api/employees", {
      name,
      ...(departmentId !== null ? { departmentId } : {}),
      profile: { title: "Staff", duties: "Work for the company.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: o.canDelegate ?? false, maxAssistants: o.maxAssistants ?? 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[name] = (await eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY")).id;
  };
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  const byKey = (m: MissionDetail, k: string): AssignmentView => m.assignments.find((a) => a.unitKey === k) as AssignmentView;
  const give = async (goal: string, target: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<string> => {
    const r = await b.send("POST", "/api/missions", { title: goal.replace(/\[[^\]]*\]\s*/g, "").slice(0, 60), goal, target, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: false }], acceptanceCriteria: ["Done"], ...extra }, key());
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    return (r.body as MissionAccepted).missionId;
  };
  const handedIn = (id: string) => eventually(() => mission(id), (m) => root(m)?.state === "AWAITING_ACCEPTANCE", 90_000);
  const accept = async (id: string): Promise<MissionDetail> => {
    const m = await handedIn(id);
    const handed = m.handoffs.filter((x) => x.assignmentId === root(m).id && x.status === "submitted").at(-1);
    const r = await b.send("POST", `/api/assignments/${root(m).id}/accept`, { handoffDigest: handed?.digest }, ifMatch(root(m).version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return mission(id);
  };
  const recordsOf = async (missionId: string, extra = ""): Promise<RecordSummary[]> => {
    const r = await b.get(`/api/records?missionId=${missionId}${extra}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body as RecordList).records;
  };
  const published = (missionId: string, count: number) => eventually(() => recordsOf(missionId), (rs) => rs.length === count && rs.every((x) => x.publication.state === "published"), 30_000);
  const detail = async (id: string): Promise<RecordDetail> => {
    const r = await b.get(`/api/records/${id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as RecordDetail;
  };
  // A file's bytes as a browser downloads them (binary: read raw, never as text).
  const download = async (recordId: string, fileId: string, as: Browser = b): Promise<{ status: number; bytes: Buffer; headers: Headers }> => {
    const r = await fetch(`${h.url}/api/records/${recordId}/files/${fileId}/content`, { headers: { cookie: as.cookie } });
    return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), headers: r.headers };
  };
  const recordRows = (missionId: string) => h.sql("SELECT id, scope, department_id, publication, attempts, last_error, version FROM records.documents WHERE account_id = $1 AND mission_id = $2 ORDER BY scope, id", [accountId, missionId]);
  const reads = () => h.sql("SELECT data, principal_type FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.records.read' ORDER BY seq", [accountId]);

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Records Co" })).status, 200);
    for (const name of ["Research", "Sales"]) dept[name] = ((await b.send("POST", "/api/office/departments", { name })).body as Department).id;
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        const tok = /\b(tok[0-9a-f]{12})\b/.exec(p)?.[1] ?? "tokmissing";
        // A lead reviews what its team handed in (by its digest) and, once nothing is still being worked on, hands in.
        const reviewThenHandIn = async (keys: string[], file: string, what: string): Promise<void> => {
          const lines = unitLines(p, keys);
          for (const l of lines.filter((x) => x.includes("awaiting acceptance"))) note(`${what}:review`, (await t.call("review_unit", { part: (/^- ([a-z-]+):/.exec(l) as RegExpExecArray)[1], decision: "accept", digest: digestOf(l) })).text);
          if (pending(lines)) return;
          await t.call("write_file", { path: `/output/${file}`, content: `# ${what}\nIntegrated ${tok}${what}.\n` });
          note(`${what}:handin`, (await t.call("submit_handoff", { summary: `${what}: integrated ${tok}.` })).text);
        };
        // ---- An, the CEO: gives the research to Research, then reviews Minh's integrated result and hands in.
        if (p.includes("[ceo]")) {
          if (unitLines(p, ["research"]).length === 0) {
            note("ceo:plan", (await t.call("delegate", { parts: [{ key: "research", department: "Research", title: "Research", goal: `[part:research] ${tok} Size the market.`, deliverables: ["research.md"] }] })).text);
            return;
          }
          await reviewThenHandIn(["research"], "brief.md", "brief");
          return;
        }
        // ---- Minh, Research's manager: gives the scan to Lan, reviews it, integrates.
        if (p.includes("[part:research]")) {
          if (unitLines(p, ["scan"]).length === 0) {
            note("research:plan", (await t.call("delegate", { parts: [{ key: "scan", employee: "Lan", title: "Scan", goal: `[part:scan] ${tok} Scan the reports.`, deliverables: ["scan.md"] }] })).text);
            return;
          }
          await reviewThenHandIn(["scan"], "research.md", "research");
          return;
        }
        // ---- Minh on his own mission: engages an assistant for one part, reviews it, integrates.
        if (p.includes("[solo]")) {
          if (unitLines(p, ["notes"]).length === 0) {
            note("solo:plan", (await t.call("delegate", { parts: [{ key: "notes", hire: hireOf("Tam"), title: "Notes", goal: `[asst:notes] ${tok} Take the notes.`, deliverables: ["notes.md"] }] })).text);
            return;
          }
          await reviewThenHandIn(["notes"], "summary.md", "summary");
          return;
        }
        // ---- Cuong, a Sales lead who manages nothing: gives a draft to Dung, reviews it, integrates.
        if (p.includes("[lead]")) {
          if (unitLines(p, ["draft"]).length === 0) {
            note("lead:plan", (await t.call("delegate", { parts: [{ key: "draft", employee: "Dung", title: "Draft", goal: `[part:draft] ${tok} Draft the pitch.`, deliverables: ["draft.md"] }] })).text);
            return;
          }
          await reviewThenHandIn(["draft"], "pitch.md", "pitch");
          return;
        }
        // ---- A member's part, and everybody's own work: one file holding its mission's word, handed in.
        const part = /\[(?:part|asst):([a-z-]+)\]/.exec(p)?.[1];
        const file = part === undefined ? "report.md" : `${part}.md`;
        await t.call("write_file", { path: `/output/${file}`, content: `# ${part ?? "Report"}\nThe findings: ${tok}words and nothing else.\n` });
        note(`${part ?? "own"}:handin`, (await t.call("submit_handoff", { summary: `${part ?? "Report"}: done ${tok}.` })).text);
      }),
    });
    await hire("An", null);
    await hire("Bao", null);
    await hire("Minh", dept.Research as string, { maxAssistants: 1 });
    await hire("Lan", dept.Research as string);
    await hire("Ana", dept.Research as string);
    await hire("Cuong", dept.Sales as string, { canDelegate: true });
    await hire("Dung", dept.Sales as string);
    for (const body of [{ role: "ceo", employeeId: ids.An }, { role: "manager", departmentId: dept.Research, employeeId: ids.Minh }]) {
      const r = await b.send("POST", "/api/office/appointments", { ...body, reason: "the company's leadership" });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
    const grant = await b.send("POST", `/api/employees/${ids.Cuong}/delegation-grants`, { target: { kind: "employee", employeeId: ids.Dung } });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
  });

  after(async () => {
    await h?.close();
  });

  let direct: { missionId: string; tok: string; company: RecordSummary; research: RecordSummary };

  test("the owner accepting a person's mission makes a company record and its producer's department's: accepted first, published once every file was read back and verified", async () => {
    const tok = token();
    const id = await give(`Quarterly revenue ${tok}`, { kind: "employee", employeeId: ids.Ana });
    const open = await handedIn(id);
    assert.deepEqual(await recordsOf(id), [], "a hand-in is not a record: only its acceptance makes one");
    const handed = open.handoffs.filter((x) => x.assignmentId === root(open).id).at(-1);
    assert.ok(handed !== undefined);

    await accept(id);
    const rs = await published(id, 2);
    const company = rs.find((r) => r.scope === "company") as RecordSummary;
    const research = rs.find((r) => r.scope === "department") as RecordSummary;
    const art = (await h.sql("SELECT id, name, size, sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2", [accountId, handed.id]))[0];
    for (const r of [company, research]) {
      assert.equal(r.missionId, id);
      assert.equal(r.assignmentId, root(open).id);
      assert.deepEqual(r.handoff, { id: handed.id, revision: handed.revision, digest: handed.digest });
      assert.deepEqual([r.producedBy.employeeId, r.producedBy.name, r.producedBy.departmentId, r.producedBy.departmentName], [ids.Ana, "Ana", dept.Research, "Research"]);
      assert.deepEqual([r.acceptedBy.kind, r.acceptedBy.employeeId], ["owner", null]);
      assert.match(r.acceptedBy.label, /^owner:/);
      assert.deepEqual(r.origin, { kind: "person", templateId: null, scheduleId: null });
      assert.equal(r.seriesKey, `mission:${id}`);
      assert.deepEqual([r.classification, r.retention], ["internal", { kind: "permanent", until: null }]);
      assert.deepEqual([r.fileCount, r.size], [1, Number(art?.size)]);
      assert.ok(r.publication.publishedAt !== null && Date.parse(r.publication.publishedAt) >= Date.parse(r.acceptedAt), "accepted, then published: two facts");
    }
    assert.deepEqual([company.departmentId, research.departmentId, research.departmentName], [null, dept.Research, "Research"]);

    // One record, read whole: its file verified against the hash the hand-in gave, its text kept to be searched.
    const d = await detail(company.id);
    assert.deepEqual(d.files.map((f) => [f.name, f.artifactId, f.sha256, f.size, f.mediaType.startsWith("text/")]), [["report.md", String(art?.id), String(art?.sha256), Number(art?.size), true]]);
    assert.ok(d.files.every((f) => f.verifiedAt !== null));
    assert.match(d.summary, new RegExp(`Report: done ${tok}`));
    assert.match(d.excerpt ?? "", new RegExp(`# report\\.md\\nReport\\nThe findings: ${tok}words`));
    assert.deepEqual(d.versions, [], "its series has no other version yet");

    // Its bytes, as a browser downloads them: exactly what was handed in, served as a file, never as a page.
    const got = await download(company.id, d.files[0]?.id as string);
    assert.equal(got.status, 200);
    assert.equal(sha256(got.bytes), art?.sha256);
    assert.equal(got.headers.get("x-content-type-options"), "nosniff");
    assert.match(got.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.match(got.headers.get("content-disposition") ?? "", /report\.md/);

    // Found by the words it holds, by its department, and by its scope.
    assert.deepEqual((await recordsOf(id, `&q=${tok}words`)).map((r) => r.id).sort(), [company.id, research.id].sort());
    assert.deepEqual(((await b.get(`/api/records?q=${token()}`)).body as RecordList).records, []);
    assert.deepEqual((await recordsOf(id, `&scope=department&departmentId=${dept.Research}`)).map((r) => r.id), [research.id]);
    assert.deepEqual((await recordsOf(id, "&scope=company")).map((r) => r.id), [company.id]);
    const list = (await b.get("/api/records")).body as RecordList;
    assert.ok(list.counts.company >= 1 && list.counts.department >= 1);
    assert.equal(list.counts.byDepartment.find((x) => x.departmentId === dept.Research)?.count, 1);
    assert.equal(codeOf(await b.get("/api/records?scope=planet")), "invalid_request");

    // Every read was audited -- what was read, by a person -- and nothing of what the record holds.
    const audited = await reads();
    assert.ok(audited.length >= 8, JSON.stringify(audited));
    assert.ok(audited.every((r) => r.principal_type === "human"));
    assert.ok(audited.some((r) => (r.data as { what?: string; recordId?: string }).what === "file" && (r.data as { recordId?: string }).recordId === company.id));
    assert.ok(!JSON.stringify(audited).includes(`${tok}words`), "an audit says what was read, never what it holds");
    direct = { missionId: id, tok, company, research };
  });

  let ceoMission: string;

  test("down the tree and back: the manager accepting a member's part makes a Research record, the CEO accepting the manager's makes another, the owner's acceptance the company's -- and replacing the CEO changes none", async () => {
    const tok = token();
    const preview = (await b.get("/api/missions/target?kind=ceo")).body as MissionTargetPreview;
    assert.equal(preview.responsible?.employeeId, ids.An);
    const expectedAssignee = { employeeId: ids.An, appointmentId: preview.responsible?.appointmentId, appointmentRevision: preview.responsible?.appointmentRevision };
    const id = await give(`[ceo] ${tok} Size the market and brief me.`, { kind: "ceo" }, { expectedAssignee, whenBusy: "reject" });
    ceoMission = id;
    const open = await handedIn(id);
    // Before the owner's acceptance: what the leads accepted is already the department's.
    const early = await eventually(() => recordsOf(id), (rs) => rs.length === 2, 30_000);
    assert.ok(early.every((r) => r.scope === "department" && r.departmentId === dept.Research));
    await accept(id);
    const rs = await published(id, 3);
    const of = (k: string) => rs.find((r) => r.unitKey === k) as RecordSummary;
    const scan = of("scan");
    const research = of("research");
    const brief = of("root");
    assert.deepEqual([scan.scope, scan.departmentName, scan.acceptedBy.kind, scan.acceptedBy.employeeId, scan.acceptedBy.name, scan.producedBy.name], ["department", "Research", "manager", ids.Minh, "Minh", "Lan"]);
    assert.match(scan.acceptedBy.label, new RegExp(ids.Minh as string), "accepted as its manager, by name");
    assert.deepEqual([research.scope, research.departmentName, research.acceptedBy.kind, research.acceptedBy.employeeId, research.producedBy.name], ["department", "Research", "ceo", ids.An, "Minh"]);
    assert.deepEqual([brief.scope, brief.departmentId, brief.acceptedBy.kind, brief.producedBy.name, brief.producedBy.departmentId], ["company", null, "owner", "An", null], "the CEO belongs to no department: the company's alone");
    assert.equal(scan.title, `${open.title} — scan`);
    assert.equal(scan.seriesKey, `mission:${id}:unit:scan`);
    assert.equal(scan.handoff.id, open.handoffs.find((x) => x.assignmentId === byKey(open, "scan").id && x.status === "accepted")?.id);

    // The CEO is replaced: the records keep who accepted them then.
    const appointments = ((await b.get("/api/office/appointments")).body as { ceo?: { id: string; version: number } | null }).ceo;
    assert.ok(appointments, "a CEO is in office");
    const replaced = await b.send("POST", `/api/office/appointments/${appointments.id}/replace`, { employeeId: ids.Bao, reason: "a new chief executive" }, ifMatch(appointments.version));
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
    const after = await recordsOf(id);
    assert.deepEqual(after.map((r) => [r.id, r.acceptedBy.kind, r.acceptedBy.employeeId, r.version]).sort(), rs.map((r) => [r.id, r.acceptedBy.kind, r.acceptedBy.employeeId, r.version]).sort());

    // What a record says of where it came from is never rewritten, and a record is never deleted.
    await assert.rejects(h.sql("UPDATE records.documents SET accepted_by_employee_id = $3 WHERE account_id = $1 AND id = $2", [accountId, research.id, ids.Bao]), /keeps what it was accepted as/);
    await assert.rejects(h.sql("DELETE FROM records.documents WHERE account_id = $1 AND id = $2", [accountId, brief.id]), /never deleted/);
    await assert.rejects(h.sql("DELETE FROM records.files WHERE account_id = $1 AND document_id = $2", [accountId, brief.id]), /never deleted/);
    await assert.rejects(h.sql("DELETE FROM workforce.blobs WHERE account_id = $1 AND sha256 = (SELECT sha256 FROM records.files WHERE account_id = $1 AND document_id = $2 LIMIT 1)", [accountId, brief.id]), /record_file_blob|violates foreign key/);
  });

  test("a lead that manages no department accepts its colleague's part: no record; the owner's acceptance of the whole makes the company's and Sales's", async () => {
    const tok = token();
    const id = await give(`[lead] ${tok} A pitch for the new client.`, { kind: "employee", employeeId: ids.Cuong });
    const open = await handedIn(id);
    assert.equal(byKey(open, "draft").state, "COMPLETED", "Cuong accepted Dung's draft");
    await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual(await recordRows(id), [], "intermediate work, kept by whoever accepted it");
    await accept(id);
    const rs = await published(id, 2);
    assert.deepEqual(rs.map((r) => [r.scope, r.departmentName, r.unitKey, r.producedBy.name]).sort(), [["company", null, "root", "Cuong"], ["department", "Sales", "root", "Cuong"]].sort());
  });

  test("an acceptance told again makes nothing new", async () => {
    const svc = h.app.get(RecordsService) as unknown as { onCompleted(e: unknown): Promise<void>; onAccepted(e: unknown): Promise<void> };
    const before = await h.sql("SELECT count(*)::int AS n FROM records.documents WHERE account_id = $1", [accountId]);
    const beforeFiles = await h.sql("SELECT count(*)::int AS n FROM records.files WHERE account_id = $1", [accountId]);
    const events = await h.sql("SELECT * FROM workforce.events WHERE account_id = $1 AND mission_id = ANY($2) AND type IN ('MissionCompleted', 'AssignmentAccepted') ORDER BY seq", [accountId, [direct.missionId, ceoMission]]);
    assert.ok(events.length >= 5, JSON.stringify(events.map((e) => e.type)));
    for (const row of events) {
      const e = eventOf(row);
      await (e.type === "MissionCompleted" ? svc.onCompleted(e) : svc.onAccepted(e));
    }
    assert.deepEqual(await h.sql("SELECT count(*)::int AS n FROM records.documents WHERE account_id = $1", [accountId]), before);
    assert.deepEqual(await h.sql("SELECT count(*)::int AS n FROM records.files WHERE account_id = $1", [accountId]), beforeFiles);
    // The database holds it too: one record of a hand-in per scope and department.
    await assert.rejects(
      h.sql(
        `INSERT INTO records.documents (id, account_id, scope, department_id, mission_id, assignment_id, handoff_id, handoff_revision, handoff_digest, title, summary, producer_employee_id, accepted_by, accepted_by_kind, accepted_at, origin_kind, series_key, created_at, updated_at)
         SELECT $3, account_id, scope, department_id, mission_id, assignment_id, handoff_id, handoff_revision, handoff_digest, title, summary, producer_employee_id, accepted_by, accepted_by_kind, accepted_at, origin_kind, series_key, now(), now()
           FROM records.documents WHERE account_id = $1 AND id = $2`,
        [accountId, direct.company.id, randomUUID()],
      ),
      /one_record_per_handoff/,
    );
  });

  test("a publication that cannot read its file is retried, said failed in Needs me once given up -- nothing deleted -- and published again by a person once the file is back", async () => {
    const tok = token();
    const id = await give(`Market notes ${tok}`, { kind: "employee", employeeId: ids.Ana });
    const open = await handedIn(id);
    const handed = open.handoffs.filter((x) => x.assignmentId === root(open).id).at(-1);
    assert.ok(handed !== undefined);
    const art = (await h.sql("SELECT sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2", [accountId, handed.id]))[0];
    const sha = String(art?.sha256);
    const blob = join(h.app.get(ArtifactStore).root, accountId, "objects", sha.slice(0, 2), sha);
    renameSync(blob, `${blob}.away`);
    try {
      await accept(id);
      // Accepted at once; its publication tried and counted, with why.
      const tried = await eventually(() => recordRows(id), (rs) => rs.length === 2 && rs.every((r) => Number(r.attempts) >= 1), 30_000);
      assert.ok(tried.every((r) => r.publication === "pending" && /missing from the artifact store/.test(String(r.last_error))), JSON.stringify(tried));
      // Its last attempt, now: given up on. A record says why its try failed a moment before its job waits for the next one.
      const last = new Set<string>();
      const lastTries = async (): Promise<number> => {
        const rows = await h.sql("UPDATE workforce.jobs SET attempts = max_attempts - 1, run_at = now() WHERE account_id = $1 AND kind = 'records.publish' AND payload->>'recordId' = ANY($2) AND state = 'retry_wait' AND id <> ALL($3) RETURNING id", [accountId, tried.map((r) => String(r.id)), [...last]]);
        for (const r of rows) last.add(String(r.id));
        return last.size;
      };
      await eventually(lastTries, (n) => n === 2, 30_000);
      const failed = await eventually(() => recordRows(id), (rs) => rs.every((r) => r.publication === "failed"), 30_000);
      const inbox = await eventually(async () => ((await b.get("/api/inbox?state=open")).body as Inbox).items.filter((i) => i.missionId === id && i.kind === "record_publication"), (items) => items.length === 2, 30_000);
      assert.match(inbox[0]?.reason ?? "", /could not be published to the company's records/);
      assert.match(inbox[0]?.reason ?? "", /stays accepted and its files are kept/);
      // Nothing was deleted: the record, the hand-in, the artifact row.
      assert.equal((await h.sql("SELECT count(*)::int AS n FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2", [accountId, handed.id]))[0]?.n, 1);
      assert.equal((await h.sql("SELECT status FROM workforce.handoffs WHERE account_id = $1 AND id = $2", [accountId, handed.id]))[0]?.status, "accepted");
      // Its file cannot be served while its bytes are away -- said, never a broken download.
      const company = (await recordsOf(id, "&scope=company"))[0] as RecordSummary;
      assert.equal(company.publication.state, "failed");
      const d = await detail(company.id);
      const away = await download(company.id, d.files[0]?.id as string);
      assert.equal(away.status, 409);
      // Published again before its file is back: tried again, and failed again in time; a stale version is refused.
      assert.equal(codeOf(await b.send("POST", `/api/records/${company.id}/publish`, {}, ifMatch(d.version + 7))), "stale_version");
      assert.ok(failed.length === 2);
    } finally {
      renameSync(`${blob}.away`, blob);
    }
    // The file is back: a person publishes each again.
    for (const r of await recordsOf(id)) {
      const again = await b.send("POST", `/api/records/${r.id}/publish`, {}, ifMatch(r.version));
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal((again.body as RecordDetail).publication.state, "pending");
    }
    const rs = await published(id, 2);
    assert.ok(rs.every((r) => r.publication.lastError === null));
    const closed = await eventually(async () => ((await b.get("/api/inbox?state=open")).body as Inbox).items.filter((i) => i.missionId === id && i.kind === "record_publication"), (items) => items.length === 0, 30_000);
    assert.deepEqual(closed, []);
    const history = ((await b.get("/api/inbox?state=history")).body as Inbox).items.filter((i) => i.missionId === id && i.kind === "record_publication");
    assert.deepEqual(history.map((i) => [i.state, i.resolution]), [["resolved", "published"], ["resolved", "published"]]);
    // A published record is not published again.
    const done = rs[0] as RecordSummary;
    assert.equal(codeOf(await b.send("POST", `/api/records/${done.id}/publish`, {}, ifMatch(done.version))), "not_failed");
    // Both moves were a person's commands, recorded.
    const commands = await h.sql("SELECT data->>'command' AS command, principal_type FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.command' AND data->>'command' = 'record.publish' AND outcome = 'done'", [accountId]);
    assert.equal(commands.length, 2, JSON.stringify(commands));
  });

  test("a manager's assistant's part becomes a Research record that outlives the assistant: released, its desk deleted, the record and its bytes kept", async () => {
    const tok = token();
    const id = await give(`[solo] ${tok} Take the meeting notes.`, { kind: "department", departmentId: dept.Research });
    await handedIn(id);
    const notes = await eventually(() => recordsOf(id), (rs) => rs.length === 1, 30_000);
    assert.deepEqual([notes[0]?.scope, notes[0]?.departmentName, notes[0]?.unitKey, notes[0]?.producedBy.name, notes[0]?.acceptedBy.kind], ["department", "Research", "notes", "Tam", "manager"]);
    await accept(id);
    await published(id, 3);
    const tam = await eventually(async () => (await h.sql("SELECT e.id, e.employment, s.state AS sandbox FROM workforce.employees e LEFT JOIN workforce.sandboxes s ON s.account_id = e.account_id AND s.employee_id = e.id WHERE e.account_id = $1 AND e.mission_scope = $2", [accountId, id]))[0], (r) => r?.employment === "deleted" && r?.sandbox === "DELETED", 30_000);
    assert.ok(sandbox.deleted.some((x) => x.employeeId === tam?.id), "its desk was deleted");
    const kept = (await recordsOf(id)).find((r) => r.unitKey === "notes") as RecordSummary;
    assert.equal(kept.producedBy.name, "Tam");
    const d = await detail(kept.id);
    const got = await download(kept.id, d.files[0]?.id as string);
    assert.equal(got.status, 200);
    assert.equal(sha256(got.bytes), d.files[0]?.sha256, "the company's copy is not the desk's");
  });

  test("every origin's accepted mission becomes a company record: a schedule, an objective, the CEO conversation, the Enterprise API, a trigger rule", async () => {
    const made: Record<string, string> = {};
    // A schedule's occurrence.
    const s = await b.send("POST", "/api/schedules", {
      name: `Weekly ${token()}`,
      rule: { kind: "monthly", timezone: "UTC", localTime: "08:00", dayOfMonth: 1, period: "previous" },
      employeeId: ids.Ana,
      mission: { goal: `Total the invoices ${token()}.`, deliverables: [{ name: "report.md", required: false }], acceptanceCriteria: ["The total is right"] },
      recipients: [],
    });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const schedule = s.body as ScheduleView;
    assert.equal(await h.app.get(SchedulesService).tick(Date.parse(schedule.next[0]?.dueAt ?? "") + 60_000), 1);
    made.schedule = ((await b.get(`/api/schedules/${schedule.id}/occurrences`)).body as { missionId: string }[])[0]?.missionId as string;
    // An objective's accepted work proposal.
    const objMade = await b.send("POST", "/api/objectives", { title: `Grow ${token()}`, scope: "company", cadence: "manual" });
    assert.ok(objMade.status === 200 || objMade.status === 201, JSON.stringify(objMade.body));
    const obj = objMade.body as ObjectiveDetail;
    const proposal = await b.send("POST", `/api/objectives/${obj.objective.id}/proposals`, { title: "Grow the pipeline", goal: `Find ten leads ${token()}.`, rationale: "The objective needs them.", target: { kind: "employee", employeeId: ids.Ana } });
    assert.ok(proposal.status === 200 || proposal.status === 201, JSON.stringify(proposal.body));
    const proposed = proposal.body as ObjectiveDetail;
    const decided = await b.send("POST", `/api/objectives/${obj.objective.id}/proposals/${proposed.proposals[0]?.id}/decide`, { decision: "accept", reason: "Go" }, ifMatch(proposed.proposals[0]?.version as number));
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    made.objective = (decided.body as ObjectiveDetail).proposals[0]?.missionId as string;
    // The CEO conversation's, an external system's and a trigger rule's -- through the one command each of them gives work by.
    const owner = deferredOwnerActor({ kind: "owner", accountId, userId: "u", sessionId: "s", username: "octo", fullName: "Octo", email: "o@x", csrfToken: "c", expiresAt: new Date(Date.now() + 60_000).toISOString() }, `records:${Date.now()}`);
    const system = systemActor(accountId, "records:test", `records:${Date.now()}`);
    const origins: [string, ReturnType<typeof systemActor>, MissionOrigin][] = [
      ["ceo_chat", owner, { kind: "ceo_chat", conversationId: randomUUID() }],
      ["enterprise", system, { kind: "enterprise", serviceAccountId: randomUUID(), requestId: randomUUID(), externalRef: `ext-${token()}` }],
      ["trigger", system, { kind: "trigger", ruleId: randomUUID(), executionId: randomUUID(), eventId: randomUUID(), grantId: randomUUID(), causalDepth: 1 }],
    ];
    for (const [kind, actor, origin] of origins) {
      const answer = await h.app.get(MissionsService).create(actor, { title: `From ${kind}`, goal: `Work from ${kind} ${token()}.`, targetEmployeeId: ids.Ana, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: false }], acceptanceCriteria: ["Done"] }, `records-origin-${kind}-${Date.now()}`, origin);
      assert.ok(answer.status === 201 || answer.status === 202, JSON.stringify(answer.body));
      made[kind] = (answer.body as MissionAccepted).missionId;
    }
    for (const [kind, id] of Object.entries(made)) {
      await accept(id);
      const rs = await published(id, 2);
      const company = rs.find((r) => r.scope === "company") as RecordSummary;
      assert.equal(company.origin.kind, kind, `${kind}: ${JSON.stringify(company.origin)}`);
      if (kind === "schedule") {
        assert.equal(company.origin.scheduleId, schedule.id);
        assert.equal(company.seriesKey, `schedule:${schedule.id}`, "a schedule's results are versions of one series");
      }
      assert.ok((await recordsOf(id, `&origin=${kind}`)).some((r) => r.id === company.id));
    }
  });

  test("how the company keeps a record is a person's to change, against the version read; what it was accepted as is not", async () => {
    const r = direct.company;
    const now = await detail(r.id);
    const until = new Date(Date.now() + 365 * 86_400_000).toISOString();
    const changed = await b.send("PATCH", `/api/records/${r.id}`, { classification: "restricted", retention: { kind: "until", until } }, ifMatch(now.version));
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const d = changed.body as RecordDetail;
    assert.deepEqual([d.classification, d.retention.kind, d.retention.until === null ? null : Date.parse(d.retention.until), d.version], ["restricted", "until", Date.parse(until), now.version + 1]);
    assert.equal((await b.send("PATCH", `/api/records/${r.id}`, { classification: "internal" }, ifMatch(now.version))).status, 409, "a stale version is refused");
    assert.equal(codeOf(await b.send("PATCH", `/api/records/${r.id}`, { title: "Renamed" }, ifMatch(d.version))), "invalid_request");
    assert.equal(codeOf(await b.send("PATCH", `/api/records/${r.id}`, { retention: { kind: "until", until: "2001-01-01T00:00:00.000Z" } }, ifMatch(d.version))), "invalid_request");
    const back = await b.send("PATCH", `/api/records/${r.id}`, { classification: "internal", retention: { kind: "permanent" } }, ifMatch(d.version));
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual([(back.body as RecordDetail).classification, (back.body as RecordDetail).retention], ["internal", { kind: "permanent", until: null }]);
    const recorded = await h.sql("SELECT data->>'command' AS command FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.command' AND data->>'command' = 'record.update' AND outcome = 'done'", [accountId]);
    assert.equal(recorded.length, 2);
  });

  test("records are their account's: another account reads none of them, nobody signed out reads any, and the account's policy decides who reads", async () => {
    const other = await h.as("mallory", { connect: false });
    const theirs = await other.get("/api/records");
    assert.equal(theirs.status, 200);
    assert.deepEqual((theirs.body as RecordList).records, []);
    assert.equal((await other.get(`/api/records/${direct.company.id}`)).status, 404);
    const d = await detail(direct.company.id);
    assert.equal((await download(direct.company.id, d.files[0]?.id as string, other)).status, 404);
    assert.equal((await other.send("POST", `/api/records/${direct.company.id}/publish`, {}, ifMatch(d.version))).status, 404);
    assert.equal((await h.anonymous.get("/api/records")).status, 401);
    assert.equal((await b.get("/api/records/not-an-id")).status, 404);

    // The account's policy denies reading records: refused, and the refusal recorded.
    await publish(b, recordsRead("deny"));
    try {
      const refused = await b.get("/api/records");
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(codeOf(refused), "policy_denied");
      assert.equal((await b.get(`/api/records/${direct.company.id}`)).status, 403);
    } finally {
      await publish(b, recordsRead("allow"));
    }
    assert.equal((await b.get("/api/records")).status, 200);
  });
});
