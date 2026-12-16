// GUIDED SOFTWARE FACTORY ENGINEER SETUP & RECONFIGURATION DIALOG (ADR 0065 §§4, 8, 9, 19):
// Eliminates the setup dead-end by letting the owner configure (POST /api/factory/engineer) or reconfigure
// (PATCH /api/factory/engineer) the single permanent Software Factory Engineer in one clear modal:
//   1. Pick an eligible connected AI subscription / API connection, model, and effort level;
//   2. Choose MAX_AUTHORIZED (default, bounded by operator budget & review holds) vs FIXED resource strategy;
//   3. Inspect the pinned governed Orbit Engine subset digest & grant explicit owner consent.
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
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { ShieldCheckmark16Regular, Sparkle16Regular } from "@fluentui/react-icons";
import {
  FACTORY_DEFAULT_ENGINEER_NAME,
  RUNTIME_LABELS,
  effortLabel,
  type FactoryEngineStatusView,
  type FactoryReadinessView,
  type ResourceStrategy,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { useMemo, useState } from "react";
import { settingsHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { errorText } from "../../services/api";
import { useConnections } from "../connections/AiConnectionsSection";
import { useResourceSummary } from "../resources/ComputeStorageSection";
import { cpuText, sizeText } from "../resources/format";
import { factoryApi } from "./factoryApi";

const useStyles = makeStyles({
  surface: { width: "min(620px, 95vw)", maxWidth: "min(620px, 95vw)" },
  stack: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grid2: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "10px",
    "@media (max-width: 520px)": { gridTemplateColumns: "1fr" },
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "10px 12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, overflowWrap: "anywhere" },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

export interface FactorySetupDialogProps {
  open: boolean;
  readiness: FactoryReadinessView;
  onClose: () => void;
  onSaved: (next: FactoryReadinessView) => void;
}

export function FactorySetupDialog({ open, readiness, onClose, onSaved }: FactorySetupDialogProps) {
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
    (editing || consentGranted);

  const handleSave = async () => {
    if (!selectedConn || !effectiveModelId) return;
    setBusy(true);
    setError(null);
    try {
      const resolvedEffort = efforts.length > 0 && effectiveEffort.trim().length > 0 ? effectiveEffort : null;
      let next: FactoryReadinessView;
      if (editing && readiness.employeeVersion !== null) {
        next = await factoryApi.updateEngineer(readiness.employeeVersion, {
          name: name.trim(),
          runtime: selectedConn.runtime,
          connectionId: selectedConn.id,
          model: effectiveModelId,
          effort: resolvedEffort,
          webSearch,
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

  const budget = resources.data?.budget ?? null;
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
                  ? "Update the single permanent Software Factory Engineer's runtime, model, resource strategy, or Engine consent. Changes take effect on the next attempt boundary."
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
                    <div className={s.row}>
                      <Sparkle16Regular />
                      <Text size={200} weight="semibold">
                        Compute allocation strategy
                      </Text>
                      {budget && (
                        <Badge size="small" appearance="outline">
                          Budget: {cpuText(budget.cpuMillis)} · {sizeText(budget.memoryMiB)} · {sizeText(budget.storageMiB)}
                        </Badge>
                      )}
                    </div>
                    <RadioGroup value={strategy} onChange={(_, d) => setStrategy(d.value as ResourceStrategy)}>
                      <Radio
                        value="MAX_AUTHORIZED"
                        label="Maximum authorized (Recommended) — dynamically uses maximum available account & host budget while preserving review holds and headroom"
                      />
                      <Radio
                        value="FIXED"
                        label="Fixed profile — uses the standard static sandbox profile"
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
                    {eng?.defaults?.autoPushVerifiedFeaturePr && (
                      <Text size={100} style={{ color: tokens.colorNeutralForeground2 }}>
                        Verified feature-branch PRs auto-push &amp; open after Control-Plane PASS (default/protected branches &amp; production stay protected; Chat &amp; other departments unchanged).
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
