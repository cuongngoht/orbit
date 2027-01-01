// Plain-language translations for Governance audit events, policy actions, reason codes, enforcement points, and
// infrastructure errors. Raw technical identifiers stay available in expandable technical details and search.
import { ACTIONS, AUDIT_EVENTS, isActionKind, type AuditEvent } from "@orbit-web/governance-core";

const EVENT_TITLES: Record<string, string> = {
  "account.created": "Account created",
  "auth.signed_in": "Signed in",
  "auth.signed_out": "Signed out",
  "auth.account.ended": "Account session ended",
  "auth.sessions.revoked": "Browser sessions revoked",
  "authz.denied": "Access denied",
  "boundary.violation": "Security boundary blocked",
  "policy.provisioned": "Default policy created",
  "policy.draft.created": "Policy draft created",
  "policy.draft.edited": "Policy draft updated",
  "policy.validated": "Policy validated",
  "policy.discarded": "Policy draft discarded",
  "policy.confirmed": "Policy change confirmed",
  "policy.published": "Policy published",
  "override.set": "Workspace restriction set",
  "override.removed": "Workspace restriction removed",
  "policy.decision": "Policy check",
  "run.started": "Agent work started",
  "run.refused": "Agent work blocked",
  "run.finished": "Agent work finished",
  "approval.requested": "Approval requested",
  "approval.granted": "Approval granted",
  "approval.rejected": "Approval rejected",
  "approval.expired": "Approval expired",
  "approval.consumed": "Approval used",
  "approval.consume.refused": "Approval could not be used",
  "protected.executing": "Protected action started",
  "protected.completed": "Protected action completed",
  "protected.failed": "Protected action failed",
  "settings.privileged.changed": "Privileged setting changed",
  "settings.privileged.refused": "Privileged setting blocked",
  "egress.sign_in": "AI sign-in connection",
  "isolation.attested": "Sandbox isolation verified",
  "isolation.failed": "Sandbox isolation check failed",
  "resource.deleted": "Workspace deleted",
  "audit.verified": "Audit trail verified",
  "audit.integrity.failed": "Audit trail integrity warning",
  "finding.status.changed": "Finding updated",
  "report.generated": "Daily report generated",
  "office.command": "Office update",
  "office.refused": "Office action refused",
  "office.records.read": "Viewed company records",
  "office.desk.read": "Viewed employee desk",
  "office.repositories.read": "Viewed repositories",
  "office.repository.changed": "Repository sync",
  "office.resources.changed": "Resources updated",
  "office.run.admitted": "Work started",
  "office.run.released": "Resources released",
  "office.conversation.admitted": "CEO Chat started",
  "office.conversation.released": "CEO Chat finished",
  "office.run.inputs": "Work inputs prepared",
  "office.access.changed": "Access permissions updated",
  "office.access.revoked": "Work stopped (access changed)",
  "office.data.shared": "Shared work data",
  "office.run.network": "Network activity summary",
  "job.dead": "Background task failed",
  "job.requeued": "Background task retried",
  "dispatch.dead": "Event delivery failed",
  "dispatch.requeued": "Event delivery retried",
  "delivery.settled": "Result delivery settled",
  "email.outbound.settled": "Outbound email settled",
  "teams.outbound.settled": "Outbound Teams message settled",
  "maintenance.retention": "Scheduled cleanup",
  "runtime_security.protection.verified": "Runtime protection verified",
  "runtime_security.protection.lost": "Runtime protection lost",
  "runtime_security.admission.refused": "Work blocked (runtime security)",
  "runtime_security.incident.opened": "Security incident opened",
  "runtime_security.incident.reviewed": "Security incident reviewed",
  "runtime_security.containment.requested": "Containment requested",
  "runtime_security.containment.confirmed": "Containment verified",
  "runtime_security.retry.authorized": "Retry authorized after review",
  "runtime_security.sensor.changed": "Security sensor status changed",
  "runtime_security.capability.probed": "Host security check",
};

const REASON_LABELS: Record<string, string> = {
  RULE_MATCHED: "Matched company rule",
  DEFAULT_DECISION: "Used default policy",
  OVERLAY_NARROWED: "Restricted by workspace rule",
  PRINCIPAL_CEILING: "Blocked by role safety limit",
  NO_EXECUTOR: "Action not enabled on this system",
  NO_PUBLISHED_POLICY: "No active policy published",
  UNKNOWN_ACTION: "Unrecognized action",
  NO_VERIFIED_IDENTITY: "Unverified caller",
  ACCOUNT_MISMATCH: "Different account",
  ISOLATION_NOT_PROVEN: "Sandbox isolation not verified",
  AUDIT_UNAVAILABLE: "Audit log unavailable",
  EMPLOYEE_NETWORK_AUTONOMOUS: "Allowed by open web access",
  EMPLOYEE_NETWORK_ALLOWED: "Allowed by approved host list",
  EMPLOYEE_NETWORK_NOT_LISTED: "Host not on allow-list",
  EMPLOYEE_NETWORK_PORT: "Only HTTP/HTTPS ports allowed",
  DEPARTMENT_DECIDED: "Decided by department policy",
  DEPARTMENT_NARROWED: "Restricted by department policy",
  DELEGATION_CAPPED: "Capped by company policy limit",
  NO_GRANT: "Permission not granted",
  RESPONSIBILITY_GRANT_ENDED: "The responsibility's permission was withdrawn",
  RESPONSIBILITY_GRANT_EXPIRED: "The responsibility's permission ran out",
  RESPONSIBILITY_GRANT_CHANGED: "No longer part of the responsibility",
  RESPONSIBILITY_ACTION_NOT_NAMED: "Not an action of the responsibility",
  RESPONSIBILITY_RESOURCE_NOT_NAMED: "Outside what the responsibility names",
  AUTONOMY_MODE_INTERNAL: "Its own work stays inside Orbit Web",
  AUTONOMY_STOPPED: "Employee autonomy is stopped",
};

const ENFORCEMENT_LABELS: Record<string, string> = {
  boundary: "System guardrail",
  control: "Access control",
  runtime: "Sandbox runtime",
  none: "Always blocked",
};

const OUTCOME_LABELS: Record<string, string> = {
  allow: "Allowed",
  deny: "Denied",
  require_approval: "Requires approval",
  ok: "Completed",
  succeeded: "Completed",
  failed: "Failed",
  refused: "Refused",
  rejected: "Rejected",
  granted: "Approved",
  admitted: "Started",
  released: "Released",
  staged: "Prepared",
  recorded: "Recorded",
  interrupted: "Interrupted",
};

function titleizeSlug(raw: string): string {
  const words = raw
    .replace(/[._-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return raw;
  const first = words[0]!;
  return `${first.charAt(0).toUpperCase()}${first.slice(1)} ${words.slice(1).join(" ")}`.trim();
}

export function humanEventTitle(eventType: string): string {
  return EVENT_TITLES[eventType] ?? titleizeSlug(eventType);
}

export function humanActionLabel(action: string): string {
  if (isActionKind(action)) {
    const summary = ACTIONS[action].summary.trim().replace(/\.$/, "");
    // Keep the concise leading clause when a spec includes a parenthetical or colon breakdown.
    const concise = summary.split(/:\s|\s*\(/)[0]?.trim() ?? summary;
    return concise.length >= 12 ? concise : summary;
  }
  return titleizeSlug(action);
}

export function humanActionDescription(action: string): string | null {
  return isActionKind(action) ? ACTIONS[action].summary : null;
}

export function humanReasonCode(code: string): string {
  return REASON_LABELS[code] ?? titleizeSlug(code.toLowerCase());
}

export function humanRuleName(rule: string): string {
  const cleaned = rule.replace(/^(account|department|overlay):/, "");
  return cleaned.replace(/[-_]+/g, " ");
}

export function humanReasonSummary(codes: readonly string[], matchedRules: readonly string[] = []): string {
  const base = codes.length > 0 ? codes.map(humanReasonCode).join(" · ") : "Policy evaluation";
  if (matchedRules.length === 0) return base;
  const rules = matchedRules.map(humanRuleName).join(", ");
  return `${base} (${rules})`;
}

export function humanEnforcement(point: string): string {
  return ENFORCEMENT_LABELS[point] ?? titleizeSlug(point);
}

export function humanOutcome(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? titleizeSlug(outcome);
}

export interface HumanSystemError {
  summary: string;
  action: string | null;
  technical: string;
}

// Translates raw infrastructure/runtime error messages into customer-friendly explanations + next steps.
// Returns null when the input is already plain user-facing text.
export function humanSystemError(raw: string | null | undefined): HumanSystemError | null {
  if (!raw) return null;
  const text = raw.trim();
  if (text.length === 0) return null;
  if (/allocator could not be reached|ECONNREFUSED|socket hang up/i.test(text)) {
    return {
      summary: "The sandbox service was temporarily busy or restarting while handling this request.",
      action: "Wait a few seconds and try again. If this repeats during large repository syncs, increase the allocator memory limit.",
      technical: text,
    };
  }
  if (/limit read back|xfs-loop-pool|xfs-project|quota.*mismatch/i.test(text)) {
    return {
      summary: "This employee's personal sandbox could not verify its storage quota during setup.",
      action: "Open Sandbox & resources and click Retry sandbox setup.",
      technical: text,
    };
  }
  if (/ENOSPC|no space left on device|quota exceeded|EDQUOT/i.test(text)) {
    return {
      summary: "The workspace ran out of allocated disk space.",
      action: "Free unused files on the employee's desk or increase their storage limits in Sandbox & resources.",
      technical: text,
    };
  }
  if (/until its sandbox is ready\s*\(now:\s*Failed\)|personal sandbox failed/i.test(text)) {
    return {
      summary: "This employee's personal sandbox is not ready yet because setup failed.",
      action: "Open Sandbox & resources and click Retry sandbox setup.",
      technical: text,
    };
  }
  return null;
}

export function humanAuditSummary(event: AuditEvent): string {
  const data = (event.data ?? {}) as Record<string, unknown>;
  if (event.eventType === "policy.decision") {
    const action = typeof data.action === "string" ? humanActionLabel(data.action) : "a governed action";
    const verdict = humanOutcome(event.outcome);
    const reason = event.reasonCodes.length > 0 ? ` — ${event.reasonCodes.map(humanReasonCode).join(", ")}` : "";
    return `${verdict}: ${action}${reason}.`;
  }
  if (event.eventType === "run.finished" && event.outcome === "succeeded" && Number(data.exitCode) === 1) {
    return "Work ended normally after handing off to teammates or requesting input.";
  }
  if (event.eventType === "office.repository.changed") {
    const transition = typeof data.transition === "string" ? data.transition : "updated";
    const branch = typeof data.branch === "string" ? ` (${data.branch})` : "";
    const cause = typeof data.cause === "string" ? humanSystemError(data.cause)?.summary ?? data.cause : null;
    if (event.outcome === "failed" && cause) return `Repository ${transition}${branch} failed: ${cause}`;
    return `Repository ${transition}${branch}.`;
  }
  if (event.eventType === "office.command" && typeof data.command === "string") {
    const detail = typeof data.detail === "string" && data.detail.trim() ? `: ${data.detail}` : "";
    return `${titleizeSlug(data.command)}${detail}.`;
  }
  if (Object.hasOwn(AUDIT_EVENTS, event.eventType)) {
    return AUDIT_EVENTS[event.eventType as keyof typeof AUDIT_EVENTS].summary;
  }
  return humanEventTitle(event.eventType);
}
