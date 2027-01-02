// ONE RESULT AS IT WAS HANDED IN, AND HOW ITS WORK STANDS (0.9.1, ADR 0069), read only: everything a look at it goes by but what
// the attempt left behind (execution/infrastructure/attempt-seen.reader.ts) and what others know of it. And how a colleague's check
// of one stands.
import { Inject, Injectable } from "@nestjs/common";
import { VERDICT_FILE, type EvidenceKind, type HandoffAnswers } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { saysNothing } from "../../execution/domain/file-says.js";
import type { SeenFile } from "../../execution/domain/shown.js";
import { ArtifactStore } from "../../execution/infrastructure/artifact-store.js";

const s = (v: unknown): string => String(v);
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.map(s) : []);
const claimsOf = (v: unknown): { text: string; from: string[] }[] => (v as { text?: unknown; from?: unknown }[]).map((c) => ({ text: s(c.text ?? ""), from: lines(c.from) }));

export interface HandedInWork {
  // `waits`: for what its owner says of it; `paused`: nobody decides about it before somebody resumes it; `over`: neither any more.
  stands: "waits" | "paused" | "over";
  title: string;
  goal: string;
  shows: EvidenceKind[];
  criteria: string[];
  deliverables: { name: string; required: boolean }[];
  // How often it was redone already, whoever asked for that.
  redone: number;
  // The attempt that handed it in.
  runId: string | null;
  attempt: number;
  summary: string;
  answers: HandoffAnswers | null;
  claims: { text: string; from: string[] }[];
  files: { name: string; sha256: string; size: number }[];
  // Everybody who had a part in it.
  workers: string[];
}

// goes_on: somebody is at it, or will be (one that a person paused, too)   done: it is handed in
// stuck: it does not go on by itself                                      called_off: a person ended it
export interface CheckWork {
  stands: "goes_on" | "done" | "stuck" | "called_off";
  // Why it does not go on, as the office says it.
  why: string;
  // What was found (null: there is none).
  verdict: string | null;
}

// What a mission of own work has to show (null: nothing), what was asked for, and what was said of that in each of its hand-ins.
export interface SaidOfThem {
  // (Its own work, and no part of it that somebody else had.)
  assignmentId: string;
  shows: EvidenceKind[] | null;
  criteria: string[];
  said: ReadonlyMap<string, { answers: HandoffAnswers | null; claims: HandedInWork["claims"] }>;
}

@Injectable()
export class HandedInReader {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ArtifactStore) private readonly artifacts: ArtifactStore,
  ) {}

  async of(orbitId: string, handoffId: string): Promise<HandedInWork | null> {
    const r = await this.db.one(
      `SELECT a.state, a.apart, a.handoff_revision, a.rework_count, a.brief, m.state AS mission_state, m.title, m.goal, m.shows, h.status, h.revision, h.summary, h.answers, h.claims, h.run_id, r.attempt_no,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('name', f.name, 'sha256', f.sha256, 'size', f.size) ORDER BY f.name) FROM workforce.artifacts f WHERE f.account_id = h.account_id AND f.handoff_id = h.id), '[]'::jsonb) AS files,
              ARRAY(SELECT DISTINCT w.employee_id FROM workforce.assignments w WHERE w.account_id = a.account_id AND w.mission_id = a.mission_id) AS workers
         FROM workforce.handoffs h
         JOIN workforce.assignments a ON a.account_id = h.account_id AND a.id = h.assignment_id
         JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
         LEFT JOIN workforce.runs r ON r.account_id = h.account_id AND r.id = h.run_id
        WHERE h.account_id = $1 AND h.id = $2`,
      [orbitId, handoffId],
    );
    if (r === null) return null;
    const its = r.mission_state === "open" && r.apart === true && r.status === "submitted" && Number(r.handoff_revision) === Number(r.revision);
    const brief = r.brief as { acceptanceCriteria?: unknown; deliverables?: { name: unknown; required?: unknown }[] };
    return {
      stands: !its ? "over" : r.state === "AWAITING_ACCEPTANCE" ? "waits" : r.state === "PAUSED" ? "paused" : "over",
      title: s(r.title), goal: s(r.goal), shows: lines(r.shows) as EvidenceKind[], criteria: lines(brief.acceptanceCriteria),
      deliverables: (brief.deliverables ?? []).map((d) => ({ name: s(d.name), required: d.required === true })),
      redone: Number(r.rework_count), runId: text(r.run_id), attempt: Number(r.attempt_no ?? 1), summary: s(r.summary), answers: (r.answers ?? null) as HandoffAnswers | null,
      claims: claimsOf(r.claims),
      files: (r.files as { name: unknown; sha256: unknown; size: unknown }[]).map((f) => ({ name: s(f.name), sha256: s(f.sha256), size: Number(f.size) })),
      workers: lines(r.workers),
    };
  }

  async saidOf(orbitId: string, missionId: string): Promise<SaidOfThem | null> {
    const r = await this.db.one(
      `SELECT a.id, m.shows, a.brief->'acceptanceCriteria' AS criteria,
              COALESCE((SELECT jsonb_object_agg(h.id, jsonb_build_object('answers', h.answers, 'claims', h.claims)) FROM workforce.handoffs h WHERE h.account_id = a.account_id AND h.assignment_id = a.id), '{}'::jsonb) AS said
         FROM workforce.missions m JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
        WHERE m.account_id = $1 AND m.id = $2`,
      [orbitId, missionId],
    );
    if (r === null) return null;
    return { assignmentId: s(r.id), shows: r.shows === null ? null : (lines(r.shows) as EvidenceKind[]), criteria: lines(r.criteria), said: new Map(Object.entries(r.said as Record<string, { answers: HandoffAnswers | null; claims: unknown }>).map(([id, h]) => [id, { answers: h.answers, claims: claimsOf(h.claims) }])) };
  }

  // Its files, as far as each says anything. (One is read after the other: together they may be as large as what an attempt may
  // hand in.)
  filesOf(orbitId: string, of: HandedInWork["files"]): SeenFile[] {
    return of.map(({ name, sha256, size }) => {
      const bytes = this.artifacts.read(orbitId, sha256);
      return { name, size, wrong: bytes === null ? "it is not kept any more, or is not what was handed in" : saysNothing(name, bytes) };
    });
  }

  async check(orbitId: string, missionId: string): Promise<CheckWork | null> {
    const r = await this.db.one(
      `SELECT m.state, a.state AS root, a.reason, y.waiting_reason, f.sha256
         FROM workforce.missions m
         JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
         LEFT JOIN LATERAL (SELECT x.waiting_reason FROM workforce.runs x WHERE x.account_id = a.account_id AND x.assignment_id = a.id AND x.state = 'unschedulable' LIMIT 1) y ON true
         LEFT JOIN LATERAL (SELECT x.id FROM workforce.handoffs x WHERE x.account_id = a.account_id AND x.assignment_id = a.id ORDER BY x.revision DESC LIMIT 1) h ON true
         LEFT JOIN workforce.artifacts f ON f.account_id = a.account_id AND f.handoff_id = h.id AND f.name = $3
        WHERE m.account_id = $1 AND m.id = $2`,
      [orbitId, missionId, VERDICT_FILE],
    );
    if (r === null) return null;
    const verdict = r.sha256 === null ? null : (this.artifacts.read(orbitId, s(r.sha256))?.toString("utf8") ?? null);
    const stuck = text(r.waiting_reason) ?? (r.root === "BLOCKED" || r.root === "FAILED_FINAL" ? (text(r.reason) ?? "its attempt ended without a result") : null);
    const stands = r.state === "completed" ? "done" : r.state === "cancelled" || r.root === "CANCELLING" || r.root === "CANCELLED" ? "called_off" : stuck !== null || r.state === "failed" ? "stuck" : "goes_on";
    return { stands, why: stuck ?? "", verdict };
  }

  // Where its copies of the company's repositories stood when its work began: what it was told it works on.
  async pinned(orbitId: string, assignmentId: string): Promise<{ repository: string; branch: string; revision: string | null }[]> {
    const rows = await this.db.query(
      `SELECT c.full_name, x.branch, x.upstream_revision FROM workforce.assignment_repositories x
         JOIN workforce.employee_repositories l ON l.account_id = x.account_id AND l.id = x.managed_id
         JOIN workforce.repository_catalog c ON c.account_id = l.account_id AND c.id = l.repository_id
        WHERE x.account_id = $1 AND x.assignment_id = $2 ORDER BY c.full_name`,
      [orbitId, assignmentId],
    );
    return rows.map((r) => ({ repository: s(r.full_name), branch: s(r.branch), revision: text(r.upstream_revision) }));
  }

  // What a mission was given beside its words (null: nothing).
  async request(orbitId: string, missionId: string): Promise<Readonly<Record<string, unknown>> | null> {
    const r = await this.db.one("SELECT input FROM workforce.mission_inputs WHERE account_id = $1 AND mission_id = $2", [orbitId, missionId]);
    return r === null ? null : (r.input as Record<string, unknown>);
  }

  // How many checks of a result were begun already.
  async checksBegun(orbitId: string, missionId: string, verificationId: string): Promise<number> {
    const r = await this.db.one("SELECT count(*) AS n FROM workforce.missions WHERE account_id = $1 AND origin_kind = 'check' AND origin_ref = $2 AND external_ref LIKE $3", [orbitId, missionId, `${verificationId}:%`]);
    return Number(r?.n ?? 0);
  }
}
