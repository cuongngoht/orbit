// REAL EVENT-DERIVED 11-STAGE ENGINEERING TIMELINE & VERIFICATION TREE (ADR 0065 §19.4):
// Derives every stage state strictly from authoritative Factory checkpoints, excluded stages, signed independent
// verification receipts, and external dispatch intents. Never displays guessed percentages.
// Responsive mobile-safe tables + Next Decision banner + attempt-boundary runtime switcher.
import { Badge, Button, Link, MessageBar, MessageBarBody, Select, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { ArrowSwap16Regular } from "@fluentui/react-icons";
import { FACTORY_STAGES, RUNTIME_KINDS, RUNTIME_LABELS, type FactoryOrderView, type FactoryStage, type RuntimeKind } from "@orbit-web/contracts";
import { useState } from "react";
import { useResource } from "../../hooks/useResource";
import { errorText } from "../../services/api";
import { DELIVERY_TARGET_SHORT, STAGE_LABELS, factoryApi } from "./factoryApi";
import { useOfficeStyles } from "./parts";

type StageDisplayState = "Completed" | "Running" | "Blocked" | "Failed" | "Inapplicable" | "Waiting";

interface OrderActionRow {
  proposalId: string;
  actionKind: string;
  operationKind: string;
  environment: string;
  providerTarget: string;
  proposalState: string;
  intentId: string | null;
  intentState: string | null;
  errorDetail: string | null;
  resultSummary: Record<string, unknown> | null;
}

const useStyles = makeStyles({
  stageGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 190px), 1fr))",
    gap: "8px",
    minWidth: 0,
  },
  stageItem: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke3),
    minWidth: 0,
  },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  tableWrap: { width: "100%", overflowX: "auto", minWidth: 0 },
  table: { width: "100%", minWidth: "560px", borderCollapse: "collapse", fontSize: tokens.fontSizeBase200 },
  cell: {
    textAlign: "left",
    paddingTop: "6px",
    paddingRight: "10px",
    paddingBottom: "6px",
    paddingLeft: "0",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke3),
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100 },
  runtimeBar: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    padding: "8px 10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

function stageBadgeColor(state: StageDisplayState): "success" | "brand" | "warning" | "danger" | "subtle" | "informative" {
  if (state === "Completed") return "success";
  if (state === "Running") return "brand";
  if (state === "Blocked") return "warning";
  if (state === "Failed") return "danger";
  if (state === "Inapplicable") return "subtle";
  return "informative";
}

export function deriveStageStates(order: FactoryOrderView): { stage: FactoryStage; state: StageDisplayState; reason: string | null }[] {
  const excluded = new Map(order.excludedStages.map((e) => [e.stage, e.reason]));
  const latestCp = order.checkpoints[0] ?? null;
  const completedStages = new Set(order.checkpoints.map((c) => c.stage));
  const currentIdx = FACTORY_STAGES.indexOf(order.stage);

  return FACTORY_STAGES.map((stage, idx) => {
    if (excluded.has(stage)) {
      return { stage, state: "Inapplicable", reason: excluded.get(stage) ?? "Excluded by delivery target" };
    }
    if (stage === order.stage) {
      if (order.state === "FAILED" || order.state === "CANCELLED") {
        return { stage, state: "Failed", reason: latestCp?.waitingReason ?? order.state };
      }
      if (order.state === "BLOCKED" || latestCp?.waitingReason) {
        return { stage, state: "Blocked", reason: latestCp?.waitingReason ?? "Awaiting dependency" };
      }
      if (order.state === "DELIVERED" || order.state === "ACCEPTED") {
        return { stage, state: "Completed", reason: null };
      }
      return { stage, state: "Running", reason: latestCp?.completedStep ?? null };
    }
    if (idx < currentIdx || completedStages.has(stage)) {
      return { stage, state: "Completed", reason: null };
    }
    return { stage, state: "Waiting", reason: null };
  });
}

export function FactoryOrderTimeline({ missionId }: { missionId: string }) {
  const o = useOfficeStyles();
  const s = useStyles();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [nextRuntime, setNextRuntime] = useState<RuntimeKind>("claude");

  const orders = useResource<FactoryOrderView[]>((signal) => factoryApi.listOrdersOptional(signal), [missionId]);
  const order = (orders.data ?? []).find((x) => x.missionId === missionId) ?? null;
  if (order === null) return null;

  const stages = deriveStageStates(order);
  const receipts = order.verificationReceipts ?? [];
  const evidence = order.evidence ?? [];
  const actions = (order.actions ?? []) as OrderActionRow[];
  const latestCp = order.checkpoints[0] ?? null;
  const externalPrUrl =
    typeof latestCp?.externalOpRef === "string" &&
    latestCp.externalOpRef.startsWith("https://") &&
    !latestCp.externalOpRef.endsWith(".git") &&
    /\/(pull|pullrequest)\/\d+/i.test(latestCp.externalOpRef)
      ? latestCp.externalOpRef
      : null;
  const pendingReconcileCount = actions.filter(
    (a) => a.intentId !== null && (a.intentState === "unknown" || a.intentState === "needs_human_reconciliation" || a.intentState === "in_flight"),
  ).length;
  const canSwitchRuntime = order.state !== "ACCEPTED" && order.state !== "CANCELLED" && order.state !== "DELIVERED";

  const reconcile = async (intentId: string) => {
    setBusyId(intentId);
    setError(null);
    setNotice(null);
    try {
      await factoryApi.reconcileIntent(intentId);
      setNotice("Reconciliation completed.");
      await orders.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSelectRuntime = async () => {
    setBusyId("runtime");
    setError(null);
    setNotice(null);
    try {
      await factoryApi.selectRuntime(order.id, {
        preferredRuntime: nextRuntime,
        automatic: false,
        reason: `Owner selected ${RUNTIME_LABELS[nextRuntime]} for next attempt.`,
      });
      setSwitchOpen(false);
      setNotice(`Next attempt will run on ${RUNTIME_LABELS[nextRuntime]}.`);
      await orders.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className={o.card} aria-labelledby="factory-engineering-timeline-heading">
      <div className={s.row}>
        <Text as="h2" id="factory-engineering-timeline-heading" size={400} weight="semibold" className={o.headingReset}>
          Software Factory Engineering Timeline
        </Text>
        <div className={s.row}>
          <Badge appearance="tint" color="brand">
            {DELIVERY_TARGET_SHORT[order.deliveryTarget] ?? order.deliveryTarget}
          </Badge>
          <Badge appearance="outline">{order.state}</Badge>
          {order.publicationState !== null && <Badge appearance="tint">Record: {order.publicationState}</Badge>}
          {canSwitchRuntime && (
            <Button size="small" appearance="outline" icon={<ArrowSwap16Regular />} className={s.touch} onClick={() => setSwitchOpen((v) => !v)}>
              Switch runtime
            </Button>
          )}
        </div>
      </div>

      <Text size={200} className={o.muted}>
        Requirement digest: <span className={s.mono}>{order.requirementDigest.slice(0, 16)}</span> · Transfer digest:{" "}
        <span className={s.mono}>{order.transferDigest.slice(0, 16)}</span>
        {latestCp?.currentRuntime ? ` · Current runtime: ${RUNTIME_LABELS[latestCp.currentRuntime as RuntimeKind] ?? latestCp.currentRuntime}` : ""}
        {latestCp?.candidateTree ? (
          <>
            {" "}
            · Verified tree: <span className={s.mono}>{latestCp.candidateTree.slice(0, 12)}</span>
          </>
        ) : null}
        {externalPrUrl !== null && (
          <>
            {" "}
            ·{" "}
            <Link href={externalPrUrl} target="_blank" rel="noreferrer">
              Open Pull Request
            </Link>
          </>
        )}
      </Text>

      {(order.state === "BLOCKED" || order.state === "FAILED" || pendingReconcileCount > 0) && (
        <MessageBar intent={order.state === "FAILED" ? "error" : "warning"}>
          <MessageBarBody>
            <strong>Next attention required:</strong>{" "}
            {pendingReconcileCount > 0
              ? `${pendingReconcileCount} external operation(s) have an unknown or in-flight status — reconcile below before retrying.`
              : latestCp?.waitingReason ?? `Order is ${order.state} at ${STAGE_LABELS[order.stage] ?? order.stage}.`}
          </MessageBarBody>
        </MessageBar>
      )}

      {switchOpen && (
        <div className={s.runtimeBar}>
          <Text size={200} weight="semibold">
            Next attempt runtime:
          </Text>
          <Select value={nextRuntime} onChange={(_, d) => setNextRuntime(d.value as RuntimeKind)} aria-label="Select runtime for next attempt">
            {RUNTIME_KINDS.map((rk) => (
              <option key={rk} value={rk}>
                {RUNTIME_LABELS[rk]}
              </option>
            ))}
          </Select>
          <Button size="small" appearance="primary" className={s.touch} disabled={busyId === "runtime"} onClick={() => void handleSelectRuntime()}>
            Apply on next attempt
          </Button>
          <Button size="small" appearance="subtle" className={s.touch} onClick={() => setSwitchOpen(false)}>
            Cancel
          </Button>
        </div>
      )}

      {error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {notice !== null && (
        <MessageBar intent="success">
          <MessageBarBody>{notice}</MessageBarBody>
        </MessageBar>
      )}

      <div className={s.stageGrid} role="list" aria-label="Engineering stages">
        {stages.map((st) => (
          <div key={st.stage} role="listitem" className={s.stageItem}>
            <div className={s.row}>
              <Text size={200} weight="semibold">
                {STAGE_LABELS[st.stage] ?? st.stage}
              </Text>
              <Badge size="small" appearance="tint" color={stageBadgeColor(st.state)}>
                {st.state}
              </Badge>
            </div>
            {st.reason !== null && (
              <Text size={100} className={o.muted}>
                {st.reason}
              </Text>
            )}
          </div>
        ))}
      </div>

      {evidence.length > 0 && (
        <div>
          <Text as="h3" size={300} weight="semibold">
            Discovery &amp; Engineering Evidence ({evidence.length})
          </Text>
          <div className={s.tableWrap}>
            <table className={s.table} aria-label="Discovery and engineering evidence">
              <thead>
                <tr>
                  <th className={s.cell}>Class</th>
                  <th className={s.cell}>Source</th>
                  <th className={s.cell}>Revision</th>
                  <th className={s.cell}>Summary</th>
                </tr>
              </thead>
              <tbody>
                {evidence.slice(0, 12).map((ev) => (
                  <tr key={ev.id}>
                    <td className={s.cell}>
                      <Badge
                        size="small"
                        color={
                          ev.classification === "VERIFIED"
                            ? "success"
                            : ev.classification === "OBSERVED"
                              ? "brand"
                              : ev.classification === "BLOCKED"
                                ? "danger"
                                : "informative"
                        }
                      >
                        {ev.classification}
                      </Badge>
                    </td>
                    <td className={s.cell}>
                      <span className={s.mono}>{ev.sourceKind}</span>
                    </td>
                    <td className={s.cell}>
                      <span className={s.mono}>{ev.revision.slice(0, 12)}</span>
                    </td>
                    <td className={s.cell}>{ev.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {receipts.length > 0 && (
        <div>
          <Text as="h3" size={300} weight="semibold">
            Independent Verification Receipts
          </Text>
          <div className={s.tableWrap}>
            <table className={s.table} aria-label="Independent verification receipts">
              <thead>
                <tr>
                  <th className={s.cell}>Criterion</th>
                  <th className={s.cell}>Suite</th>
                  <th className={s.cell}>Candidate tree</th>
                  <th className={s.cell}>Tests</th>
                  <th className={s.cell}>Verdict</th>
                </tr>
              </thead>
              <tbody>
                {receipts.map((r) => (
                  <tr key={r.id}>
                    <td className={s.cell}>{r.criterionKey}</td>
                    <td className={s.cell}>
                      {r.suiteKey}@{r.suiteVersion}
                    </td>
                    <td className={s.cell}>
                      <span className={s.mono}>{r.candidateTree.slice(0, 12)}</span>
                    </td>
                    <td className={s.cell}>
                      {r.passedCount} pass / {r.failedCount} fail / {r.skippedCount} skip
                    </td>
                    <td className={s.cell}>
                      <Badge size="small" color={r.verdict === "PASS" ? "success" : r.verdict === "FAIL" ? "danger" : "warning"}>
                        {r.verdict}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {actions.length > 0 && (
        <div>
          <Text as="h3" size={300} weight="semibold">
            Governed External Operations &amp; Reconciliation
          </Text>
          <div className={s.tableWrap}>
            <table className={s.table} aria-label="External operations">
              <thead>
                <tr>
                  <th className={s.cell}>Operation</th>
                  <th className={s.cell}>Target</th>
                  <th className={s.cell}>Proposal / Intent</th>
                  <th className={s.cell}>Outcome</th>
                  <th className={s.cell}>Action</th>
                </tr>
              </thead>
              <tbody>
                {actions.map((a) => {
                  const needsReconcile =
                    a.intentId !== null && (a.intentState === "unknown" || a.intentState === "needs_human_reconciliation" || a.intentState === "in_flight");
                  const remoteRef = typeof a.resultSummary?.remoteRef === "string" ? a.resultSummary.remoteRef : null;
                  return (
                    <tr key={a.proposalId}>
                      <td className={s.cell}>{a.operationKind}</td>
                      <td className={s.cell}>{a.providerTarget}</td>
                      <td className={s.cell}>
                        {a.proposalState} / {a.intentState ?? "awaiting_approval"}
                      </td>
                      <td className={s.cell}>{remoteRef ?? a.errorDetail ?? "—"}</td>
                      <td className={s.cell}>
                        {needsReconcile && a.intentId !== null && (
                          <Button size="small" appearance="secondary" className={s.touch} disabled={busyId === a.intentId} onClick={() => void reconcile(a.intentId!)}>
                            Reconcile
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
