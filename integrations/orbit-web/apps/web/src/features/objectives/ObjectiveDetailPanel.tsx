// OBJECTIVE DETAIL PANEL (0.8.2, P8): key results (manual & live-metric), manual Evaluate now, work proposals with
// accept -> mission creation & reject, linked missions, and append-only evaluation history.
import { Badge, Button, Link, ProgressBar, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { Add16Regular, Checkmark16Regular, Delete16Regular, Dismiss16Regular, Edit16Regular, Play16Regular } from "@fluentui/react-icons";
import {
  KEY_RESULT_METRIC_TEXT,
  OBJECTIVE_CADENCE_TEXT,
  OBJECTIVE_PROPOSAL_STATE_TEXT,
  OBJECTIVE_STATE_TEXT,
  OBJECTIVE_STATUS_TEXT,
  PERFORMANCE_WINDOW_TEXT,
  type Department,
  type EmployeeCard,
  type KeyResultView,
  type ObjectiveDetail,
  type ObjectiveStatus,
  type WorkProposalView,
} from "@orbit-web/contracts";
import { useState } from "react";
import { useI18n } from "../../i18n";
import { errorText } from "../../services/api";
import { AsOf, Callout, useOfficeStyles } from "../office/parts";
import { objectivesApi, useObjectivesRead } from "./api";
import { AddKeyResultDialog, MeasureKeyResultDialog, ObjectiveFormDialog, ProposeWorkDialog, RejectProposalDialog } from "./ObjectiveDialogs";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  head: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" },
  badges: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", marginTop: "6px" },
  actions: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  sectionHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" },
  list: { display: "flex", flexDirection: "column", gap: "10px" },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
  },
  itemRow: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" },
  num: { fontVariantNumeric: "tabular-nums" },
});

export function statusColor(status: ObjectiveStatus | null): "success" | "warning" | "danger" | "informative" | "subtle" {
  if (status === "achieved" || status === "on_track") return "success";
  if (status === "at_risk") return "warning";
  if (status === "off_track") return "danger";
  return "subtle";
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString();
}

export function ObjectiveDetailPanel({
  objectiveId,
  departments,
  employees,
  goMission,
}: {
  objectiveId: string;
  departments: Department[];
  employees: EmployeeCard[];
  goMission: (missionId: string) => void;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const detail = useObjectivesRead<ObjectiveDetail>((sig) => objectivesApi.detail(objectiveId, sig), [objectiveId]);
  const [editing, setEditing] = useState(false);
  const [addingKr, setAddingKr] = useState(false);
  const [measuringKr, setMeasuringKr] = useState<KeyResultView | null>(null);
  const [proposing, setProposing] = useState(false);
  const [rejecting, setRejecting] = useState<WorkProposalView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const onSaved = (next: ObjectiveDetail) => {
    detail.set(next);
    setEditing(false);
    setAddingKr(false);
    setMeasuringKr(null);
    setProposing(false);
    setRejecting(null);
    setActionErr(null);
  };

  const evaluate = async () => {
    setBusy("evaluate");
    setActionErr(null);
    try {
      const res = await objectivesApi.evaluate(objectiveId);
      detail.set(res.detail);
    } catch (e) {
      setActionErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const removeKr = async (krId: string) => {
    setBusy(`del:${krId}`);
    setActionErr(null);
    try {
      detail.set(await objectivesApi.deleteKeyResult(objectiveId, krId));
    } catch (e) {
      setActionErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const acceptProposal = async (p: WorkProposalView) => {
    setBusy(`acc:${p.id}`);
    setActionErr(null);
    try {
      detail.set(await objectivesApi.decideProposal(objectiveId, p.id, p.version, { decision: "accept" }));
    } catch (e) {
      setActionErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (detail.loading && detail.data === null) return <Spinner label={t("objectives.loadingDetail")} />;
  if (detail.error && detail.data === null) return <Callout tone="danger">{detail.error}</Callout>;
  if (detail.data === null) return null;

  const { objective: obj, keyResults, proposals, missions, evaluations, asOf } = detail.data;

  return (
    <div className={s.stack}>
      {actionErr && <Callout tone="danger">{actionErr}</Callout>}

      <section className={o.card}>
        <div className={s.stack}>
          <div className={s.head}>
            <div>
              <Text size={500} weight="semibold">{obj.title}</Text>
              {obj.description && <Text block size={200} className={o.muted}>{obj.description}</Text>}
              <div className={s.badges}>
                <Badge appearance="tint" color="informative">{OBJECTIVE_STATE_TEXT[obj.state]}</Badge>
                <Badge appearance="tint" color={statusColor(obj.lastStatus)}>
                  {obj.lastStatus ? OBJECTIVE_STATUS_TEXT[obj.lastStatus] : OBJECTIVE_STATUS_TEXT.not_measured}
                </Badge>
                <Badge appearance="tint" color="subtle">
                  {obj.scope === "department" && obj.departmentName ? obj.departmentName : t("objectives.scopeCompany")}
                </Badge>
                {obj.ownerEmployeeName && <Text size={200} className={o.muted}>{t("objectives.ownerLabel", { name: obj.ownerEmployeeName })}</Text>}
                <Text size={200} className={o.muted}>{t("objectives.cadenceLabel", { cadence: OBJECTIVE_CADENCE_TEXT[obj.cadence] })}</Text>
                {obj.targetAt && <Text size={200} className={o.muted}>{t("objectives.targetDateLabel", { date: fmtDate(obj.targetAt) })}</Text>}
                {obj.nextEvalAt && <Text size={200} className={o.muted}>{t("objectives.nextEvalLabel", { date: fmtDate(obj.nextEvalAt) })}</Text>}
              </div>
            </div>
            <div className={s.actions}>
              <Button size="small" appearance="secondary" icon={<Edit16Regular />} onClick={() => setEditing(true)} disabled={busy !== null}>
                {t("objectives.editObjective")}
              </Button>
              <Button size="small" appearance="primary" icon={<Play16Regular />} onClick={() => void evaluate()} disabled={busy !== null}>
                {busy === "evaluate" ? t("objectives.evaluating") : t("objectives.evaluateNow")}
              </Button>
            </div>
          </div>
          <div>
            <div className={s.itemRow}>
              <Text size={200} weight="semibold" className={s.num}>
                {obj.progressPct === null ? t("objectives.unmeasured") : `${Math.round(obj.progressPct)}%`}
              </Text>
              <AsOf at={asOf} refreshError={detail.refreshError} />
            </div>
            <ProgressBar value={obj.progressPct === null ? 0 : obj.progressPct / 100} />
          </div>
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <div className={s.sectionHead}>
            <Text weight="semibold">{t("objectives.keyResults")}</Text>
            <Button size="small" appearance="secondary" icon={<Add16Regular />} onClick={() => setAddingKr(true)}>
              {t("objectives.addKeyResult")}
            </Button>
          </div>
          {keyResults.length === 0 ? (
            <Text size={200} className={o.muted}>{t("objectives.noKeyResults")}</Text>
          ) : (
            <div className={s.list}>
              {keyResults.map((kr) => (
                <div key={kr.id} className={s.item}>
                  <div className={s.itemRow}>
                    <div>
                      <Text weight="semibold">{kr.title}</Text>
                      <div className={s.badges}>
                        <Badge appearance="tint" color={kr.metricKind === "manual" ? "subtle" : "informative"}>
                          {kr.metricKind === "manual"
                            ? t("objectives.metricManual")
                            : `${KEY_RESULT_METRIC_TEXT[kr.metricKind]} · ${PERFORMANCE_WINDOW_TEXT[kr.metricWindow]}`}
                        </Badge>
                        <Text size={200} className={o.muted}>{t("objectives.weightLabel", { weight: kr.weight })}</Text>
                      </div>
                    </div>
                    <div className={s.actions}>
                      <Text weight="semibold" className={s.num}>
                        {kr.currentValue === null
                          ? t("objectives.unmeasured")
                          : t("objectives.currentTarget", { current: kr.currentValue, target: kr.targetValue, unit: kr.unit }).trim()}
                      </Text>
                      {kr.metricKind === "manual" && (
                        <Button size="small" appearance="secondary" onClick={() => setMeasuringKr(kr)} disabled={busy !== null}>
                          {t("objectives.measure")}
                        </Button>
                      )}
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<Delete16Regular />}
                        aria-label={t("objectives.remove")}
                        onClick={() => void removeKr(kr.id)}
                        disabled={busy !== null}
                      />
                    </div>
                  </div>
                  <ProgressBar value={kr.progressPct === null ? 0 : kr.progressPct / 100} />
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <div className={s.sectionHead}>
            <Text weight="semibold">{t("objectives.proposals")}</Text>
            {(obj.state === "active" || obj.state === "draft") && (
              <Button size="small" appearance="secondary" icon={<Add16Regular />} onClick={() => setProposing(true)}>
                {t("objectives.proposeWork")}
              </Button>
            )}
          </div>
          {proposals.length === 0 ? (
            <Text size={200} className={o.muted}>{t("objectives.noProposals")}</Text>
          ) : (
            <div className={s.list}>
              {proposals.map((p) => (
                <div key={p.id} className={s.item}>
                  <div className={s.itemRow}>
                    <div>
                      <Text weight="semibold">{p.title}</Text>
                      <Text block size={200}>{p.goal}</Text>
                      <Text block size={200} className={o.muted}>{p.rationale}</Text>
                    </div>
                    <div className={s.actions}>
                      <Badge appearance="tint" color={p.state === "accepted" ? "success" : p.state === "pending" ? "warning" : "subtle"}>
                        {OBJECTIVE_PROPOSAL_STATE_TEXT[p.state]}
                      </Badge>
                      {p.state === "pending" && (
                        <>
                          <Button size="small" appearance="primary" icon={<Checkmark16Regular />} onClick={() => void acceptProposal(p)} disabled={busy !== null}>
                            {t("objectives.acceptProposal")}
                          </Button>
                          <Button size="small" appearance="secondary" icon={<Dismiss16Regular />} onClick={() => setRejecting(p)} disabled={busy !== null}>
                            {t("objectives.rejectProposal")}
                          </Button>
                        </>
                      )}
                      {p.missionId && (
                        <Link onClick={() => goMission(p.missionId as string)}>{t("objectives.openMission")}</Link>
                      )}
                    </div>
                  </div>
                  {p.decisionReason && <Text size={200} className={o.muted}>{p.decisionReason}</Text>}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <Text weight="semibold">{t("objectives.linkedMissions")}</Text>
          {missions.length === 0 ? (
            <Text size={200} className={o.muted}>{t("objectives.noMissions")}</Text>
          ) : (
            <div className={s.list}>
              {missions.map((m) => (
                <div key={m.id} className={s.itemRow}>
                  <Link onClick={() => goMission(m.id)}>{m.title}</Link>
                  <Badge appearance="tint" color="subtle">{m.state}</Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <Text weight="semibold">{t("objectives.evaluations")}</Text>
          {evaluations.length === 0 ? (
            <Text size={200} className={o.muted}>{t("objectives.noEvaluations")}</Text>
          ) : (
            <div className={s.list}>
              {evaluations.map((ev) => (
                <div key={ev.id} className={s.item}>
                  <div className={s.itemRow}>
                    <div className={s.badges}>
                      <Badge appearance="tint" color={statusColor(ev.status)}>{OBJECTIVE_STATUS_TEXT[ev.status]}</Badge>
                      <Badge appearance="tint" color="subtle">
                        {ev.trigger === "scheduled" ? t("objectives.triggerScheduled") : t("objectives.triggerManual")}
                      </Badge>
                      <Text size={200} weight="semibold" className={s.num}>
                        {ev.progressPct === null ? t("objectives.noData") : `${Math.round(ev.progressPct)}%`}
                      </Text>
                    </div>
                    <Text size={200} className={o.muted}>{new Date(ev.evaluatedAt).toLocaleString()}</Text>
                  </div>
                  <Text size={200}>{ev.summary}</Text>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {editing && (
        <ObjectiveFormDialog
          editing={obj}
          departments={departments}
          employees={employees}
          onClose={() => setEditing(false)}
          onSaved={onSaved}
        />
      )}
      {addingKr && <AddKeyResultDialog objectiveId={objectiveId} onClose={() => setAddingKr(false)} onSaved={onSaved} />}
      {measuringKr && (
        <MeasureKeyResultDialog objectiveId={objectiveId} kr={measuringKr} onClose={() => setMeasuringKr(null)} onSaved={onSaved} />
      )}
      {proposing && (
        <ProposeWorkDialog objectiveId={objectiveId} departments={departments} employees={employees} onClose={() => setProposing(false)} onSaved={onSaved} />
      )}
      {rejecting && (
        <RejectProposalDialog objectiveId={objectiveId} proposal={rejecting} onClose={() => setRejecting(null)} onSaved={onSaved} />
      )}
    </div>
  );
}
