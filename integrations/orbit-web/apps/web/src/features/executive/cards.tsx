// CEO CHAT's cards: a report of Orbit's records (never the CEO's words), a mission the CEO proposed (inert until the
// owner gives it: the existing mission creation, held to who the owner saw responsible -- where its PLAN sends it, with
// the departments the CEO chose and what stands in the way, 0.8.2), what an answer is (the records it stands on, the
// missions it follows up, a change only a person makes), and a mission given from the conversation, followed live from
// its own record.
import { Badge, Button, Checkbox, Field, Input, Link, MessageBar, MessageBarBody, Spinner, Text, Textarea, makeStyles, tokens } from "@fluentui/react-components";
import { Briefcase20Regular, Checkmark16Regular, DataBarVertical20Regular, Lightbulb20Regular } from "@fluentui/react-icons";
import { checkMissionFields, type ExecutiveIntent, type ExecutiveMessage, type ExecutiveReport, type ExpectedAssignee, type MissionDetail, type MissionTarget, type MissionTargetPreview, type TodayNamed } from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { ApiError, errorCode, errorText, newIdempotencyKey } from "../../services/api";
import { useAppEvent } from "../../services/events/AppEvents";
import { office, useOfficeRead } from "../office/api";
import { StateBadge } from "../office/parts";
import { PlanInChat } from "../today/CeoPlan";
import { useTodayRead } from "../today/reads";
import { today } from "../today/todayApi";
import { momentIn, untilText } from "../today/words";
import { executive } from "./api";

const useStyles = makeStyles({
  card: { display: "flex", flexDirection: "column", gap: "8px", padding: "12px 14px", borderRadius: "12px", border: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground2, maxWidth: "720px" },
  head: { display: "flex", alignItems: "center", gap: "8px" },
  muted: { color: tokens.colorNeutralForeground3 },
  facts: { display: "grid", gridTemplateColumns: "minmax(120px, max-content) 1fr", columnGap: "12px", rowGap: "4px" },
  items: { display: "flex", flexDirection: "column", gap: "6px", margin: 0, paddingLeft: "18px" },
  checkItems: { display: "flex", flexDirection: "column", gap: "4px", margin: 0, padding: 0, listStyleType: "none" },
  row: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
  grid: { display: "grid", gap: "8px" },
});

export function SystemReportCard({ report }: { report: ExecutiveReport }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <section className={s.card} aria-label={report.title}>
      <div className={s.head}>
        <DataBarVertical20Regular />
        <Text weight="semibold">{report.title}</Text>
      </div>
      <Text size={200} className={s.muted}>
        {t("executive.report.from", { time: new Date(report.at).toLocaleString() })}
      </Text>
      <div className={s.facts}>
        {report.facts.map((f) => (
          <div key={f.label} style={{ display: "contents" }}>
            <Text size={200} className={s.muted}>
              {f.label}
            </Text>
            <Text size={200}>{f.value}</Text>
          </div>
        ))}
      </div>
      {report.items.length > 0 && (
        <ul className={s.items}>
          {report.items.map((i, n) => (
            <li key={`${i.title}-${n}`}>
              {i.href !== null ? <Link href={i.href}>{i.title}</Link> : <Text weight="semibold">{i.title}</Text>}
              {i.detail !== "" && (
                <Text size={200} className={s.muted}>
                  {" "}
                  — {i.detail}
                </Text>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const linesOf = (v: string): string[] =>
  v
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

// A mission the CEO proposed: edited, then given in one click -- held to who the owner saw responsible (the API refuses
// target_changed when that moved, and the card reads who is responsible now). (0.8.2) It goes where its plan sends it:
// one department -- to that department's manager; several -- to the CEO, who gives each department only its part.
export function MissionProposalCard({ conversationId, message, canAssign, onGiven }: { conversationId: string; message: ExecutiveMessage; canAssign: boolean; onGiven?: (missionId: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const p = message.proposal;
  const intent = message.intent;
  const proposedDepts = intent?.departments ?? [];
  const [selectedDeptIds, setSelectedDeptIds] = useState<string[]>(() => proposedDepts.map((d) => d.id));
  const activeDeptIds = proposedDepts.length > 0 ? selectedDeptIds.filter((id) => proposedDepts.some((d) => d.id === id)) : [];
  const selectedDepts = proposedDepts.filter((d) => activeDeptIds.includes(d.id));
  const narrowed = proposedDepts.length > 1 && selectedDepts.length > 0 && selectedDepts.length < proposedDepts.length;
  const route: MissionTarget =
    proposedDepts.length > 0 && selectedDepts.length > 0
      ? selectedDepts.length === 1
        ? { kind: "department", departmentId: selectedDepts[0]!.id }
        : { kind: "ceo" }
      : (intent?.route ?? { kind: "ceo" });
  const routeKey = route.kind === "department" ? `department:${route.departmentId}` : route.kind;
  const department = route.kind === "department" ? (selectedDepts.find((d) => d.id === route.departmentId) ?? proposedDepts.find((d) => d.id === route.departmentId) ?? null) : null;
  const toggleDepartment = (deptId: string, checked: boolean) => {
    setSelectedDeptIds((prev) => {
      if (checked) return prev.includes(deptId) ? prev : [...prev, deptId];
      if (prev.length <= 1) return prev;
      return prev.filter((id) => id !== deptId);
    });
  };
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [title, setTitle] = useState(p?.title ?? "");
  const [goal, setGoal] = useState(p?.goal ?? "");
  const [deliverables, setDeliverables] = useState((p?.deliverables ?? []).map((d) => d.name).join("\n"));
  const [criteria, setCriteria] = useState((p?.acceptanceCriteria ?? []).join("\n"));
  const [preview, setPreview] = useState<MissionTargetPreview | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sent = useRef<{ body: string; key: string } | null>(null);
  const open = message.proposalState === "open";
  // Who is responsible is read again when the office changes (a manager appointed, the CEO replaced): a proposal that
  // could not be given becomes givable without a reload.
  useAppEvent("office.changed", (e) => {
    if (e.data.areas.includes("roster")) setRound((n) => n + 1);
  });

  useEffect(() => {
    if (!open) return undefined;
    let current = true;
    office
      .targetPreview(route)
      .then((v) => current && setPreview(v))
      .catch(() => current && setPreview(null));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the route is read by its key: one plan, one target
  }, [open, round, routeKey]);

  if (p === null) return null;
  if (!open)
    return (
      <div className={s.row}>
        <Badge appearance="tint" color={message.proposalState === "given" ? "success" : "informative"} icon={message.proposalState === "given" ? <Checkmark16Regular /> : undefined}>
          {message.proposalState !== "given" ? t("executive.proposal.dismissedState") : department !== null ? t("executive.proposal.givenTo", { name: department.name }) : t("executive.proposal.given")}
        </Badge>
        <Text size={200} className={s.muted}>
          {p.title}
        </Text>
      </div>
    );

  const responsible = preview?.responsible ?? null;
  const expected: ExpectedAssignee | null = responsible === null ? null : { employeeId: responsible.employeeId, appointmentId: responsible.appointmentId, appointmentRevision: responsible.appointmentRevision };
  // `notSame`: the owner says a mission like it still open is not the same work (after the API said one is).
  const give = async (notSame = false) => {
    if (expected === null) return;
    const mission = { title: title.trim(), goal: goal.trim(), deliverables: linesOf(deliverables).map((name) => ({ name, required: true })), acceptanceCriteria: linesOf(criteria), deadline: p.deadline, priority: p.priority, repositories: p.repositories };
    const checked = checkMissionFields(mission);
    if (!checked.ok) {
      setProblem(checked.errors.join("; "));
      return;
    }
    const body = {
      proposalMessageId: message.id,
      mission: checked.value,
      expectedAssignee: expected,
      ...(notSame ? { confirmDuplicate: true } : {}),
      ...(narrowed ? { selectedDepartmentIds: selectedDepts.map((d) => d.id) } : {}),
    };
    const text = JSON.stringify(body);
    const key = sent.current?.body === text ? sent.current.key : newIdempotencyKey();
    sent.current = { body: text, key };
    setBusy(true);
    setProblem(null);
    setDuplicate(null);
    try {
      const made = await executive.give(conversationId, body, key);
      onGiven?.(made.missionId);
    } catch (err) {
      if (err instanceof ApiError && errorCode(err) === "target_changed") {
        sent.current = null;
        const now = (err.details as { current?: { employeeName?: string } } | null)?.current?.employeeName ?? "";
        setProblem(t("executive.proposal.changed", { who: now }));
        setRound((n) => n + 1);
      } else if (err instanceof ApiError && errorCode(err) === "duplicate_mission") setDuplicate(errorText(err));
      else setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const dismiss = async () => {
    setBusy(true);
    try {
      await executive.dismiss(conversationId, message.id);
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={s.card} aria-label={t("executive.proposal.title")}>
      <div className={s.head}>
        <Briefcase20Regular />
        <Text weight="semibold">{t("executive.proposal.title")}</Text>
      </div>
      <div className={s.grid}>
        <Field label={t("executive.proposal.fieldTitle")}>
          <Input value={title} onChange={(_, d) => setTitle(d.value)} />
        </Field>
        <Field label={t("executive.proposal.fieldGoal")}>
          <Textarea value={goal} onChange={(_, d) => setGoal(d.value)} resize="vertical" rows={3} />
        </Field>
        <Field label={t("executive.proposal.fieldDeliverables")}>
          <Textarea value={deliverables} onChange={(_, d) => setDeliverables(d.value)} rows={2} />
        </Field>
        <Field label={t("executive.proposal.fieldCriteria")}>
          <Textarea value={criteria} onChange={(_, d) => setCriteria(d.value)} rows={Math.min(8, Math.max(4, criteria.split("\n").length + 1))} />
        </Field>
      </div>
      {p.deadline !== null && (
        <Text size={200} className={s.muted}>
          {t("executive.proposal.deadlineInfo", { at: new Date(p.deadline).toLocaleString() })}
        </Text>
      )}
      {p.repositories.length > 0 && (
        <Text size={200} className={s.muted}>
          {t("executive.proposal.repositories", { names: p.repositories.map((r) => (r.branch === null ? r.id : `${r.id} (${r.branch})`)).join(", ") })}
        </Text>
      )}
      {intent !== null && intent.departments.length > 0 && (
        <PlanDepartments intent={intent} selectedIds={activeDeptIds} onToggle={toggleDepartment} />
      )}
      {intent?.problems
        .filter((x) => x.departmentId === null || activeDeptIds.includes(x.departmentId))
        .map((x) => (
          <MessageBar key={`${x.code}-${x.departmentId ?? ""}-${x.missionId ?? ""}`} intent={x.blocking ? "warning" : "info"} layout="multiline">
            <MessageBarBody>{x.message}</MessageBarBody>
          </MessageBar>
        ))}
      {preview === null && open && <Spinner size="tiny" label={t("executive.proposal.checking")} />}
      {preview !== null && responsible !== null && (
        <Text size={200} className={s.muted}>
          {department !== null ? t("executive.proposal.responsibleDepartment", { who: responsible.employeeName, department: department.name }) : t("executive.proposal.responsible", { who: responsible.employeeName })} {t("executive.proposal.inert")}
        </Text>
      )}
      {preview !== null && responsible === null && <NobodyResponsible reason={preview.reason} />}
      {problem !== null && (
        <MessageBar intent="error" layout="multiline">
          <MessageBarBody>{problem}</MessageBarBody>
        </MessageBar>
      )}
      {duplicate !== null && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{duplicate}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.row}>
        <Button appearance="primary" disabled={busy || expected === null || !canAssign} onClick={() => void give()}>
          {busy ? t("executive.proposal.giving") : department !== null ? t("executive.proposal.giveTo", { name: department.name }) : t("executive.proposal.give")}
        </Button>
        {duplicate !== null && (
          <Button appearance="secondary" disabled={busy || expected === null || !canAssign} onClick={() => void give(true)}>
            {t("executive.proposal.giveAnyway")}
          </Button>
        )}
        <Button appearance="subtle" disabled={busy} onClick={() => void dismiss()}>
          {t("executive.proposal.dismiss")}
        </Button>
      </div>
    </section>
  );
}

// The departments a plan chose, each with its own contribution and deliverable, and why the CEO chose them.
// When multiple departments are proposed, the owner can uncheck any unneeded ones before giving the mission.
function PlanDepartments({ intent, selectedIds, onToggle }: { intent: ExecutiveIntent; selectedIds: readonly string[]; onToggle: (id: string, checked: boolean) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const selectable = intent.departments.length > 1;
  return (
    <div className={s.grid}>
      <Text size={200} weight="semibold">
        {selectedIds.length > 1 ? t("executive.proposal.planMulti") : t("executive.proposal.planSingle")}
      </Text>
      {selectable && (
        <Text size={200} className={s.muted}>
          {t("executive.proposal.planSelectHint")}
        </Text>
      )}
      {selectable ? (
        <ul className={s.checkItems}>
          {intent.departments.map((d) => {
            const checked = selectedIds.includes(d.id);
            return (
              <li key={d.id}>
                <Checkbox
                  checked={checked}
                  disabled={checked && selectedIds.length <= 1}
                  onChange={(_, data) => onToggle(d.id, data.checked === true)}
                  label={t("executive.proposal.planDepartment", { name: d.name, contribution: d.contribution, deliverable: d.deliverable })}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className={s.items}>
          {intent.departments.map((d) => (
            <li key={d.id}>
              <Text size={200}>{t("executive.proposal.planDepartment", { name: d.name, contribution: d.contribution, deliverable: d.deliverable })}</Text>
            </li>
          ))}
        </ul>
      )}
      {intent.rationale !== null && (
        <Text size={200} className={s.muted}>
          {t("executive.proposal.rationale", { text: intent.rationale })}
        </Text>
      )}
    </div>
  );
}

// (0.9.0) What of the owner's day it speaks of, each thing called and due as it is now. One they may not see now, or that
// left the list, is only said to be one.
function OfTheDay({ work }: { work: ExecutiveIntent["work"] }) {
  const { t } = useI18n();
  const s = useStyles();
  const keys = work.map((w) => w.key);
  const read = useTodayRead<TodayNamed>((signal) => today.named(keys, signal), [keys.join(",")], true);
  if (read.data === null && read.error === null) return <Spinner size="tiny" />;
  const { items = [], asOf = "", timezone = "UTC" } = read.data ?? {};
  return (
    <ul className={s.items} aria-label={t("executive.intent.work")}>
      {work.map(({ key, label }) => {
        const i = items.find((x) => x.key === key);
        const due = i === undefined ? null : untilText(i, momentIn(asOf, timezone), t);
        return (
          <li key={key}>
            {i === undefined ? <Text className={s.muted}>{`[${label}] ${t("today.ceo.plan.unnamed")}`}</Text> : <Link href={officeHref("today", key)}>{`[${label}] ${i.title}`}</Link>}
            {due !== null && (
              <Text size={200} className={s.muted}>
                {" "}
                — {due}
              </Text>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// What an answer IS beyond its words (0.8.2): the accepted records it stands on (history, with when each was accepted),
// the missions it follows up rather than proposing again, the question it waits on, a change only a person makes (and
// where), a plan of the owner's day (0.9.0), and what Orbit could not take from it. Nothing here acts: each is a link to where a person looks or acts.
export function IntentCard({ intent }: { intent: ExecutiveIntent }) {
  const { t } = useI18n();
  const s = useStyles();
  const empty = intent.records.length === 0 && intent.missions.length === 0 && intent.work.length === 0 && intent.dayPlan === null && intent.action === null && intent.question === null && intent.notes.length === 0;
  if (intent.kind === "DIRECT_ANSWER" && empty) return null;
  return (
    <section className={s.card} aria-label={t("executive.intent.title")}>
      <div className={s.head}>
        <Lightbulb20Regular />
        <Badge appearance="tint">{t(`executive.intent.kind.${intent.kind}`)}</Badge>
      </div>
      {intent.records.length > 0 && (
        <ul className={s.items} aria-label={t("executive.intent.records")}>
          {intent.records.map((r) => (
            <li key={r.id}>
              <Link href={r.href}>{`[${r.label}] ${r.title}`}</Link>
              <Text size={200} className={s.muted}>
                {" "}
                — {t("executive.intent.acceptedOn", { date: new Date(r.acceptedAt).toLocaleDateString() })}
              </Text>
            </li>
          ))}
        </ul>
      )}
      {intent.missions.length > 0 && (
        <ul className={s.items} aria-label={t("executive.intent.missions")}>
          {intent.missions.map((m) => (
            <li key={m.id}>
              <Link href={m.href}>{m.title}</Link>
              <Text size={200} className={s.muted}>
                {" "}
                — {m.state}
              </Text>
            </li>
          ))}
        </ul>
      )}
      {intent.work.length > 0 && <OfTheDay work={intent.work} />}
      {intent.dayPlan !== null && <PlanInChat id={intent.dayPlan} />}
      {intent.question !== null && <Text size={200}>{t("executive.intent.question", { text: intent.question })}</Text>}
      {intent.action !== null && (
        <MessageBar intent="info" layout="multiline">
          <MessageBarBody>
            {t("executive.intent.action", { summary: intent.action.summary })} <Link href={intent.action.href}>{t(`executive.intent.page.${intent.action.kind}`)}</Link>
          </MessageBarBody>
        </MessageBar>
      )}
      {intent.notes.map((n) => (
        <Text key={n} size={200} className={s.muted}>
          {n}
        </Text>
      ))}
    </section>
  );
}

// Why work cannot be given to the CEO now (no CEO, no department with a manager, a suspended appointment), and where a
// person changes that: the Office.
export function NobodyResponsible({ reason }: { reason: string | null }) {
  const { t } = useI18n();
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        {reason} <Link href="#/office">{t("executive.proposal.openOffice")}</Link>
      </MessageBarBody>
    </MessageBar>
  );
}

// A mission given from this conversation, as its own record says now (read again when the office says it moved).
export function MissionLinkCard({ missionId, title }: { missionId: string; title: string }) {
  const { t } = useI18n();
  const s = useStyles();
  const m = useOfficeRead<MissionDetail>(() => office.mission(missionId), [missionId], ["missions"], missionId);
  const root = m.data?.assignments.find((a) => a.parentId === null) ?? null;
  return (
    <section className={s.card} aria-label={title}>
      <div className={s.head}>
        <Briefcase20Regular />
        <Link href={`#/office/mission/${encodeURIComponent(missionId)}`}>{title}</Link>
      </div>
      {m.data === null ? (
        <Spinner size="tiny" />
      ) : (
        <div className={s.row}>
          {root ? (
            <StateBadge text={t("executive.mission.state", { state: root.state.toLowerCase().replace(/_/g, " ") })} state={root.state} />
          ) : (
            <Badge appearance="tint">{t("executive.mission.state", { state: m.data.state.toLowerCase().replace(/_/g, " ") })}</Badge>
          )}
          {root !== null && (
            <Text size={200} className={s.muted}>
              {root.employeeName}
              {root.reason !== null && root.reason !== "" ? ` — ${root.reason}` : ""}
            </Text>
          )}
        </div>
      )}
    </section>
  );
}
