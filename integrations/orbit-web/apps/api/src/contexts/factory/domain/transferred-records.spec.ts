import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import type { Db } from "../../../infra/db/db.js";
import { ResearchInputs } from "../../execution/application/research-inputs.js";
import { FactoryTransferredRecordsAdapter } from "../application/factory-transferred-records.adapter.js";
import {
  composeFactoryMissionGoal,
  formatTransferredRecordsBrief,
  recordUnitKeyOf,
  selectUniqueTransferredRecords,
} from "./transferred-records.js";

describe("Software Factory transferred Company Records (domain + adapter + staging)", () => {
  test("recordUnitKeyOf produces deterministic ASCII-safe slugs for Vietnamese titles and formatTransferredRecordsBrief lists /input paths", () => {
    const key = recordUnitKeyOf(0, "Nghiên cứu & Đặc tả: Cà phê Việt Nam (1 PR)");
    assert.equal(key, "r1-nghien-cuu-dac-ta-ca-phe-viet-nam-1");
    assert.equal(recordUnitKeyOf(1, "!!!"), "r2");

    const lines = formatTransferredRecordsBrief([
      {
        id: "rec-1",
        title: "Nghiên cứu & Đặc tả: Cà phê Việt Nam (1 PR)",
        summary: "Phân tích khoảng trống thị trường và đặc tả AC-1..AC-4.",
        excerpt: null,
        fileNames: ["nghien-cuu-dac-ta-tinh-nang-moi-1pr.md"],
      },
    ]);
    const joined = lines.join("\n");
    assert.ok(joined.includes("/input/record-r1-nghien-cuu-dac-ta-ca-phe-viet-nam-1-nghien-cuu-dac-ta-tinh-nang-moi-1pr.md"));
    assert.ok(joined.includes("AC-1..AC-4"));
  });

  test("selectUniqueTransferredRecords collapses duplicate department+company records for the same handoff and prefers scope=company", () => {
    const picked = selectUniqueTransferredRecords(
      ["rec-dept", "rec-company", "rec-child"],
      [
        { id: "rec-dept", handoffId: "h-root", scope: "department", title: "Root" },
        { id: "rec-company", handoffId: "h-root", scope: "company", title: "Root" },
        { id: "rec-child", handoffId: "h-child", scope: "department", title: "Child" },
      ],
    );
    assert.deepEqual(
      picked.map((x) => ({ id: x.id, scope: x.scope })),
      [
        { id: "rec-company", scope: "company" },
        { id: "rec-child", scope: "department" },
      ],
    );
  });

  test("composeFactoryMissionGoal guarantees <= 8000 chars even with 10 huge records while preserving lifecycle guidance and /input pointers", () => {
    const hugeRecords = Array.from({ length: 10 }, (_, idx) => ({
      id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
      title: `Nghiên cứu & Đặc tả tính năng số ${idx + 1} cho thị trường cà phê Việt Nam`,
      summary: "S".repeat(1500),
      excerpt: null,
      fileNames: [`spec-${idx + 1}.md`],
    }));
    const lifecycle = ["", "Mandatory Lifecycle:", "1. DISCOVERY " + "L".repeat(2500), "5. PR_VERIFIED " + "P".repeat(1500)];
    const goal = composeFactoryMissionGoal({
      headerLines: ["Software Work Order ord-1", "Delivery Target: PR_VERIFIED"],
      objective: "Implement PTBF consignment calculator ".repeat(35),
      detailLines: ["", "Acceptance Criteria:", ...Array.from({ length: 6 }, (_, i) => `- AC-${i + 1}: ${"C".repeat(220)}`)],
      referencedRecords: hugeRecords,
      lifecycleGuidance: lifecycle,
    });
    assert.ok(goal.length >= 1 && goal.length <= 8000, `expected <= 8000 chars, got ${goal.length}`);
    assert.ok(goal.includes("/input/record-"));
    assert.ok(goal.includes("5. PR_VERIFIED"));
  });

  test("FactoryTransferredRecordsAdapter resolves published non-restricted records into mission-origin GrantedHandoffInputs staged into /input", async () => {
    const REC_DEPT = "11111111-1111-4111-8111-111111111110";
    const REC_1 = "11111111-1111-4111-8111-111111111111";
    const REC_RESTRICTED = "22222222-2222-4222-8222-222222222222";
    const H_1 = "33333333-3333-4333-8333-333333333333";
    const A_1 = "44444444-4444-4444-8444-444444444444";
    const SHA = "a".repeat(64);
    const fakeDb = {
      one: async (sql: string) => {
        if (sql.includes("FROM factory.orders")) {
          return { source_record_ids: [REC_DEPT, REC_1, REC_RESTRICTED] };
        }
        return null;
      },
      query: async (sql: string) => {
        if (sql.includes("FROM records.documents")) {
          // Simulates SQL filter `publication = 'published' AND classification <> 'restricted'`: REC_DEPT + REC_1 share H_1.
          return [
            {
              id: REC_DEPT,
              scope: "department",
              title: "Coffee Spec",
              summary: "Full coffee feature specification.",
              handoff_id: H_1,
              assignment_id: A_1,
              handoff_revision: 1,
              handoff_digest: "b".repeat(64),
            },
            {
              id: REC_1,
              scope: "company",
              title: "Coffee Spec",
              summary: "Full coffee feature specification.",
              handoff_id: H_1,
              assignment_id: A_1,
              handoff_revision: 1,
              handoff_digest: "b".repeat(64),
            },
          ];
        }
        if (sql.includes("FROM records.files")) {
          return [{ document_id: REC_1, name: "nghien-cuu-dac-ta-tinh-nang-moi-1pr.md", sha256: SHA }];
        }
        return [];
      },
    } as unknown as Db;

    const adapter = new FactoryTransferredRecordsAdapter(fakeDb);
    const inputs = await adapter.recordsForAssignment("acct-1", "asg-factory-1");
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0]?.origin, "mission");
    assert.equal(inputs[0]?.mode, "full");
    assert.equal(inputs[0]?.ref, null);
    assert.equal(inputs[0]?.unitKey, "r1-coffee-spec");
    assert.deepEqual(inputs[0]?.artifacts, [{ name: "nghien-cuu-dac-ta-tinh-nang-moi-1pr.md", sha256: SHA }]);

    const stager = new ResearchInputs({ data: { research: "/tmp" } } as AppConfig, fakeDb, {} as never);
    const staged = stager.stagedOf("acct-1", { sources: [], handoffs: inputs, input: null, files: [] });
    assert.deepEqual(
      staged.map((s) => ({ name: s.name, origin: s.origin, storePath: s.storePath })),
      [
        { name: "record-r1-coffee-spec-summary.md", origin: "mission", storePath: `handoff-summary:acct-1/${H_1}` },
        { name: "record-r1-coffee-spec-nghien-cuu-dac-ta-tinh-nang-moi-1pr.md", origin: "mission", storePath: `artifact:acct-1/${SHA}` },
      ],
    );
  });
});
