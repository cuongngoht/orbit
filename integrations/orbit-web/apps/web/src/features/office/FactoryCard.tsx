// BUILT-IN SOFTWARE FACTORY OFFICE CARD (ADR 0065 §19.1):
// Displays actual headcount (0/1 or 1/1), human-readable status & actionable setup remedies, runtime,
// MAX_AUTHORIZED/effective capacity, active order, queue depth, supported delivery targets, operational
// measurements (with honest UNKNOWN subscription spend), and owner controls (Setup / Configure / New Work Order / Suspend / Resume).
import { Badge, Button, Link, MessageBar, MessageBarActions, MessageBarBody, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { Add16Regular, ArrowRight16Regular, DismissCircle16Regular, Pause16Regular, Play16Regular, Settings16Regular, ShieldCheckmark16Regular, Wrench16Regular } from "@fluentui/react-icons";
import { RUNTIME_LABELS, type FactoryOrderView, type FactoryReadinessBlocker, type FactoryReadinessView } from "@orbit-web/contracts";
import { useState } from "react";
import { settingsHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { errorText } from "../../services/api";
import { FactoryTransferDialog } from "../executive/FactoryTransferDialog";
import { useResourceSummary } from "../resources/ComputeStorageSection";
import { cpuText, sizeText } from "../resources/format";
import {
  BLOCKER_TITLES,
  DELIVERY_TARGET_SHORT,
  STAGE_LABELS,
  STATUS_LABELS,
  factoryApi,
  type FactoryMetricsView,
} from "./factoryApi";
import { FactorySetupDialog } from "./FactorySetupDialog";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", minWidth: 0 },
  titleRow: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  actions: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
    gap: "10px",
    minWidth: 0,
  },
  stat: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  num: { fontVariantNumeric: "tabular-nums" },
  pills: { display: "flex", flexWrap: "wrap", gap: "4px", marginTop: "2px" },
  blockerList: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  orderBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
    paddingTop: "8px",
    paddingRight: "12px",
    paddingBottom: "8px",
    paddingLeft: "12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  subText: { color: tokens.colorNeutralForeground2 },
});

function statusTone(status: FactoryReadinessView["status"]): "success" | "warning" | "danger" | "informative" {
  if (status === "READY") return "success";
  if (status === "SUSPENDED") return "danger";
  if (status === "SETUP_REQUIRED" || status === "UNPROVISIONED" || status === "NOT_READY") return "warning";
  return "informative";
}

export function FactoryOfficeCard({ go, onChanged }: { go: OfficeGo; onChanged?: () => void }) {
  const o = useOfficeStyles();
  const s = useStyles();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);

  const readiness = useResource<FactoryReadinessView | null>((signal) => factoryApi.readinessOptional(signal), []);
  const enabled = readiness.data !== null && readiness.data.status !== "UNPROVISIONED";
  const metrics = useResource<FactoryMetricsView | null>(enabled ? (signal) => factoryApi.metricsOptional(signal) : null, [enabled]);
  const orders = useResource<FactoryOrderView[]>(enabled ? (signal) => factoryApi.listOrdersOptional(signal) : null, [enabled]);
  const resources = useResourceSummary();

  const r = readiness.data;
  if (r === null || r.status === "UNPROVISIONED") return null;

  const m = metrics.data;
  const latestOrder = (orders.data ?? [])[0] ?? null;
  const budget = resources.data?.budget ?? null;

  const toggleSuspend = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (r.suspended) {
        await factoryApi.resume("Resumed from Office overview");
      } else {
        await factoryApi.suspend("Suspended by owner from Office overview");
      }
      await readiness.reload();
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await factoryApi.disable("Disabled by owner from Office overview");
      setConfirmDisable(false);
      await readiness.reload();
      onChanged?.();
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const renderBlockerAction = (b: FactoryReadinessBlocker) => {
    if (b.code === "engineer_not_configured" || b.code === "consent_required") {
      return (
        <Button size="small" appearance="primary" className={s.touch} onClick={() => setSetupOpen(true)}>
          {r.employeeId === null ? "Set up Engineer" : "Configure Engineer"}
        </Button>
      );
    }
    if (b.code === "factory_suspended" || b.code === "appointment_suspended") {
      return (
        <Button size="small" appearance="primary" className={s.touch} disabled={busy} onClick={() => void toggleSuspend()}>
          Resume Factory
        </Button>
      );
    }
    if (b.code === "employee_ineligible") {
      return (
        <Link href={settingsHref("ai-connections")}>Open Settings → AI Connections</Link>
      );
    }
    return null;
  };

  return (
    <section className={o.card} aria-labelledby="office-software-factory-heading">
      <div className={s.head}>
        <div className={s.titleRow}>
          <Text as="h2" id="office-software-factory-heading" size={400} weight="semibold" className={o.headingReset}>
            Software Factory
          </Text>
          <Badge appearance="tint" color={statusTone(r.status)}>
            {STATUS_LABELS[r.status] ?? r.status}
          </Badge>
          {r.consentGranted && (
            <Badge appearance="outline" color="success" icon={<ShieldCheckmark16Regular />}>
              Governed Engine approved
            </Badge>
          )}
        </div>
        <div className={s.actions}>
          {r.status === "SETUP_REQUIRED" && (
            <Button size="small" appearance="primary" icon={<Wrench16Regular />} className={s.touch} onClick={() => setSetupOpen(true)}>
              Set up Engineer
            </Button>
          )}
          {r.status === "READY" && !r.suspended && (
            <Button size="small" appearance="primary" icon={<Add16Regular />} className={s.touch} onClick={() => setTransferOpen(true)}>
              New Work Order
            </Button>
          )}
          {r.employeeId !== null && (
            <Button size="small" appearance="secondary" icon={<Settings16Regular />} className={s.touch} onClick={() => setSetupOpen(true)}>
              Configure
            </Button>
          )}
          {r.departmentId !== null && (
            <Button size="small" appearance="outline" className={s.touch} onClick={() => go("department", r.departmentId)}>
              Department settings
            </Button>
          )}
          <Button size="small" appearance="outline" className={s.touch} onClick={() => go("company", "integrations")}>
            Capabilities &amp; bindings
          </Button>
          {r.employeeId !== null && (
            <Button
              size="small"
              appearance={r.suspended ? "primary" : "outline"}
              icon={r.suspended ? <Play16Regular /> : <Pause16Regular />}
              className={s.touch}
              disabled={busy}
              onClick={() => void toggleSuspend()}
            >
              {r.suspended ? "Resume Factory" : "Suspend Factory"}
            </Button>
          )}
          <Button
            size="small"
            appearance="subtle"
            icon={<DismissCircle16Regular />}
            className={s.touch}
            disabled={busy}
            onClick={() => setConfirmDisable((prev) => !prev)}
          >
            Disable Factory
          </Button>
        </div>
      </div>

      {confirmDisable && (
        <MessageBar intent="warning">
          <MessageBarBody>
            Disable Software Factory? This archives the optional Software Factory department{r.employeeId !== null ? " and its engineer (preserving evidence read-only)" : ""}. You can re-enable it anytime in Company Settings → Integrations.
          </MessageBarBody>
          <MessageBarActions>
            <Button size="small" appearance="primary" disabled={busy} onClick={() => void handleDisable()}>
              Confirm disable
            </Button>
            <Button size="small" appearance="subtle" disabled={busy} onClick={() => setConfirmDisable(false)}>
              Cancel
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}

      {problem !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{problem}</MessageBarBody>
        </MessageBar>
      )}

      <div className={s.grid}>
        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Engineer headcount
          </Text>
          <Text size={400} weight="semibold" className={s.num}>
            {r.headcount} / {r.positions}
          </Text>
          <Text size={200} className={s.subText}>
            {r.employeeName ? `${r.employeeName}${r.sandboxState ? ` · Sandbox: ${r.sandboxState.toLowerCase()}` : ""}` : "Single permanent engineer not set up"}
          </Text>
        </div>

        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Runtime &amp; capacity
          </Text>
          <Text size={300} weight="semibold">
            {r.runtime ? RUNTIME_LABELS[r.runtime] : "Not configured"}
          </Text>
          <Text size={200} className={s.subText}>
            {r.model ?? "Select a verified model"} · {r.resourceStrategy}
          </Text>
          {budget && (
            <Text size={100} className={o.muted}>
              Account cap: {cpuText(budget.cpuMillis)} · {sizeText(budget.memoryMiB)} RAM · {sizeText(budget.storageMiB)} storage
            </Text>
          )}
        </div>

        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Work queue &amp; targets
          </Text>
          <Text size={300} weight="semibold" className={s.num}>
            {r.activeOrderId ? "1 active" : "Idle"} · {r.queuedOrders} queued
          </Text>
          <div className={s.pills} aria-label="Supported delivery targets">
            {r.supportedTargets.map((target) => (
              <Badge key={target} size="small" appearance="outline">
                {DELIVERY_TARGET_SHORT[target] ?? target}
              </Badge>
            ))}
          </div>
        </div>

        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Verified deliveries
          </Text>
          <Text size={300} weight="semibold" className={s.num}>
            {m ? `${m.verifiedCandidateCount} verified · ${m.totalRepairCount} repairs` : "0 verified · 0 repairs"}
          </Text>
          <Text size={200} className={s.subText}>
            Subscription spend: {m?.subscriptionCost ?? "UNKNOWN"}
          </Text>
        </div>
      </div>

      {r.blockers.length > 0 && (
        <div className={s.blockerList} aria-label="Software Factory setup blockers">
          {r.blockers.map((b) => {
            const action = renderBlockerAction(b);
            return (
              <MessageBar key={b.code} intent={b.code === "sandbox_provisioning" ? "info" : "warning"}>
                <MessageBarBody>
                  <Text size={200} weight="semibold">
                    {BLOCKER_TITLES[b.code] ?? b.code}:
                  </Text>{" "}
                  <Text size={200}>{b.message}</Text>
                </MessageBarBody>
                {action !== null && <MessageBarActions>{action}</MessageBarActions>}
              </MessageBar>
            );
          })}
        </div>
      )}

      {m !== null && (m.overdueUnknownEffectsCount > 0 || m.pendingHumanReconciliationsCount > 0 || m.publicationFailuresCount > 0) && (
        <MessageBar intent="warning">
          <MessageBarBody>
            Operational alerts: {m.overdueUnknownEffectsCount} overdue unknown effect(s), {m.pendingHumanReconciliationsCount} reconciliation(s) needed, {m.publicationFailuresCount} publication failure(s).
          </MessageBarBody>
        </MessageBar>
      )}

      {latestOrder !== null && (
        <div className={s.orderBanner}>
          <div className={s.titleRow}>
            <Text size={200} weight="semibold">
              Latest work order
            </Text>
            <Badge size="small" appearance="tint" color="brand">
              {STAGE_LABELS[latestOrder.stage] ?? latestOrder.stage}
            </Badge>
            <Badge size="small" appearance="outline">
              {DELIVERY_TARGET_SHORT[latestOrder.deliveryTarget] ?? latestOrder.deliveryTarget}
            </Badge>
            <Text size={200} className={o.muted}>
              {latestOrder.state}
            </Text>
          </div>
          <Button size="small" appearance="subtle" icon={<ArrowRight16Regular />} iconPosition="after" className={s.touch} onClick={() => go("mission", latestOrder.missionId)}>
            Inspect timeline
          </Button>
        </div>
      )}

      {setupOpen && (
        <FactorySetupDialog
          open={setupOpen}
          readiness={r}
          onClose={() => setSetupOpen(false)}
          onSaved={() => {
            void readiness.reload();
          }}
        />
      )}

      {transferOpen && (
        <FactoryTransferDialog
          open={transferOpen}
          onClose={() => setTransferOpen(false)}
          onTransferred={(result) => {
            void readiness.reload();
            void orders.reload();
            go("mission", result.missionId);
          }}
        />
      )}
    </section>
  );
}
