// GUIDED SOFTWARE FACTORY ENGINEER SETUP & RECONFIGURATION DIALOG (ADR 0065 §§4, 8, 9, 19):
// Eliminates the setup dead-end by letting the owner configure (POST /api/factory/engineer) or reconfigure
// (PATCH /api/factory/engineer) the single permanent Software Factory Engineer in one clear modal:
//   1. Pick an eligible connected AI subscription / API connection, model, and effort level;
//   2. Pick a capacity-aware Sandbox profile & storage preset (Auto-fit for host, Lightweight, Research, Developer,
//      Build / Test, or expandable Custom limits) with live inline eligibility so default setup never fails with 422;
//   3. Choose MAX_AUTHORIZED (dynamic per-attempt CPU/RAM up to host/account budget) vs FIXED compute strategy;
//   4. Inspect the pinned governed Orbit Engine subset digest & grant explicit owner consent.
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
  Radio,
  RadioGroup,
  Select,
  Spinner,
  Switch,
  Text,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { ChevronDown16Regular, ChevronRight16Regular, ShieldCheckmark16Regular, Sparkle16Regular } from "@fluentui/react-icons";
import {
  DEFAULT_PRESETS,
  FACTORY_DEFAULT_ENGINEER_NAME,
  RUNTIME_LABELS,
  effortLabel,
  fitFactoryResourceProfile,
  presetEligibility,
  type FactoryEngineStatusView,
  type FactoryReadinessView,
  type FactoryResourceFitInput,
  type ResourcePreset,
  type ResourceProfile,
  type ResourceStrategy,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { useMemo, useState } from "react";
import { settingsHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { errorText } from "../../services/api";
import { useConnections } from "../connections/AiConnectionsSection";
import { useResourceSummary } from "../resources/ComputeStorageSection";
import { cpuText, sizeText } from "../resources/format";
import { ResourceFields, resourceProblems, storageProblem } from "./ResourceFields";
import { factoryApi } from "./factoryApi";

const LIGHTWEIGHT_FALLBACK: ResourceProfile = (DEFAULT_PRESETS.find((p) => p.id === "lightweight") ?? DEFAULT_PRESETS[0])!.profile;

const sameProfile = (a: ResourceProfile | null | undefined, b: ResourceProfile | null | undefined): boolean =>
  Boolean(
    a &&
      b &&
      a.cpuMillis === b.cpuMillis &&
      a.memoryMiB === b.memoryMiB &&
      a.deskStorageMiB === b.deskStorageMiB &&
      a.scratchStorageMiB === b.scratchStorageMiB &&
      a.cacheStorageMiB === b.cacheStorageMiB &&
      a.pidsLimit === b.pidsLimit &&
      a.timeoutMinutes === b.timeoutMinutes,
  );

const useStyles = makeStyles({
  surface: { width: "min(680px, 95vw)", maxWidth: "min(680px, 95vw)" },
  stack: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  rowBetween: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grid2: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "10px",
    "@media (max-width: 520px)": { gridTemplateColumns: "1fr" },
  },
  presetGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "8px",
    "@media (max-width: 560px)": { gridTemplateColumns: "1fr" },
  },
  presetCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: "4px",
    textAlign: "left",
    padding: "9px 11px",
    minHeight: "44px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: "2px" },
  },
  presetSelected: {
    ...shorthands.borderColor(tokens.colorBrandStroke1),
    backgroundColor: tokens.colorSubtleBackgroundSelected,
  },
  presetDisabled: {
    opacity: 0.62,
    cursor: "not-allowed",
    backgroundColor: tokens.colorNeutralBackground3,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "10px 12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  customPanel: {
    paddingTop: "8px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, overflowWrap: "anywhere" },
  num: { fontVariantNumeric: "tabular-nums" },
  muted: { color: tokens.colorNeutralForeground3 },
  warnText: { color: tokens.colorPaletteDarkOrangeForeground1 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

export interface FactorySetupDialogProps {
  open: boolean;
  readiness: FactoryReadinessView;
  onClose: () => void;
  onSaved: (next: FactoryReadinessView) => void;
}

export function FactorySetupDialog({ open, readiness, onClose, onSaved }: FactorySetupDialogProps) {
  const { t } = useI18n();
  const s = useStyles();
  const editing = readiness.employeeId !== null;
  const connections = useConnections();
  const resources = useResourceSummary();
  const engine = useResource<FactoryEngineStatusView | null>(open ? (signal) => factoryApi.engineStatusOptional(signal) : null, [open]);

  const eligible = useMemo<RuntimeConnection[]>(
    () => (connections.data?.connections ?? []).filter((c) => c.auth === "connected" && c.uses.employee.ready && c.catalog.models.length > 0),
    [connections.data],
  );

  const [name, setName] = useState(readiness.employeeName ?? FACTORY_DEFAULT_ENGINEER_NAME);
  const [connectionId, setConnectionId] = useState(readiness.connectionId ?? "");
  const [model, setModel] = useState(readiness.model ?? "");
  const [effort, setEffort] = useState<string>(readiness.effort ?? "");
  const [webSearch, setWebSearch] = useState(false);
  const [strategy, setStrategy] = useState<ResourceStrategy>(readiness.resourceStrategy ?? "MAX_AUTHORIZED");
  const [selectedProfile, setSelectedProfile] = useState<ResourceProfile | null>(editing ? (readiness.resources ?? null) : null);
  const [showCustomResources, setShowCustomResources] = useState(false);
  const [consentGranted, setConsentGranted] = useState(editing ? readiness.consentGranted : true);
  const [skipProbation, setSkipProbation] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedConn = eligible.find((c) => c.id === connectionId) ?? eligible.find((c) => c.isDefault) ?? eligible[0] ?? null;
  const models = selectedConn?.catalog.models ?? [];
  const selectedModel = models.find((m) => m.id === model) ?? models.find((m) => m.id === selectedConn?.catalog.recommended) ?? models[0] ?? null;
  const efforts = selectedModel?.efforts ?? [];
  const effectiveConnectionId = selectedConn?.id ?? "";
  const effectiveModelId = selectedModel?.id ?? "";
  const effectiveEffort = efforts.length === 0 ? "" : efforts.includes(effort) ? effort : efforts.includes("medium") ? "medium" : (efforts[0] ?? "");

  // Defensive guard so partial mocks or loading states never crash.
  const summary =
    resources.data &&
    typeof resources.data === "object" &&
    resources.data.budget &&
    resources.data.budget.perEmployee &&
    resources.data.storage &&
    resources.data.capacity
      ? resources.data
      : null;
  const budget = summary?.budget ?? null;
  const alreadyCommittedMiB =
    editing && readiness.resources ? readiness.resources.deskStorageMiB + readiness.resources.cacheStorageMiB : 0;

  const fitInput = useMemo<FactoryResourceFitInput | null>(() => {
    if (!summary) return null;
    const overhead = selectedConn ? summary.modelPlane.find((m) => m.runtime === selectedConn.runtime) : undefined;
    const cpuRoomMillis = overhead
      ? Math.max(0, Math.min(summary.budget.cpuMillis, summary.capacity.usable.cpuMillis) - overhead.cpuMillis)
      : undefined;
    const memoryRoomMiB = overhead
      ? Math.max(0, Math.min(summary.budget.memoryMiB, summary.capacity.usable.memoryMiB) - overhead.memoryMiB)
      : undefined;
    return {
      perEmployee: summary.budget.perEmployee,
      storageBudgetMiB: summary.budget.storageMiB,
      committedStorageMiB: summary.storage.committedMiB,
      alreadyCommittedMiB,
      cpuRoomMillis,
      memoryRoomMiB,
    };
  }, [summary, selectedConn, alreadyCommittedMiB]);

  const hostFit = useMemo(() => (fitInput ? fitFactoryResourceProfile(fitInput) : null), [fitInput]);
  const showAutoFitCard = Boolean(hostFit && !hostFit.isFullDeveloper && !hostFit.isLightweightOrSmaller && hostFit.fits);

  const presetCards = useMemo(() => {
    return DEFAULT_PRESETS.map((preset) => {
      const check = fitInput ? presetEligibility(preset.profile, fitInput) : { fits: true, reason: null, profile: preset.profile };
      const recommended =
        (hostFit?.isFullDeveloper === true && preset.id === "developer") ||
        ((hostFit === null || hostFit.isLightweightOrSmaller) && preset.id === "lightweight" && check.fits);
      return { preset, check, recommended };
    });
  }, [fitInput, hostFit]);

  const eligiblePresetsForFields = useMemo<ResourcePreset[]>(
    () => presetCards.filter((c) => c.check.fits).map((c) => ({ ...c.preset, profile: c.check.profile })),
    [presetCards],
  );

  const effectiveResources: ResourceProfile = selectedProfile ?? hostFit?.profile ?? LIGHTWEIGHT_FALLBACK;
  const isAutoFitSelected = showAutoFitCard && hostFit !== null && sameProfile(effectiveResources, hostFit.profile);

  const inlineResourceErrors = useMemo(() => {
    if (!summary) return [];
    const errs = [...resourceProblems(effectiveResources, summary.budget.perEmployee)];
    const stErr = storageProblem(effectiveResources, summary, alreadyCommittedMiB);
    if (stErr !== null) errs.push(stErr);
    const committedAfter = Math.max(0, summary.storage.committedMiB - alreadyCommittedMiB) + effectiveResources.deskStorageMiB + effectiveResources.cacheStorageMiB;
    if (stErr === null && committedAfter + effectiveResources.scratchStorageMiB > summary.budget.storageMiB) {
      errs.push(
        `Committed storage (${sizeText(committedAfter)}) plus per-run scratch (${sizeText(effectiveResources.scratchStorageMiB)}) exceeds the account storage budget (${sizeText(summary.budget.storageMiB)}), so runs could not be admitted.`,
      );
    }
    return errs;
  }, [summary, effectiveResources, alreadyCommittedMiB]);

  const remainingStorageMiB = summary
    ? Math.max(0, summary.budget.storageMiB - Math.max(0, summary.storage.committedMiB - alreadyCommittedMiB))
    : null;
  const committedNeedMiB = effectiveResources.deskStorageMiB + effectiveResources.cacheStorageMiB;
  const headroomAfterRunMiB =
    remainingStorageMiB !== null ? remainingStorageMiB - committedNeedMiB - effectiveResources.scratchStorageMiB : null;
  const hasCappedPresets = presetCards.some((c) => !c.check.fits);

  const handleConnectionChange = (nextId: string) => {
    setConnectionId(nextId);
    const conn = eligible.find((c) => c.id === nextId);
    if (!conn) return;
    const nextModel = conn.catalog.models.find((m) => m.id === conn.catalog.recommended) ?? conn.catalog.models[0];
    if (nextModel) {
      setModel(nextModel.id);
      setEffort(nextModel.efforts.includes("medium") ? "medium" : (nextModel.efforts[0] ?? ""));
    }
  };

  const handleModelChange = (nextModelId: string) => {
    setModel(nextModelId);
    const opt = selectedConn?.catalog.models.find((m) => m.id === nextModelId);
    if (!opt) return;
    if (opt.efforts.length === 0) {
      setEffort("");
    } else if (!opt.efforts.includes(effort)) {
      setEffort(opt.efforts.includes("medium") ? "medium" : (opt.efforts[0] ?? ""));
    }
  };

  const canSubmit =
    !busy &&
    selectedConn !== null &&
    name.trim().length >= 2 &&
    effectiveModelId.trim().length > 0 &&
    inlineResourceErrors.length === 0 &&
    (editing || consentGranted);

  const handleSave = async () => {
    if (!selectedConn || !effectiveModelId) return;
    setBusy(true);
    setError(null);
    try {
      const resolvedEffort = efforts.length > 0 && effectiveEffort.trim().length > 0 ? effectiveEffort : null;
      const shouldSendResources = summary !== null || selectedProfile !== null;
      const resourcesChanged = editing && selectedProfile !== null && !sameProfile(selectedProfile, readiness.resources);
      let next: FactoryReadinessView;
      if (editing && readiness.employeeVersion !== null) {
        next = await factoryApi.updateEngineer(readiness.employeeVersion, {
          name: name.trim(),
          runtime: selectedConn.runtime,
          connectionId: selectedConn.id,
          model: effectiveModelId,
          effort: resolvedEffort,
          webSearch,
          ...(resourcesChanged ? { resources: effectiveResources } : {}),
          resourceStrategy: strategy,
          note: "Updated Software Factory Engineer configuration from Office.",
        });
        if (engine.data?.installed && engine.data.digest && consentGranted !== engine.data.consent.approved) {
          await factoryApi.setEngineConsent({
            digest: engine.data.digest,
            approved: consentGranted,
            reason: consentGranted
              ? "Owner approved governed Orbit Engine subset digest."
              : "Owner revoked governed Orbit Engine subset consent.",
          });
        }
      } else {
        next = await factoryApi.setupEngineer({
          name: name.trim(),
          runtime: selectedConn.runtime,
          connectionId: selectedConn.id,
          model: effectiveModelId,
          effort: resolvedEffort,
          webSearch,
          ...(shouldSendResources ? { resources: effectiveResources } : {}),
          resourceStrategy: strategy,
          consentGranted,
          skipProbation,
          skipReason: skipProbation ? "Owner-configured permanent Software Factory Engineer." : "",
        });
      }
      onSaved(next);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const eng = engine.data;

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface className={`${s.surface} orbit-touch`}>
        <DialogBody>
          <DialogTitle>
            {editing ? "Configure Software Factory Engineer" : "Set up Software Factory Engineer"}
          </DialogTitle>
          <DialogContent>
            <div className={s.stack}>
              <Text size={200} className={s.muted}>
                {editing
                  ? "Update the single permanent Software Factory Engineer's runtime, model, sandbox storage profile, compute strategy, or Engine consent. Changes take effect on the next attempt boundary."
                  : "Configure the single permanent engineer for the built-in Software Factory department (0 assistants, isolated personal sandbox, explicit owner-authorized transfers only)."}
              </Text>

              {error !== null && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}

              {connections.data === null ? (
                <Spinner size="tiny" label="Checking connected AI providers…" />
              ) : eligible.length === 0 ? (
                <MessageBar intent="warning">
                  <MessageBarBody>
                    No connected AI provider is currently eligible to run AI employees. Connect Claude Code, OpenAI Codex, or Google Antigravity and let it load its model catalog first.{" "}
                    <Link href={settingsHref("ai-connections")} onClick={onClose}>
                      Open Settings → AI Connections
                    </Link>
                  </MessageBarBody>
                </MessageBar>
              ) : (
                <>
                  <Field label="Engineer display name" required>
                    <Input value={name} maxLength={80} onChange={(_, d) => setName(d.value)} placeholder={FACTORY_DEFAULT_ENGINEER_NAME} />
                  </Field>

                  <Field label="AI connection" required hint="Only verified connections marked usable for AI employees appear here.">
                    <Select value={effectiveConnectionId} onChange={(_, d) => handleConnectionChange(d.value)}>
                      {eligible.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label} ({RUNTIME_LABELS[c.runtime]}{c.isDefault ? " · default" : ""})
                        </option>
                      ))}
                    </Select>
                  </Field>

                  <div className={s.grid2}>
                    <Field label="Model" required>
                      <Select value={effectiveModelId} onChange={(_, d) => handleModelChange(d.value)}>
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </Select>
                    </Field>

                    <Field label="Reasoning effort">
                      {efforts.length === 0 ? (
                        <Input value="Managed by model" readOnly disabled />
                      ) : (
                        <Select value={effectiveEffort} onChange={(_, d) => setEffort(d.value)}>
                          {efforts.map((ef) => (
                            <option key={ef} value={ef}>
                              {effortLabel(ef)}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  </div>

                  <div className={s.card}>
                    <div className={s.rowBetween}>
                      <div className={s.row}>
                        <Text size={200} weight="semibold">
                          Sandbox profile &amp; storage
                        </Text>
                        {budget && remainingStorageMiB !== null && (
                          <Badge size="small" appearance="outline" className={s.num}>
                            Available: {sizeText(remainingStorageMiB)} · Max/employee: {sizeText(budget.perEmployee.deskStorageMiB)} desk
                          </Badge>
                        )}
                      </div>
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={showCustomResources ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                        onClick={() => setShowCustomResources((v) => !v)}
                      >
                        {showCustomResources ? "Hide custom limits" : "Customize storage & limits"}
                      </Button>
                    </div>

                    <div className={s.presetGrid} role="radiogroup" aria-label="Sandbox profile and storage">
                      {showAutoFitCard && hostFit !== null && (
                        <button
                          type="button"
                          role="radio"
                          aria-checked={isAutoFitSelected}
                          className={mergeClasses(s.presetCard, isAutoFitSelected && s.presetSelected)}
                          onClick={() => setSelectedProfile(hostFit.profile)}
                        >
                          <div className={s.row}>
                            <Text size={200} weight="semibold">
                              Auto-fit for host
                            </Text>
                            <Badge size="small" appearance="tint" color="success">
                              Recommended
                            </Badge>
                          </div>
                          <Text size={100} className={mergeClasses(s.muted, s.num)}>
                            {sizeText(hostFit.profile.deskStorageMiB)} desk · {sizeText(hostFit.profile.scratchStorageMiB)} scratch · {sizeText(hostFit.profile.cacheStorageMiB)} cache
                          </Text>
                          <Text size={100} className={s.muted}>
                            Sized to this host&apos;s storage limit with headroom left for builds and other employees.
                          </Text>
                        </button>
                      )}

                      {presetCards.map(({ preset, check, recommended }) => {
                        const selected = !isAutoFitSelected && effectiveResources.presetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            disabled={!check.fits}
                            className={mergeClasses(
                              s.presetCard,
                              selected && s.presetSelected,
                              !check.fits && s.presetDisabled,
                            )}
                            onClick={() => check.fits && setSelectedProfile({ ...check.profile, presetId: preset.id })}
                          >
                            <div className={s.row}>
                              <Text size={200} weight="semibold">
                                {preset.name}
                              </Text>
                              {recommended && (
                                <Badge size="small" appearance="tint" color="success">
                                  Recommended
                                </Badge>
                              )}
                              {!check.fits && (
                                <Badge size="small" appearance="tint" color="subtle">
                                  Exceeds host limit
                                </Badge>
                              )}
                            </div>
                            <Text size={100} className={mergeClasses(s.muted, s.num)}>
                              {cpuText(check.profile.cpuMillis)} · {sizeText(check.profile.memoryMiB)} · {sizeText(check.profile.deskStorageMiB)} desk · {sizeText(check.profile.scratchStorageMiB)} scratch
                            </Text>
                            <Text size={100} className={check.fits ? s.muted : s.warnText}>
                              {check.fits ? preset.description : check.reason}
                            </Text>
                          </button>
                        );
                      })}
                    </div>

                    {summary && headroomAfterRunMiB !== null && (
                      <Text size={100} className={mergeClasses(s.muted, s.num)}>
                        Committed: {sizeText(committedNeedMiB)} / {sizeText(summary.budget.storageMiB)} · Scratch per run: {sizeText(effectiveResources.scratchStorageMiB)} · Headroom after run: {sizeText(Math.max(0, headroomAfterRunMiB))}
                      </Text>
                    )}

                    {inlineResourceErrors.length > 0 && (
                      <MessageBar intent="error">
                        <MessageBarBody>{inlineResourceErrors.join(" ")}</MessageBarBody>
                      </MessageBar>
                    )}

                    {hasCappedPresets && inlineResourceErrors.length === 0 && budget && (
                      <Text size={100} className={s.muted}>
                        Larger profiles need more workforce storage (current per-employee desk limit: {sizeText(budget.perEmployee.deskStorageMiB)}). Expand the pool or adjust account limits in{" "}
                        <Link href="#/office/company/resources" onClick={onClose}>
                          Resources
                        </Link>{" "}
                        to unlock them.
                      </Text>
                    )}

                    {showCustomResources && (
                      <div className={s.customPanel}>
                        <ResourceFields
                          value={effectiveResources}
                          onChange={(next) => setSelectedProfile(next)}
                          presets={eligiblePresetsForFields}
                          summary={summary}
                          runtime={selectedConn?.runtime ?? null}
                          committed={alreadyCommittedMiB}
                        />
                      </div>
                    )}
                  </div>

                  <div className={s.card}>
                    <div className={s.row}>
                      <Sparkle16Regular />
                      <Text size={200} weight="semibold">
                        Compute allocation strategy
                      </Text>
                      {budget && (
                        <Badge size="small" appearance="outline" className={s.num}>
                          Compute budget: {cpuText(budget.cpuMillis)} · {sizeText(budget.memoryMiB)}
                        </Badge>
                      )}
                    </div>
                    <RadioGroup value={strategy} onChange={(_, d) => setStrategy(d.value as ResourceStrategy)}>
                      <Radio
                        value="MAX_AUTHORIZED"
                        label="Maximum authorized (Recommended) — dynamically scales CPU & RAM up to the available account & host budget per run while preserving review holds and headroom (storage stays at your chosen profile above)"
                      />
                      <Radio
                        value="FIXED"
                        label={`Fixed profile — pins CPU & RAM strictly to the sandbox profile above (${cpuText(effectiveResources.cpuMillis)} · ${sizeText(effectiveResources.memoryMiB)})`}
                      />
                    </RadioGroup>
                  </div>

                  <div className={s.card}>
                    <div className={s.row}>
                      <ShieldCheckmark16Regular />
                      <Text size={200} weight="semibold">
                        Software Factory Orbit Plugin (Default Full Access)
                      </Text>
                      {eng?.installed ? (
                        <Badge size="small" appearance="tint" color={eng.manifestValid ? "success" : "warning"}>
                          v{eng.version ?? "unknown"} · {eng.defaults?.fullOrbitPluginAccess ? "Full access (auto-approved)" : eng.hooksExcluded ? "hooks excluded" : "check manifest"}
                        </Badge>
                      ) : (
                        <Badge size="small" appearance="tint" color="subtle">
                          Verified at runtime
                        </Badge>
                      )}
                    </div>
                    {eng?.digest && (
                      <Text size={100} className={s.mono}>
                        Pinned digest: {eng.digest.slice(0, 24)}… ({eng.cliScripts?.length ?? 0} CLIs · {eng.skills?.length ?? 0} skills · {eng.agents?.length ?? 0} agents)
                      </Text>
                    )}
                    {eng?.defaults && (
                      <Text size={100} style={{ color: tokens.colorNeutralForeground2 }}>
                        {t(eng.defaults.automaticPullRequests ? "factory.automatic.on" : "factory.automatic.off")}. {t(eng.defaults.automaticPullRequests ? "factory.automatic.on.why" : "factory.automatic.off.why")}
                      </Text>
                    )}
                    <Checkbox
                      checked={consentGranted}
                      onChange={(_, d) => setConsentGranted(d.checked === true)}
                      label="Confirm Software Factory Engineer configuration with pre-approved Orbit Plugin access under Orbit Governance."
                    />
                  </div>

                  <div className={s.row}>
                    <Switch checked={webSearch} onChange={(_, d) => setWebSearch(d.checked)} label="Allow provider web search" />
                    {!editing && (
                      <Switch checked={skipProbation} onChange={(_, d) => setSkipProbation(d.checked)} label="Skip probation (ready immediately after sandbox boots)" />
                    )}
                  </div>
                </>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" className={s.touch} disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              appearance="primary"
              className={s.touch}
              icon={busy ? <Spinner size="extra-tiny" /> : undefined}
              disabled={!canSubmit}
              onClick={() => void handleSave()}
            >
              {busy ? "Saving…" : editing ? "Save Configuration" : "Set up Engineer"}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
