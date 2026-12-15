// BUILT-IN SOFTWARE FACTORY OFFICE CARD (ADR 0065 §19.1):
// Displays actual headcount (0/1 or 1/1), setup blockers & remedies, runtime, MAX_AUTHORIZED/effective strategy,
// active order, queue depth, idle/waiting/suspended status, operational measurements (with UNKNOWN subscription spend),
// and owner-only Suspend / Resume controls. Gracefully hidden when /api/factory/readiness is absent.
import { Badge, Button, Link, MessageBar, MessageBarBody, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import type { FactoryOrderView, FactoryReadinessView } from "@orbit-web/contracts";
import { useState } from "react";
import type { OfficeGo } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { errorText } from "../../services/api";
import { factoryApi, type FactoryMetricsView } from "./factoryApi";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  titleRow: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  actions: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))",
    gap: "10px",
    minWidth: 0,
  },
  stat: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke3),
  },
  num: { fontVariantNumeric: "tabular-nums" },
  list: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "6px" },
});

function statusTone(status: FactoryReadinessView["status"]): "success" | "warning" | "danger" | "informative" {
  if (status === "READY") return "success";
  if (status === "SUSPENDED") return "danger";
  if (status === "SETUP_REQUIRED" || status === "UNPROVISIONED" || status === "NOT_READY") return "warning";
  return "informative";
}

export function FactoryOfficeCard({ go }: { go: OfficeGo }) {
  const o = useOfficeStyles();
  const s = useStyles();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const readiness = useResource<FactoryReadinessView | null>((signal) => factoryApi.readinessOptional(signal), []);
  const metrics = useResource<FactoryMetricsView | null>((signal) => factoryApi.metricsOptional(signal), []);
  const orders = useResource<FactoryOrderView[]>((signal) => factoryApi.listOrdersOptional(signal), []);

  const r = readiness.data;
  if (r === null) return null;

  const m = metrics.data;
  const latestOrder = (orders.data ?? [])[0] ?? null;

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

  return (
    <section className={o.card} aria-labelledby="office-software-factory-heading">
      <div className={s.head}>
        <div className={s.titleRow}>
          <Text as="h2" id="office-software-factory-heading" size={400} weight="semibold" className={o.headingReset}>
            Software Factory
          </Text>
          <Badge appearance="tint" color={statusTone(r.status)}>
            {r.status}
          </Badge>
          {r.suspended && (
            <Badge appearance="filled" color="danger">
              SUSPENDED
            </Badge>
          )}
        </div>
        <div className={s.actions}>
          {r.departmentId !== null && (
            <Button size="small" appearance="subtle" className={s.touch} onClick={() => go("department", r.departmentId)}>
              Department settings
            </Button>
          )}
          <Button size="small" appearance="subtle" className={s.touch} onClick={() => go("company", "integrations")}>
            Capabilities &amp; bindings
          </Button>
          {r.employeeId !== null && (
            <Button size="small" appearance={r.suspended ? "primary" : "secondary"} className={s.touch} disabled={busy} onClick={() => void toggleSuspend()}>
              {r.suspended ? "Resume Factory" : "Suspend Factory"}
            </Button>
          )}
        </div>
      </div>

      {problem !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{problem}</MessageBarBody>
        </MessageBar>
      )}

      <div className={s.grid}>
        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Headcount
          </Text>
          <Text size={400} weight="semibold" className={s.num}>
            {r.headcount} / {r.positions}
          </Text>
          <Text size={100} className={o.muted}>
            {r.employeeName ?? "Setup required"}
          </Text>
        </div>
        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Runtime &amp; strategy
          </Text>
          <Text size={300} weight="semibold">
            {r.runtime ?? "Not configured"}
          </Text>
          <Text size={100} className={o.muted}>
            {r.resourceStrategy} · {r.model ?? "No model"}
          </Text>
        </div>
        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Work queue
          </Text>
          <Text size={300} weight="semibold" className={s.num}>
            {r.activeOrderId ? "1 active" : "Idle"} · {r.queuedOrders} queued
          </Text>
          <Text size={100} className={o.muted}>
            Targets: {r.supportedTargets.join(", ")}
          </Text>
        </div>
        <div className={s.stat}>
          <Text size={200} className={o.muted}>
            Verified deliveries
          </Text>
          <Text size={300} weight="semibold" className={s.num}>
            {m ? `${m.verifiedCandidateCount} verified · ${m.totalRepairCount} repairs` : "—"}
          </Text>
          <Text size={100} className={o.muted}>
            Subscription spend: {m?.subscriptionCost ?? "UNKNOWN"}
          </Text>
        </div>
      </div>

      {r.blockers.length > 0 && (
        <MessageBar intent="warning" aria-label="Software Factory setup blockers">
          <MessageBarBody>
            <ul className={s.list}>
              {r.blockers.map((b) => (
                <li key={b.code}>
                  <Text size={200} weight="semibold">
                    {b.code}:
                  </Text>{" "}
                  <Text size={200}>{b.message}</Text>
                </li>
              ))}
            </ul>
          </MessageBarBody>
        </MessageBar>
      )}

      {m !== null && (m.overdueUnknownEffectsCount > 0 || m.pendingHumanReconciliationsCount > 0 || m.publicationFailuresCount > 0) && (
        <MessageBar intent="warning">
          <MessageBarBody>
            Operational alerts: {m.overdueUnknownEffectsCount} overdue unknown effect(s), {m.pendingHumanReconciliationsCount} reconciliation(s) needed, {m.publicationFailuresCount} publication failure(s).
          </MessageBarBody>
        </MessageBar>
      )}

      {latestOrder !== null && (
        <Text size={200} className={o.muted}>
          Latest work order:{" "}
          <Link onClick={() => go("mission", latestOrder.missionId)}>
            {latestOrder.stage} ({latestOrder.deliveryTarget}) — {latestOrder.state}
          </Link>
        </Text>
      )}
    </section>
  );
}
