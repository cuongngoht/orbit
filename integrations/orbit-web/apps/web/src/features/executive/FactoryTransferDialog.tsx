// TWO-STEP REQUIREMENT ACCEPTANCE & SOFTWARE FACTORY TRANSFER PREVIEW DIALOG (ADR 0065 §§19.2–19.3):
// Enforces the strict separation between:
//   Step 1: Drafting & explicitly accepting an immutable requirement revision (ZERO Factory missions created!)
//   Step 2: Previewing & explicitly authorizing transfer to the Software Factory Engineer with exact revision,
//           SHA-256 digest, project binding, data export policy, server-supported delivery target cards, exclusions,
//           required checks, resource ceilings, risks, and expected assignee slot revision.
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
  MessageBar,
  MessageBarBody,
  Select,
  Text,
  Textarea,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkCircle16Filled, LockClosed16Regular } from "@fluentui/react-icons";
import type {
  DeliveryTarget,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  ProjectBindingView,
} from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { errorText, newIdempotencyKey } from "../../services/api";
import {
  ALL_DELIVERY_TARGETS,
  DELIVERY_TARGET_DESCRIPTIONS,
  DELIVERY_TARGET_SHORT,
  STATUS_LABELS,
  factoryApi,
} from "../office/factoryApi";

const useStyles = makeStyles({
  surface: { width: "min(680px, 95vw)", maxWidth: "min(680px, 95vw)" },
  stack: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  stepper: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "8px",
    "@media (max-width: 480px)": { gridTemplateColumns: "1fr" },
  },
  stepPill: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "8px 10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  stepActive: {
    backgroundColor: tokens.colorBrandBackground2,
    ...shorthands.borderColor(tokens.colorBrandStroke1),
  },
  stepDone: {
    backgroundColor: tokens.colorPaletteGreenBackground1,
    ...shorthands.borderColor(tokens.colorPaletteGreenBorder1),
  },
  targetGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "8px",
    "@media (max-width: 560px)": { gridTemplateColumns: "1fr" },
  },
  targetCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: "4px",
    textAlign: "left",
    padding: "10px 12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    minHeight: "44px",
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: "2px" },
  },
  targetSelected: {
    backgroundColor: tokens.colorSubtleBackgroundSelected,
    ...shorthands.borderColor(tokens.colorBrandStroke1),
  },
  targetDisabled: {
    opacity: 0.6,
    cursor: "not-allowed",
  },
  targetHead: { display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: "6px" },
  previewBox: {
    display: "grid",
    gridTemplateColumns: "minmax(130px, max-content) 1fr",
    columnGap: "12px",
    rowGap: "6px",
    padding: "10px 12px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke3),
    "@media (max-width: 480px)": { gridTemplateColumns: "1fr" },
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, overflowWrap: "anywhere" },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { whiteSpace: "nowrap", "@media (pointer: coarse)": { minHeight: "44px" } },
});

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
  sourceRecordTitles?: string[];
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
  sourceRecordTitles = [],
  onTransferred,
}: FactoryTransferDialogProps) {
  const s = useStyles();
  const [objective, setObjective] = useState(initialObjective);
  const [criteriaText, setCriteriaText] = useState(initialCriteria);
  const [exclusionsText, setExclusionsText] = useState("No unapproved external writes or schema mutations");
  const [risksText, setRisksText] = useState("Verify candidate tree and data freshness before delivery");
  const [bindingId, setBindingId] = useState<string>("");
  const [bindingTouched, setBindingTouched] = useState(false);
  const [includeCitedRecords, setIncludeCitedRecords] = useState(true);
  const [deliveryTarget, setDeliveryTarget] = useState<DeliveryTarget>("LOCAL_VERIFIED");
  const [targetTouched, setTargetTouched] = useState(false);
  const [note, setNote] = useState("");
  const [acceptedReq, setAcceptedReq] = useState<FactoryRequirementView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readiness = useResource<FactoryReadinessView | null>(open ? (signal) => factoryApi.readinessOptional(signal) : null, [open]);
  const bindings = useResource<ProjectBindingView[]>(open ? (signal) => factoryApi.listBindingsOptional(signal) : null, [open]);

  const r = readiness.data;
  const supported = r?.supportedTargets ?? ["LOCAL_VERIFIED"];
  const bindingList = bindings.data ?? [];
  const effectiveBindingId = bindingTouched ? bindingId : bindingId !== "" ? bindingId : bindingList.length === 1 ? (bindingList[0]?.id ?? "") : "";
  const selectedBinding = bindingList.find((b) => b.id === effectiveBindingId) ?? null;
  const effectiveDeliveryTarget: DeliveryTarget = targetTouched
    ? deliveryTarget
    : selectedBinding !== null && supported.includes("PR_VERIFIED")
      ? "PR_VERIFIED"
      : deliveryTarget;
  const canTransfer =
    r !== null &&
    r.status === "READY" &&
    !r.suspended &&
    r.departmentId !== null &&
    r.employeeId !== null &&
    r.appointmentId !== null &&
    r.slotRevision !== null &&
    supported.includes(effectiveDeliveryTarget);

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
        sourceRecordIds: includeCitedRecords ? sourceRecordIds : [],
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
        deliveryTarget: effectiveDeliveryTarget,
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
      <DialogSurface className={`${s.surface} orbit-touch`}>
        <DialogBody>
          <DialogTitle>
            {acceptedReq === null ? "Freeze & Accept Requirement" : "Preview & Authorize Transfer"}
          </DialogTitle>
          <DialogContent>
            <div className={s.stack}>
              <div className={s.stepper} aria-label="Two-step authorization progress">
                <div className={mergeClasses(s.stepPill, acceptedReq === null ? s.stepActive : s.stepDone)}>
                  {acceptedReq !== null ? <CheckmarkCircle16Filled /> : <Badge size="small" appearance="filled" color="brand">1</Badge>}
                  <div>
                    <Text size={200} weight="semibold" block>
                      Step 1: Accept requirement
                    </Text>
                    <Text size={100} className={s.muted}>
                      Freezes SHA-256 spec (Factory stays idle)
                    </Text>
                  </div>
                </div>
                <div className={mergeClasses(s.stepPill, acceptedReq !== null && s.stepActive)}>
                  <Badge size="small" appearance={acceptedReq !== null ? "filled" : "outline"} color={acceptedReq !== null ? "brand" : "subtle"}>
                    2
                  </Badge>
                  <div>
                    <Text size={200} weight="semibold" block>
                      Step 2: Authorize transfer
                    </Text>
                    <Text size={100} className={s.muted}>
                      Creates exactly one Software Work Order
                    </Text>
                  </div>
                </div>
              </div>

              {error !== null && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}

              {r !== null && r.status !== "READY" && (
                <MessageBar intent="warning">
                  <MessageBarBody>
                    Software Factory is currently <strong>{STATUS_LABELS[r.status] ?? r.status}</strong>.{" "}
                    {r.blockers.map((b) => b.message).join(" ") || "Resolve readiness blockers in Office before confirming transfer."}{" "}
                    <Link href={officeHref("overview")} onClick={onClose}>
                      Open Office Overview
                    </Link>
                  </MessageBarBody>
                </MessageBar>
              )}

              {acceptedReq === null ? (
                <>
                  <Text size={200} className={s.muted}>
                    Accepting creates an immutable SHA-256 requirement revision without starting any engineering work or compute reservation. You decide separately whether to transfer it.
                  </Text>
                  <Field label="Requirement objective" required>
                    <Textarea value={objective} onChange={(_, d) => setObjective(d.value)} rows={3} placeholder="Describe the approved software requirement..." />
                  </Field>
                  <Field label="Acceptance criteria (one per line)">
                    <Textarea
                      value={criteriaText}
                      onChange={(_, d) => setCriteriaText(d.value)}
                      rows={Math.min(8, Math.max(4, criteriaText.split("\n").length + 1))}
                    />
                  </Field>
                  <Field label="Scope exclusions (one per line)">
                    <Textarea value={exclusionsText} onChange={(_, d) => setExclusionsText(d.value)} rows={2} />
                  </Field>
                  <Field label="Risks">
                    <Input value={risksText} onChange={(_, d) => setRisksText(d.value)} />
                  </Field>
                  <Field label="Project binding (optional)" hint="Attaches the bound repositories to the Software Factory workspace and enforces allowed branches, environments, and data-export rules.">
                    <Select
                      value={effectiveBindingId}
                      onChange={(_, d) => {
                        setBindingTouched(true);
                        setBindingId(d.value);
                      }}
                    >
                      <option value="">No project binding (default restricted scope)</option>
                      {bindingList.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} (rev {b.revision})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {sourceRecordIds.length > 0 && (
                    <Checkbox
                      checked={includeCitedRecords}
                      onChange={(_, d) => setIncludeCitedRecords(d.checked === true)}
                      label={`Link ${sourceRecordIds.length} cited accepted record(s) from this conversation (staged read-only in /input/)${sourceRecordTitles.length > 0 ? `: ${sourceRecordTitles.slice(0, 3).join(", ")}` : ""}`}
                    />
                  )}
                </>
              ) : (
                <>
                  <MessageBar intent="info">
                    <MessageBarBody>
                      Requirement accepted (rev {acceptedReq.revisionNo}). Confirming below creates exactly one Software Work Order on this frozen digest — or close now to keep the Factory idle.
                      {r?.activeOrderId ? " The engineer is currently busy; this order will queue safely." : ""}
                    </MessageBarBody>
                  </MessageBar>

                  <Field label="Delivery target" hint={!supported.includes("PRODUCTION_VERIFIED") ? "Production Verified stays closed until authorized under Company Settings → Policies." : undefined}>
                    <div className={s.targetGrid} role="radiogroup" aria-label="Delivery target">
                      {ALL_DELIVERY_TARGETS.map((t) => {
                        const enabled = supported.includes(t);
                        const selected = effectiveDeliveryTarget === t;
                        return (
                          <button
                            key={t}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            aria-label={`${DELIVERY_TARGET_SHORT[t]} (${t})${!enabled ? " — disabled by account policy" : ""}`}
                            disabled={!enabled}
                            onClick={() => {
                              if (!enabled) return;
                              setTargetTouched(true);
                              setDeliveryTarget(t);
                            }}
                            className={mergeClasses(
                              s.targetCard,
                              selected && s.targetSelected,
                              !enabled && s.targetDisabled,
                            )}
                          >
                            <div className={s.targetHead}>
                              <Text size={200} weight="semibold">
                                {DELIVERY_TARGET_SHORT[t]}
                              </Text>
                              {!enabled ? (
                                <Badge size="small" appearance="tint" color="subtle" icon={<LockClosed16Regular />}>
                                  Policy closed
                                </Badge>
                              ) : selected ? (
                                <Badge size="small" appearance="tint" color="brand">
                                  Selected
                                </Badge>
                              ) : null}
                            </div>
                            <Text size={100} className={s.muted}>
                              {DELIVERY_TARGET_DESCRIPTIONS[t]}
                            </Text>
                          </button>
                        );
                      })}
                    </div>
                    {!supported.includes("PRODUCTION_VERIFIED") && (
                      <Text size={100} className={s.muted}>
                        Need Production Verified?{" "}
                        <Link href={officeHref("company", "policies")} onClick={onClose}>
                          Review Company Governance Policies
                        </Link>
                      </Text>
                    )}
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
                        : "Unbound (no repository will be mounted) · Raw data export blocked by default"}
                    </Text>

                    <Text size={200} className={s.muted}>Required checks</Text>
                    <Text size={200}>{TARGET_REQUIRED_CHECKS[effectiveDeliveryTarget]}</Text>

                    <Text size={200} className={s.muted}>Resource ceiling</Text>
                    <Text size={200}>{r?.resourceStrategy ?? "MAX_AUTHORIZED"} (bounded by operator, account &amp; review holds)</Text>

                    <Text size={200} className={s.muted}>Approvals required</Text>
                    <Text size={200}>
                      {effectiveDeliveryTarget === "LOCAL_VERIFIED"
                        ? "Owner acceptance only (zero external writes)"
                        : "Verified feature-branch PRs open automatically unless restricted in Governance policies; production deploys still require owner approval"}
                    </Text>

                    <Text size={200} className={s.muted}>Status</Text>
                    <div>
                      <Badge appearance="tint" color={canTransfer ? "success" : "warning"}>
                        {canTransfer ? "Ready to transfer" : STATUS_LABELS[r?.status ?? "NOT_READY"] ?? "Unavailable"}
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
          <DialogActions fluid>
            <Button appearance="secondary" className={s.touch} disabled={busy} onClick={onClose}>
              {acceptedReq === null ? "Cancel" : "Done (Keep Factory Idle)"}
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
