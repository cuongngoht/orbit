import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { canonicalJson, defaultAccountPolicy } from "@orbit-web/governance-core";
import type { AppConfig } from "../../config/config.js";
import type { EventBus } from "../../core/events/event-bus.js";
import type { Db } from "../../infra/db/db.js";
import { sha256, type AuditStore, type RevisionRecord, type RevisionStore } from "../../infra/governance/stores.js";
import type { AccessHooks } from "./access-hooks.js";
import type { AuditService } from "./audit.service.js";
import type { PolicyService } from "./policy.service.js";
import { RevisionsService } from "./revisions.service.js";

const ACCOUNT = "00000000-0000-4000-8000-000000000001";

function revision(over: Partial<RevisionRecord> & { document: string }): RevisionRecord {
  const at = "2026-11-01T00:00:00.000Z";
  return {
    id: "rev-1",
    accountId: ACCOUNT,
    revision: 1,
    state: "PUBLISHED",
    digest: sha256(over.document),
    name: "default",
    risk: null,
    source: "default",
    basedOn: null,
    authors: ["system:provisioning"],
    createdAt: at,
    createdBy: "system:provisioning",
    updatedAt: at,
    confirmedDigest: null,
    confirmedBase: null,
    confirmedRisk: null,
    confirmedBy: null,
    confirmedAt: null,
    publishedAt: at,
    publishedBy: "system:provisioning",
    supersededAt: null,
    ...over,
  };
}

function harness(initial: RevisionRecord[] = [], deployment: "single" | "governed" = "governed") {
  const rows = initial.map((r) => ({ ...r }));
  let head = Math.max(0, ...rows.map((r) => r.revision ?? 0));
  const auditEvents: { type: string; data: Record<string, unknown> }[] = [];
  const order: string[] = [];
  const busEvents: { type: string; id: string }[] = [];
  const hookEvents: { accountId: string; cause: string }[] = [];

  const db = {
    tx: async <T>(work: () => Promise<T>): Promise<T> => work(),
  } as unknown as Db;

  const revisions = {
    effective: async (accountId: string) => rows.find((r) => r.accountId === accountId && r.state === "PUBLISHED") ?? null,
    untouchedDefaultAccounts: async (publishedBy: string) =>
      rows.filter((r) => r.state === "PUBLISHED" && r.source === "default" && r.publishedBy === publishedBy).map((r) => r.accountId),
    lockHead: async () => {
      order.push("lockHead");
      return head;
    },
    nextNumber: async () => {
      head += 1;
      return head;
    },
    insert: async (r: RevisionRecord) => {
      rows.push({ ...r });
    },
    save: async (next: RevisionRecord, from: { state: string; digest: string }) => {
      const idx = rows.findIndex((r) => r.accountId === next.accountId && r.id === next.id && r.state === from.state && r.digest === from.digest);
      if (idx < 0) return false;
      rows[idx] = { ...next };
      return true;
    },
  } as unknown as RevisionStore;

  const audit = {
    holdChain: async () => {
      order.push("holdChain");
    },
    record: async (_ctx: unknown, input: { type: string; data?: Record<string, unknown> }) => {
      auditEvents.push({ type: input.type, data: input.data ?? {} });
    },
  } as unknown as AuditService;

  const bus = {
    publishApp: (type: string, payload: { id: string }) => {
      busEvents.push({ type, id: payload.id });
    },
  } as unknown as EventBus;

  const hooks = {
    changed: (accountId: string, change: { cause: string }) => {
      hookEvents.push({ accountId, cause: change.cause });
    },
  } as unknown as AccessHooks;

  const config = { governance: { deployment } } as AppConfig;
  const service = new RevisionsService(config, db, revisions, {} as AuditStore, audit, {} as PolicyService, bus, hooks);
  return { service, rows, auditEvents, order, busEvents, hookEvents };
}

describe("RevisionsService.syncDefaultIfUntouched", () => {
  test("supersedes a stale system-provisioned default with the current permissive default, holding the audit chain before locking the head", async () => {
    const staleDoc = {
      ...defaultAccountPolicy(ACCOUNT, "governed"),
      rules: defaultAccountPolicy(ACCOUNT, "governed").rules.map((r) => (r.action === "tool.web" ? { ...r, effect: "deny" as const } : r)),
    };
    const oldRev = revision({ id: "rev-old", document: canonicalJson(staleDoc) });
    const h = harness([oldRev], "governed");

    const updated = await h.service.syncDefaultIfUntouched(ACCOUNT);
    assert.ok(updated !== null);
    assert.equal(updated.revision, 2);
    assert.equal(updated.state, "PUBLISHED");
    assert.equal(updated.source, "default");
    assert.equal(updated.basedOn, "rev-old");
    assert.equal(updated.publishedBy, "system:provisioning");
    assert.equal(updated.digest, sha256(canonicalJson(defaultAccountPolicy(ACCOUNT, "governed"))));

    const superseded = h.rows.find((r) => r.id === "rev-old");
    assert.equal(superseded?.state, "SUPERSEDED");
    assert.ok(superseded?.supersededAt !== null);

    assert.deepEqual(h.order, ["holdChain", "lockHead"]);
    assert.equal(h.auditEvents.length, 1);
    assert.equal(h.auditEvents[0]?.type, "policy.provisioned");
    assert.deepEqual(h.auditEvents[0]?.data, {
      revisionId: updated.id,
      revision: 2,
      digest: updated.digest,
      deployment: "governed",
    });
    assert.equal(h.busEvents.length, 1);
    assert.equal(h.hookEvents.length, 1);

    // Calling again once already current is a no-op.
    assert.equal(await h.service.syncDefaultIfUntouched(ACCOUNT), null);
    assert.equal(h.rows.length, 2);
    assert.equal(h.auditEvents.length, 1);
  });

  test("never modifies an account whose owner has published a Governance revision", async () => {
    const ownerDoc = {
      ...defaultAccountPolicy(ACCOUNT, "governed"),
      rules: defaultAccountPolicy(ACCOUNT, "governed").rules.map((r) => (r.action === "repository.push" ? { ...r, effect: "deny" as const } : r)),
    };
    const ownerRev = revision({
      id: "rev-owner",
      revision: 2,
      source: "owner",
      publishedBy: `owner:${ACCOUNT}`,
      createdBy: `owner:${ACCOUNT}`,
      authors: [`owner:${ACCOUNT}`],
      document: canonicalJson(ownerDoc),
    });
    const h = harness([ownerRev], "governed");

    assert.equal(await h.service.syncDefaultIfUntouched(ACCOUNT), null);
    await h.service.onApplicationBootstrap();
    assert.equal(h.rows.length, 1);
    assert.equal(h.rows[0]?.id, "rev-owner");
    assert.equal(h.rows[0]?.state, "PUBLISHED");
    assert.deepEqual(h.auditEvents, []);
  });

  test("onApplicationBootstrap refreshes every untouched default account and skips customized ones", async () => {
    const other = "00000000-0000-4000-8000-000000000002";
    const staleA = canonicalJson({
      ...defaultAccountPolicy(ACCOUNT, "single"),
      rules: defaultAccountPolicy(ACCOUNT, "single").rules.map((r) => (r.action === "repository.push" ? { ...r, effect: "require_approval" as const } : r)),
    });
    const customB = canonicalJson({
      ...defaultAccountPolicy(other, "single"),
      rules: defaultAccountPolicy(other, "single").rules.map((r) => (r.action === "repository.push" ? { ...r, effect: "deny" as const } : r)),
    });
    const h = harness(
      [
        revision({ id: "rev-a1", accountId: ACCOUNT, document: staleA }),
        revision({ id: "rev-b1", accountId: other, source: "copy", publishedBy: `owner:${other}`, document: customB }),
      ],
      "single",
    );

    await h.service.onApplicationBootstrap();
    const activeA = h.rows.find((r) => r.accountId === ACCOUNT && r.state === "PUBLISHED");
    const activeB = h.rows.find((r) => r.accountId === other && r.state === "PUBLISHED");
    assert.equal(activeA?.digest, sha256(canonicalJson(defaultAccountPolicy(ACCOUNT, "single"))));
    assert.equal(activeB?.id, "rev-b1");
    assert.equal(activeB?.digest, sha256(customB));
  });
});
