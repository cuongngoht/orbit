import { describe, expect, it } from "vitest";
import { OWN_WORK_REASONS, type AuditEvent } from "@orbit-web/governance-core";
import { humanActionLabel, humanAuditSummary, humanEnforcement, humanEventTitle, humanReasonCode, humanReasonSummary, humanSystemError } from "./humanize";

function mockEvent(overrides: Partial<AuditEvent>): AuditEvent {
  return {
    schemaVersion: 2,
    eventId: "evt-1",
    eventType: "policy.decision",
    occurredAt: "2026-12-17T00:00:00.000Z",
    recordedAt: "2026-12-17T00:00:00.000Z",
    accountId: "acc-1",
    principalId: "owner:acc-1",
    principalType: "human",
    agentId: null,
    workspaceId: null,
    runId: null,
    correlationId: "corr-1",
    causationId: null,
    policyRevision: "rev-1",
    decisionId: "dec-1",
    outcome: "allow",
    reasonCodes: ["RULE_MATCHED"],
    evidenceRefs: [],
    data: {},
    seq: 1,
    previousHash: null,
    hash: "abc",
    ...overrides,
  };
}

describe("governance humanize helpers", () => {
  it("translates policy.decision and raw action/reason codes into customer-friendly text", () => {
    expect(humanEventTitle("policy.decision")).toBe("Policy check");
    expect(humanActionLabel("performance.read")).toBe("Read an employee's or a department's performance measures");
    expect(humanActionLabel("employee.repositories.read")).toBe("Look at an employee's managed repositories");
    expect(humanReasonSummary(["RULE_MATCHED"], ["account:allow-owner-office"])).toBe("Matched company rule (allow owner office)");
    expect(humanEnforcement("boundary")).toBe("System guardrail");
    expect(humanEnforcement("control")).toBe("Access control");
    expect(
      humanAuditSummary(
        mockEvent({
          eventType: "policy.decision",
          outcome: "allow",
          reasonCodes: ["RULE_MATCHED"],
          data: { action: "performance.read" },
        }),
      ),
    ).toBe("Allowed: Read an employee's or a department's performance measures — Matched company rule.");
  });

  it("says in words why an employee's own work may not do something", () => {
    expect(humanReasonSummary(["RULE_MATCHED", "RESPONSIBILITY_RESOURCE_NOT_NAMED"])).toBe("Matched company rule · Outside what the responsibility names");
    for (const code of OWN_WORK_REASONS) expect(humanReasonCode(code).toLowerCase(), code).not.toBe(code.toLowerCase().replaceAll("_", " "));
  });

  it("explains succeeded run.finished with exit code 1 cleanly", () => {
    expect(
      humanAuditSummary(
        mockEvent({
          eventType: "run.finished",
          outcome: "succeeded",
          reasonCodes: [],
          data: { exitCode: 1, status: "succeeded" },
        }),
      ),
    ).toContain("handing off");
  });

  it("translates allocator socket hangup and XFS quota errors while preserving technical details", () => {
    const syncErr = humanSystemError("its copy could not be asked (the allocator could not be reached for syncRepository: socket hang up)");
    expect(syncErr).not.toBeNull();
    expect(syncErr?.summary).toContain("sandbox service was temporarily busy");
    expect(syncErr?.technical).toContain("socket hang up");

    const xfsErr = humanSystemError("xfs-loop-pool: desk limit read back as 10737400000 bytes");
    expect(xfsErr).not.toBeNull();
    expect(xfsErr?.action).toContain("Retry sandbox setup");

    expect(humanSystemError("Please clarify the reporting period.")).toBeNull();
  });
});
