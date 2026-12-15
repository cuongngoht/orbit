// TWO-STEP REQUIREMENT ACCEPTANCE & SOFTWARE FACTORY TRANSFER PREVIEW DIALOG (ADR 0065 §§19.2–19.3):
// Enforces the strict separation between:
//   Step 1: Drafting & explicitly accepting an immutable requirement revision (ZERO Factory missions created!)
//   Step 2: Previewing & explicitly authorizing transfer to the Software Factory Engineer with exact revision,
//           SHA-256 digest, project binding, data export policy, server-supported delivery target, exclusions,
//           required checks, resource ceilings, risks, and expected assignee slot revision.
import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Select,
  Text,
  Textarea,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import type {
  DeliveryTarget,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  ProjectBindingView,
} from "@orbit-web/contracts";
import { useState } from "react";
import { useResource } from "../../hooks/useResource";
import { errorText, newIdempotencyKey } from "../../services/api";
import { ALL_DELIVERY_TARGETS, factoryApi } from "../office/factoryApi";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  previewBox: {
    display: "grid",
    gridTemplateColumns: "minmax(130px, max-content) 1fr",
    columnGap: "12px",
    rowGap: "6px",
    padding: "10px 12px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke3),
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, overflowWrap: "anywhere" },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

const TARGET_LABELS: Record<DeliveryTarget, string> = {
  LOCAL_VERIFIED: "LOCAL_VERIFIED — isolated local patch & independent verification (no remote writes)",
  PR_VERIFIED: "PR_VERIFIED — local gates + governed remote PR & trusted CI (no merge)",
  STAGING_VERIFIED: "STAGING_VERIFIED — PR + trusted merge + pinned staging deploy & health checks",
  PRODUCTION_VERIFIED: "PRODUCTION_VERIFIED — policy-authorized production deploy & migration with per-action approval",
};

const TARGET_REQUIRED_CHECKS: Record<DeliveryTarget, string> = {
  LOCAL_VERIFIED: "Build, lint, unit/integration suite, independent verifier receipt",
  PR_VERIFIED: "All local gates + patch fidelity + remote tree verification + required CI workflows",
  STAGING_VERIFIED: "All PR gates + protected merge + pinned staging artifact + post-release health/smoke",
  PRODUCTION_VERIFIED: "All staging gates + explicit policy & per-action approvals + recovery readiness + production verification",
};

export interface FactoryTransferDialogProps {
  open: boolean;
  onClose: () => void;
  conversationId?: string | null;
  initialObjective?: string;
  initialCriteria?: string;
  sourceMissionIds?: string[];
  sourceRecordIds?: string[];
  onTransferred?: (result: FactoryTransferResult) => void;
}

export function FactoryTransferDialog({
  open,
  onClose,
  conversationId = null,
  initialObjective = "",
  initialCriteria = "Independently verified against pinned acceptance criteria",
  sourceMissionIds = [],
  sourceRecordIds = [],
  onTransferred,
}: FactoryTransferDialogProps) {
  const s = useStyles();
  const [objective, setObjective] = useState(initialObjective);
  const [criteriaText, setCriteriaText] = useState(initialCriteria);
  const [exclusionsText, setExclusionsText] = useState("No unapproved external writes or schema mutations");
  const [risksText, setRisksText] = useState("Verify candidate tree and data freshness before delivery");
  const [bindingId, setBindingId] = useState<string>("");
  const [deliveryTarget, setDeliveryTarget] = useState<DeliveryTarget>("LOCAL_VERIFIED");
  const [note, setNote] = useState("");
  const [acceptedReq, setAcceptedReq] = useState<FactoryRequirementView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readiness = useResource<FactoryReadinessView | null>(open ? (signal) => factoryApi.readinessOptional(signal) : null, [open]);
  const bindings = useResource<ProjectBindingView[]>(open ? (signal) => factoryApi.listBindingsOptional(signal) : null, [open]);

  const r = readiness.data;
  const supported = r?.supportedTargets ?? ["LOCAL_VERIFIED"];
  const selectedBinding = (bindings.data ?? []).find((b) => b.id === bindingId) ?? null;
  const canTransfer =
    r !== null &&
    r.status === "READY" &&
    !r.suspended &&
    r.departmentId !== null &&
    r.employeeId !== null &&
    r.appointmentId !== null &&
    r.slotRevision !== null &&
    supported.includes(deliveryTarget);

  const handleAcceptRequirement = async () => {
    setBusy(true);
    setError(null);
    try {
      const criteria = criteriaText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((description, idx) => ({ id: `AC-${idx + 1}`, description }));
      const exclusions = exclusionsText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const risks = risksText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

      const drafted = await factoryApi.draftRequirement({
        sourceKind: conversationId ? "ceo_research" : "direct",
        conversationId,
        sourceMissionIds,
        sourceRecordIds,
        objective: objective.trim(),
        acceptanceCriteria: criteria.length > 0 ? criteria : [{ id: "AC-1", description: "Verified" }],
        exclusions,
        risks,
        deliverables: [{ name: "delivery-report.md", required: true }],
        projectBindingId: selectedBinding?.id ?? null,
      });

      const accepted = await factoryApi.acceptRequirement(drafted.id, drafted.version, {
        revisionId: drafted.revisionId,
        digest: drafted.digest,
        note: note.trim() || "Accepted business requirement for Software Factory review",
      });
      setAcceptedReq(accepted);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmTransfer = async () => {
    if (!acceptedReq || !canTransfer || !r) return;
    setBusy(true);
    setError(null);
    try {
      const result = await factoryApi.transferRequirement(acceptedReq.id, acceptedReq.version, newIdempotencyKey(), {
        revisionId: acceptedReq.revisionId,
        requirementDigest: acceptedReq.digest,
        projectBindingId: selectedBinding?.id ?? null,
        bindingRevision: selectedBinding?.revision ?? null,
        bindingDigest: selectedBinding?.digest ?? null,
        deliveryTarget,
        expectedAssignee: {
          employeeId: r.employeeId!,
          appointmentId: r.appointmentId!,
          appointmentRevision: r.slotRevision!,
        },
        priority: 1,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: note.trim() || "Owner authorized transfer to Software Factory",
      });
      onTransferred?.(result);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface className="orbit-touch">
        <DialogBody>
          <DialogTitle>
            {acceptedReq === null ? "Accept Requirement (Step 1 of 2)" : "Transfer Preview to Software Factory (Step 2 of 2)"}
          </DialogTitle>
          <DialogContent>
            <div className={s.stack}>
              {error !== null && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}

              {r !== null && r.status !== "READY" && (
                <MessageBar intent="warning">
                  <MessageBarBody>
                    Software Factory is currently <strong>{r.status}</strong>.{" "}
                    {r.blockers.map((b) => b.message).join(" ") || "Resolve readiness blockers in Office before confirming transfer."}
                  </MessageBarBody>
                </MessageBar>
              )}

              {acceptedReq === null ? (
                <>
                  <Text size={200} className={s.muted}>
                    Accepting freezes an immutable SHA-256 requirement revision without starting any engineering work. Transfer is a separate explicit decision.
                  </Text>
                  <Field label="Requirement objective" required>
                    <Textarea value={objective} onChange={(_, d) => setObjective(d.value)} rows={3} placeholder="Describe the approved software requirement..." />
                  </Field>
                  <Field label="Acceptance criteria (one per line)">
                    <Textarea value={criteriaText} onChange={(_, d) => setCriteriaText(d.value)} rows={2} />
                  </Field>
                  <Field label="Scope exclusions (one per line)">
                    <Textarea value={exclusionsText} onChange={(_, d) => setExclusionsText(d.value)} rows={2} />
                  </Field>
                  <Field label="Risks">
                    <Input value={risksText} onChange={(_, d) => setRisksText(d.value)} />
                  </Field>
                  <Field label="Project binding (optional)">
                    <Select value={bindingId} onChange={(_, d) => setBindingId(d.value)}>
                      <option value="">No project binding</option>
                      {(bindings.data ?? []).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} (rev {b.revision})
                        </option>
                      ))}
                    </Select>
                  </Field>
                </>
              ) : (
                <>
                  <MessageBar intent="info">
                    <MessageBarBody>
                      Requirement accepted (rev {acceptedReq.revisionNo}). Confirming below authorizes exactly one Software Work Order on this frozen digest.
                      {r?.activeOrderId ? " Engineer is currently busy; this order will queue safely." : ""}
                    </MessageBarBody>
                  </MessageBar>

                  <Field label="Delivery target">
                    <Select value={deliveryTarget} onChange={(_, d) => setDeliveryTarget(d.value as DeliveryTarget)}>
                      {ALL_DELIVERY_TARGETS.map((t) => {
                        const enabled = supported.includes(t);
                        return (
                          <option key={t} value={t} disabled={!enabled}>
                            {TARGET_LABELS[t]}
                            {!enabled ? " (disabled by account policy)" : ""}
                          </option>
                        );
                      })}
                    </Select>
                  </Field>

                  <div className={s.previewBox} aria-label="Transfer preview details">
                    <Text size={200} className={s.muted}>Recipient</Text>
                    <Text size={200} weight="semibold">
                      {r?.employeeName ?? "Unconfigured"} (slot rev {r?.slotRevision ?? "—"})
                    </Text>

                    <Text size={200} className={s.muted}>Frozen digest</Text>
                    <Text size={200} className={s.mono}>{acceptedReq.digest}</Text>

                    <Text size={200} className={s.muted}>Project &amp; export</Text>
                    <Text size={200}>
                      {selectedBinding
                        ? `${selectedBinding.name} (rev ${selectedBinding.revision}) · Raw data export: ${selectedBinding.config.dataExportPolicy.allowRawDataExport ? "Allowed" : "Blocked"}`
                        : "Unbound · Raw data export blocked by default"}
                    </Text>

                    <Text size={200} className={s.muted}>Required checks</Text>
                    <Text size={200}>{TARGET_REQUIRED_CHECKS[deliveryTarget]}</Text>

                    <Text size={200} className={s.muted}>Resource ceiling</Text>
                    <Text size={200}>{r?.resourceStrategy ?? "MAX_AUTHORIZED"} (bounded by operator, account &amp; review holds)</Text>

                    <Text size={200} className={s.muted}>Approvals required</Text>
                    <Text size={200}>
                      {deliveryTarget === "LOCAL_VERIFIED"
                        ? "Owner acceptance only (zero external writes)"
                        : "Per-action owner governance approval on exact fingerprint before any external write/deploy"}
                    </Text>

                    <Text size={200} className={s.muted}>Status</Text>
                    <div>
                      <Badge appearance="tint" color={canTransfer ? "success" : "warning"}>
                        {canTransfer ? "Ready to transfer" : r?.status ?? "Unavailable"}
                      </Badge>
                    </div>
                  </div>

                  <Field label="Authorization note (optional)">
                    <Input value={note} onChange={(_, d) => setNote(d.value)} placeholder="Why this transfer is authorized..." />
                  </Field>
                </>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" className={s.touch} disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            {acceptedReq === null ? (
              <Button appearance="primary" className={s.touch} disabled={busy || objective.trim().length < 3} onClick={() => void handleAcceptRequirement()}>
                Accept Requirement
              </Button>
            ) : (
              <Button appearance="primary" className={s.touch} disabled={busy || !canTransfer} onClick={() => void handleConfirmTransfer()}>
                Confirm Transfer to Software Factory
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
