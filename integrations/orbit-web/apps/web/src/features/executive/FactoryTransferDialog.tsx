// TWO-STEP REQUIREMENT ACCEPTANCE & SOFTWARE FACTORY TRANSFER PREVIEW DIALOG (ADR 0065 §§19.2–19.3):
// Enforces the strict separation between:
//   Step 1: Drafting & explicitly accepting an immutable requirement revision (ZERO Factory missions created!)
//   Step 2: Previewing & explicitly authorizing transfer to the Software Factory Engineer with exact revision,
//           SHA-256 digest, project binding, data export policy, server-supported delivery target cards, exclusions,
//           required checks, resource ceilings, risks, and expected assignee slot revision.
// (0.9.0) What was drafted is kept as soon as it was: a step that is refused after it goes on with that requirement, and
// never drafts a second one. It can be left as a draft and gone on with later (`drafted`), and said in other words, which is
// a new revision and a draft again. A thing of Orbit Today drafts it by its own command, which keeps which thing it came
// from (`draftWith`).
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
  FactoryEngineStatusView,
  FactoryReadinessView,
  FactoryRequirementRevisionView,
  FactoryRequirementView,
  FactoryTargetClosedBy,
  FactoryTransferRequest,
  FactoryTransferResult,
  ProjectBindingView,
} from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useOnce } from "../../hooks/useOnce";
import { useResource } from "../../hooks/useResource";
import { useI18n, type I18nContextValue } from "../../i18n";
import { errorText } from "../../services/api";
import {
  ALL_DELIVERY_TARGETS,
  DELIVERY_TARGET_DESCRIPTIONS,
  DELIVERY_TARGET_SHORT,
  STATUS_LABELS,
  eitherTarget,
  factoryApi,
  type DraftFactoryRequirementInput,
} from "../office/factoryApi";
import { useStepped } from "../today/keyboard";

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
  closed: { display: "block", marginTop: "6px", marginBottom: 0 },
  touch: { whiteSpace: "nowrap", "@media (pointer: coarse)": { minHeight: "44px" } },
  title: { ":focus-visible": { outlineStyle: "none" } },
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
  // (0.9.0) One that was drafted before, to go on with where it stands.
  drafted?: FactoryRequirementView | null;
  // (0.9.0) How it is drafted (absent: as a requirement of its own), under the key of the one time that is meant.
  draftWith?: (body: DraftFactoryRequirementInput, key: string) => Promise<FactoryRequirementView>;
  onTransferred?: (result: FactoryTransferResult) => void;
}

const linesOf = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

// What a revision says, as a new one of the same requirement would say it: also what this dialog has no field for.
const saidIn = (r: FactoryRequirementRevisionView): Required<DraftFactoryRequirementInput> => ({
  sourceKind: r.sourceKind,
  conversationId: r.conversationId,
  proposalId: r.proposalId,
  sourceMissionIds: r.sourceMissionIds,
  sourceRecordIds: r.sourceRecordIds,
  handoffHashes: r.handoffHashes,
  fileHashes: r.fileHashes,
  objective: r.objective,
  functionalRequirements: r.functionalRequirements,
  nonFunctionalRequirements: r.nonFunctionalRequirements,
  acceptanceCriteria: r.acceptanceCriteria,
  constraints: r.constraints,
  exclusions: r.exclusions,
  risks: r.risks,
  deliverables: r.deliverables,
  projectBindingId: r.projectBindingId,
});

// What of the work waits for its owner. (`installationLets`: whether this installation lets a project's verified pull request go
// without them; null: not known.)
function approvalsText(target: DeliveryTarget, project: ProjectBindingView | null, installationLets: boolean | null, t: I18nContextValue["t"]): string {
  if (target === "LOCAL_VERIFIED") return t("factory.transfer.pulls.none");
  const asked = project === null || !project.config.automaticPullRequests || installationLets === false;
  const pulls = asked ? t("factory.transfer.pulls.asks") : t(installationLets === null ? "factory.transfer.pulls.unknown" : "factory.transfer.pulls.automatic", { project: project.name });
  return target === "PR_VERIFIED" ? pulls : `${pulls} ${t("factory.transfer.pulls.releases")}`;
}

// Which checks at its provider have to pass before its result can be accepted: the project names them. (null: the target asks
// for none there.)
function checksText(target: DeliveryTarget, project: ProjectBindingView | null, t: I18nContextValue["t"]): string | null {
  if (target === "LOCAL_VERIFIED" || project === null) return null;
  const { requiredWorkflows, allowedRepositoryIds } = project.config;
  if (requiredWorkflows.length === 0) return t("factory.transfer.checks.none", { project: project.name });
  const without = allowedRepositoryIds.filter((id) => !requiredWorkflows.some((w) => w.repositoryId === id)).length;
  const checks = [...new Set(requiredWorkflows.map((w) => w.name))].join(", ");
  return without === 0 ? t("factory.transfer.checks.named", { checks }) : t("factory.transfer.checks.some", { checks, n: without, project: project.name });
}

// The targets no work can be brought to now, by what keeps them closed.
function closedTo(r: FactoryReadinessView | null): { by: FactoryTargetClosedBy; targets: DeliveryTarget[] }[] {
  const closed = r?.closedTargets ?? [];
  return [...new Set(closed.map((c) => c.by))].map((by) => ({ by, targets: closed.filter((c) => c.by === by).map((c) => c.target) }));
}

// The criteria as lines; one that says what it said before keeps its id.
function criteriaOf(text: string, before: readonly { id: string; description: string }[]): { id: string; description: string }[] {
  const lines = linesOf(text);
  if (lines.length === 0) return [{ id: "AC-1", description: "Verified" }];
  const kept = lines.map((description) => before.find((c) => c.description === description));
  let next = before.length;
  return lines.map((description, i) => kept[i] ?? { id: `AC-${(next += 1)}`, description });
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
  drafted = null,
  draftWith,
  onTransferred,
}: FactoryTransferDialogProps) {
  const { t: tr } = useI18n();
  const s = useStyles();
  const once = useOnce();
  const before = drafted?.current ?? null;
  const [objective, setObjective] = useState(before?.objective ?? initialObjective);
  const [criteriaText, setCriteriaText] = useState(before?.acceptanceCriteria.map((c) => c.description).join("\n") ?? initialCriteria);
  const [exclusionsText, setExclusionsText] = useState(before?.exclusions.join("\n") ?? "No unapproved external writes or schema mutations");
  const [risksText, setRisksText] = useState(before?.risks.join("\n") ?? "Verify candidate tree and data freshness before delivery");
  const [bindingId, setBindingId] = useState<string>(before?.projectBindingId ?? "");
  const [bindingTouched, setBindingTouched] = useState(before !== null);
  const [includeCitedRecords, setIncludeCitedRecords] = useState(true);
  const [deliveryTarget, setDeliveryTarget] = useState<DeliveryTarget>("LOCAL_VERIFIED");
  const [targetTouched, setTargetTouched] = useState(false);
  const [note, setNote] = useState("");
  // The requirement as far as it got: drafted, or accepted; and whether an accepted one is being said in other words.
  const [requirement, setRequirement] = useState<FactoryRequirementView | null>(drafted);
  const [changing, setChanging] = useState(false);
  const acceptedReq = requirement?.state === "accepted" && !changing ? requirement : null;
  // Each step begins with its heading: what accepted a requirement is never what the next press transfers it with.
  const top = useStepped<HTMLHeadingElement>(acceptedReq === null ? "accept" : "transfer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readiness = useResource<FactoryReadinessView | null>(open ? (signal) => factoryApi.readinessOptional(signal) : null, [open]);
  const bindings = useResource<ProjectBindingView[]>(open ? (signal) => factoryApi.bindings(signal) : null, [open]);
  const engine = useResource<FactoryEngineStatusView | null>(open ? (signal) => factoryApi.engineStatusOptional(signal) : null, [open]);

  const r = readiness.data;
  const supported = r?.supportedTargets ?? ["LOCAL_VERIFIED"];
  const closed = closedTo(r);
  const bindingList = bindings.data ?? [];
  const effectiveBindingId = bindingTouched ? bindingId : bindingId !== "" ? bindingId : bindingList.length === 1 ? (bindingList[0]?.id ?? "") : "";
  const selectedBinding = bindingList.find((b) => b.id === effectiveBindingId) ?? null;
  const effectiveDeliveryTarget: DeliveryTarget = targetTouched
    ? deliveryTarget
    : selectedBinding !== null && supported.includes("PR_VERIFIED")
      ? "PR_VERIFIED"
      : deliveryTarget;
  // What goes to a repository's provider needs the project that says where to, and what has to pass there.
  const unbound = effectiveDeliveryTarget !== "LOCAL_VERIFIED" && selectedBinding === null;
  const canTransfer =
    !unbound &&
    r !== null &&
    r.status === "READY" &&
    !r.suspended &&
    r.departmentId !== null &&
    r.employeeId !== null &&
    r.appointmentId !== null &&
    r.slotRevision !== null &&
    supported.includes(effectiveDeliveryTarget);

  // The requirement with what the dialog says now: drafted, or -- once there is one -- a new revision of it, when it says
  // something else. As soon as there is one it is the one the dialog goes on with, whatever comes after.
  const saved = async (): Promise<FactoryRequirementView> => {
    const words = { objective: objective.trim(), exclusions: linesOf(exclusionsText), risks: linesOf(risksText), projectBindingId: effectiveBindingId === "" ? null : effectiveBindingId };
    if (requirement !== null) {
      const now = saidIn(requirement.current);
      const next = { ...now, ...words, acceptanceCriteria: criteriaOf(criteriaText, now.acceptanceCriteria) };
      if (JSON.stringify(next) === JSON.stringify(now)) return requirement;
      const revised = await factoryApi.reviseRequirement(requirement.id, requirement.version, next);
      setRequirement(revised);
      return revised;
    }
    const body: DraftFactoryRequirementInput = {
      sourceKind: conversationId ? "ceo_research" : "direct",
      conversationId,
      sourceMissionIds,
      sourceRecordIds: includeCitedRecords ? sourceRecordIds : [],
      ...words,
      acceptanceCriteria: criteriaOf(criteriaText, []),
      deliverables: [{ name: "delivery-report.md", required: true }],
    };
    const kept = draftWith === undefined ? await factoryApi.draftRequirement(body) : await once(body, (key) => draftWith(body, key));
    setRequirement(kept);
    return kept;
  };

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = () =>
    run(async () => {
      await saved();
      onClose();
    });

  const handleAcceptRequirement = () =>
    run(async () => {
      const kept = await saved();
      if (kept.state !== "accepted") {
        setRequirement(
          await factoryApi.acceptRequirement(kept.id, kept.version, {
            revisionId: kept.revisionId,
            digest: kept.digest,
            note: note.trim() || "Accepted business requirement for Software Factory review",
          }),
        );
      }
      setChanging(false);
    });

  const handleConfirmTransfer = async () => {
    if (!acceptedReq || !canTransfer || !r) return;
    await run(async () => {
      const body: FactoryTransferRequest = {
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
      };
      const result = await once(body, (key) => factoryApi.transferRequirement(acceptedReq.id, acceptedReq.version, key, body));
      onTransferred?.(result);
      onClose();
    });
  };

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface className={`${s.surface} orbit-touch`}>
        <DialogBody>
          <DialogTitle ref={top} tabIndex={-1} className={s.title}>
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
                  <Field label="Risks (one per line)">
                    <Textarea value={risksText} onChange={(_, d) => setRisksText(d.value)} rows={2} />
                  </Field>
                  <Field
                    label="Project binding (optional)"
                    hint={`Attaches the bound repositories to the Software Factory workspace and enforces allowed branches, environments, and data-export rules. ${tr("factory.transfer.projectHint")}`}
                    validationState={bindings.error === null ? "none" : "warning"}
                    validationMessage={bindings.error === null ? undefined : tr("factory.transfer.unread", { error: bindings.error })}
                  >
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

                  <Field label="Delivery target">
                    <div className={s.targetGrid} role="radiogroup" aria-label="Delivery target">
                      {ALL_DELIVERY_TARGETS.map((t) => {
                        const enabled = supported.includes(t);
                        const selected = effectiveDeliveryTarget === t;
                        const by = closed.find((c) => c.targets.includes(t))?.by ?? null;
                        const why = by === null ? null : tr(`factory.transfer.closed.${by}`);
                        return (
                          <button
                            key={t}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            aria-label={`${DELIVERY_TARGET_SHORT[t]} (${t})${why === null ? "" : ` — ${why}`}`}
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
                              {why !== null ? (
                                <Badge size="small" appearance="tint" color="subtle" icon={<LockClosed16Regular />}>
                                  {why}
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
                    {closed.map(({ by, targets }) => (
                      <Text key={by} as="p" size={200} className={mergeClasses(s.muted, s.closed)}>
                        {tr(`factory.transfer.closed.${by}.why`, { targets: eitherTarget(targets) })}{" "}
                        {by === "policy" && (
                          <Link inline href={officeHref("company", "policies")} onClick={onClose}>
                            {tr("factory.transfer.closed.policies")}
                          </Link>
                        )}
                      </Text>
                    ))}
                  </Field>

                  {unbound && !bindings.loading && (
                    <MessageBar intent="warning">
                      <MessageBarBody>
                        {bindings.data === null ? tr("factory.transfer.unread", { error: bindings.error ?? "" }) : tr("factory.transfer.needsProject", { target: DELIVERY_TARGET_SHORT[effectiveDeliveryTarget] })}{" "}
                        {bindings.data !== null && (
                          <Link inline href={officeHref("company", "integrations")} onClick={onClose}>
                            {tr("factory.transfer.projects")}
                          </Link>
                        )}
                      </MessageBarBody>
                    </MessageBar>
                  )}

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
                    <Text size={200}>{[TARGET_REQUIRED_CHECKS[effectiveDeliveryTarget], checksText(effectiveDeliveryTarget, selectedBinding, tr)].filter((x) => x !== null).join(". ")}</Text>

                    <Text size={200} className={s.muted}>Resource ceiling</Text>
                    <Text size={200}>{r?.resourceStrategy ?? "MAX_AUTHORIZED"} (bounded by operator, account &amp; review holds)</Text>

                    <Text size={200} className={s.muted}>Approvals required</Text>
                    <Text size={200}>{approvalsText(effectiveDeliveryTarget, selectedBinding, engine.data?.defaults?.automaticPullRequests ?? null, tr)}</Text>

                    <Text size={200} className={s.muted}>Status</Text>
                    <div>
                      <Badge appearance="tint" color={canTransfer ? "success" : "warning"}>
                        {canTransfer ? "Ready to transfer" : unbound ? tr("factory.transfer.needsProject.short") : (STATUS_LABELS[r?.status ?? "NOT_READY"] ?? "Unavailable")}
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
            <Button appearance="secondary" className={s.touch} disabledFocusable={busy} onClick={onClose}>
              {acceptedReq === null ? "Cancel" : "Done (Keep Factory Idle)"}
            </Button>
            {acceptedReq !== null && (
              <Button appearance="secondary" className={s.touch} disabledFocusable={busy} onClick={() => setChanging(true)}>
                {tr("executive.transfer.change")}
              </Button>
            )}
            {acceptedReq === null && draftWith !== undefined && (
              <Button appearance="secondary" className={s.touch} disabledFocusable={busy || objective.trim().length < 3} onClick={() => void handleSaveDraft()}>
                {tr("executive.transfer.saveDraft")}
              </Button>
            )}
            {acceptedReq === null ? (
              <Button key="accept" appearance="primary" className={s.touch} disabledFocusable={busy || objective.trim().length < 3} onClick={() => void handleAcceptRequirement()}>
                Accept Requirement
              </Button>
            ) : (
              <Button key="transfer" appearance="primary" className={s.touch} disabledFocusable={busy || !canTransfer} onClick={() => void handleConfirmTransfer()}>
                Confirm Transfer to Software Factory
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
