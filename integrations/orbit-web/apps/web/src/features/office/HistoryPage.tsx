// EXECUTION HISTORY (0.8.2, Automation › Execution history): what each rule matching each event came to -- a mission
// made, an approval asked of the owner, or why nothing was started -- newest first, a page at a time, filtered by rule,
// event and state (the filters are kept in the address). One execution has an address of its own
// (#/office/automation/history/<id>): its event, its rule's revision, the grant it ran under, the mission or the
// approval, and the background work that carries it out, which the owner may try again once it has given up.
import { Button, Field, Link, Select, Spinner, Text, makeStyles } from "@fluentui/react-components";
import { Dismiss12Regular } from "@fluentui/react-icons";
import { TRIGGER_EXECUTION_STATES, type TriggerExecutionPage, type TriggerExecutionState, type TriggerExecutionView } from "@orbit-web/contracts";
import { useEffect, useState } from "react";
import { ScheduleIcon } from "../../components/SectionIcons";
import { hrefOf, officeHref, type OfficeKeep, type OfficeParams } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { useOfficeRead } from "./api";
import { automation, type ExecutionQuery } from "./automationApi";
import { ListsProblem, LoadMore, StateBadge, departmentName, nameIn, useAnswered, useAutomationLists, type AutomationLists, type Tone } from "./AutomationParts";
import { usePagedList } from "./pagedList";
import { AsOf, EmptyState, ProblemBar, problemOf, short, useOfficeStyles, when, type Problem } from "./parts";

const PAGE = 50;

export const EXECUTION_STATE_KEYS: Record<TriggerExecutionState, MessageKey> = {
  pending: "office.execution.state.pending",
  started: "office.execution.state.started",
  awaiting_approval: "office.execution.state.awaiting_approval",
  skipped: "office.execution.state.skipped",
  refused: "office.execution.state.refused",
  rejected: "office.execution.state.rejected",
  expired: "office.execution.state.expired",
  failed: "office.execution.state.failed",
};

const STATE_TONES: Record<TriggerExecutionState, Tone> = {
  pending: "informative",
  started: "success",
  awaiting_approval: "warning",
  skipped: "subtle",
  refused: "danger",
  rejected: "subtle",
  expired: "subtle",
  failed: "danger",
};

// What the background work that carries an execution out is doing, in words (a state the page does not know is shown as
// it is).
const JOB_KEYS: Record<string, MessageKey> = {
  ready: "office.execution.job.ready",
  leased: "office.execution.job.leased",
  retry_wait: "office.execution.job.retry_wait",
  dead: "office.execution.job.dead",
};

const isState = (v: string | undefined): v is TriggerExecutionState => v !== undefined && (TRIGGER_EXECUTION_STATES as readonly string[]).includes(v);

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0 },
  filters: { display: "flex", alignItems: "flex-end", gap: "12px", flexWrap: "wrap", minWidth: 0 },
  filter: { minWidth: "180px", maxWidth: "100%" },
});

// ---- one execution ------------------------------------------------------------------------------------------------------------

function ExecutionFacts({ x, lists }: { x: TriggerExecutionView; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <dl className={o.dl}>
      <dt className={o.dt}>{t("office.execution.facts.event")}</dt>
      <dd className={o.dd}>
        <Link href={officeHref("automation", "history", null, { event: x.eventId })}>{t("office.execution.eventLine", { type: x.eventType, source: x.sourceName, id: short(x.eventId, 8) })}</Link>
      </dd>
      <dt className={o.dt}>{t("office.execution.facts.rule")}</dt>
      <dd className={o.dd}>
        <Link href={officeHref("automation", "rules", x.ruleId)}>{t("office.execution.ruleLine", { name: x.ruleName, n: x.ruleRevision })}</Link>
      </dd>
      <dt className={o.dt}>{t("office.execution.facts.grant")}</dt>
      <dd className={o.dd}>
        <Link href={officeHref("automation", "grants", x.grantId)}>{x.grantName}</Link>
      </dd>
      <dt className={o.dt}>{t("office.execution.facts.template")}</dt>
      <dd className={o.dd}>{t("office.execution.templateLine", { name: nameIn(lists.templates, x.templateId, t("office.execution.unknownTemplate")), n: x.templateRevision })}</dd>
      <dt className={o.dt}>{t("office.execution.facts.department")}</dt>
      <dd className={o.dd}>{x.departmentId === null ? t("office.execution.noDepartment") : departmentName(lists.operations, x.departmentId, t("office.execution.unknownDepartment"))}</dd>
      <dt className={o.dt}>{t("office.execution.facts.depth")}</dt>
      <dd className={o.dd}>{x.causalDepth === 0 ? t("office.execution.depthOutside") : t("office.execution.depth", { n: x.causalDepth })}</dd>
      {x.missionId !== null && (
        <>
          <dt className={o.dt}>{t("office.execution.facts.mission")}</dt>
          <dd className={o.dd}>
            <Link href={officeHref("mission", x.missionId)}>{t("office.execution.openMission")}</Link>
          </dd>
        </>
      )}
      {x.approvalId !== null && (
        <>
          <dt className={o.dt}>{t("office.execution.facts.approval")}</dt>
          <dd className={o.dd}>
            <Link href={hrefOf({ view: { view: "governance", page: "approvals", item: x.approvalId }, settings: null })}>{t("office.execution.openApproval")}</Link>
          </dd>
        </>
      )}
      {x.reason !== null && (
        <>
          <dt className={o.dt}>{t("office.execution.facts.reason")}</dt>
          <dd className={o.dd}>
            {x.reason.message}{" "}
            <Text size={200} className={o.mono}>
              {x.reason.code}
            </Text>
          </dd>
        </>
      )}
      {x.decisionId !== null && (
        <>
          <dt className={o.dt}>{t("office.execution.facts.decision")}</dt>
          <dd className={o.dd}>
            <Text size={200} className={o.mono} title={x.decisionId}>
              {short(x.decisionId)}
            </Text>
          </dd>
        </>
      )}
      {x.job !== null && (
        <>
          <dt className={o.dt}>{t("office.execution.facts.job")}</dt>
          <dd className={o.dd}>
            {t("office.execution.jobLine", { state: JOB_KEYS[x.job.state] !== undefined ? t(JOB_KEYS[x.job.state] as MessageKey) : x.job.state, n: x.job.attempts })}
            {x.job.lastError !== null && (
              <>
                {" · "}
                {t("office.execution.lastError", { error: x.job.lastError })}
              </>
            )}
          </dd>
        </>
      )}
      <dt className={o.dt}>{t("office.execution.facts.times")}</dt>
      <dd className={o.dd}>{x.decidedAt === null ? t("office.execution.createdOnly", { when: when(x.createdAt) }) : t("office.execution.createdDecided", { created: when(x.createdAt), decided: when(x.decidedAt) })}</dd>
    </dl>
  );
}

function ExecutionCard({ x, lists, onChanged, own = false }: { x: TriggerExecutionView; lists: AutomationLists; onChanged: (x: TriggerExecutionView) => void; own?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const retry = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await automation.retry(x.id));
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  const label = t("office.execution.aria", { rule: x.ruleName, type: x.eventType });
  return (
    <li className={o.item} aria-label={label}>
      <div className={s.head}>
        <div className={s.grow}>
          {own ? (
            <Text weight="semibold">{t("office.execution.title", { rule: x.ruleName, type: x.eventType })}</Text>
          ) : (
            <Link href={officeHref("automation", "history", x.id)}>
              <Text weight="semibold">{t("office.execution.title", { rule: x.ruleName, type: x.eventType })}</Text>
            </Link>
          )}{" "}
          <Text size={200} className={o.muted}>
            {when(x.createdAt)}
          </Text>
        </div>
        <StateBadge tone={STATE_TONES[x.state]}>{t(EXECUTION_STATE_KEYS[x.state])}</StateBadge>
        {x.job?.state === "dead" && (
          <Button size="small" className={o.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy} onClick={() => void retry()}>
            {t("office.execution.retry")}
          </Button>
        )}
      </div>
      <ProblemBar problem={problem} />
      <ExecutionFacts x={x} lists={lists} />
    </li>
  );
}

// ---- the pages ---------------------------------------------------------------------------------------------------------------

function OneExecution({ id, lists }: { id: string; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const one = useOfficeRead<TriggerExecutionView>((signal) => automation.execution(id, signal), [id], ["automation"]);
  const all = <Link href={officeHref("automation", "history")}>{t("office.execution.allLink")}</Link>;
  if (one.data === null)
    return one.error !== null ? (
      <div className={o.stack}>
        <ProblemBar problem={{ text: one.errorCode === "not_found" ? t("office.execution.notFound") : one.error, stale: false }} />
        <div>{all}</div>
      </div>
    ) : (
      <Spinner label={t("office.execution.reading")} />
    );
  return (
    <div className={o.stack}>
      <div className={o.between}>
        {all}
        <AsOf at={one.loadedAt} refreshError={one.refreshError} />
      </div>
      <ul className={o.list}>
        <ExecutionCard x={one.data} lists={lists} own onChanged={one.set} />
      </ul>
    </div>
  );
}

// One query's executions, a page at a time: the pages loaded are read again whenever the first is.
function Executions({ first, query, filtered, lists }: { first: TriggerExecutionPage; query: ExecutionQuery; filtered: boolean; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: TriggerExecutionPage) => p.items,
    cursorOf: (p: TriggerExecutionPage) => p.nextCursor,
    fetchPage: (cursor, signal) => automation.executions({ ...query, cursor, limit: PAGE }, signal),
    idOf: (x: TriggerExecutionView) => x.id,
  });
  const answered = useAnswered<TriggerExecutionView>();
  const items = answered.over(paged.items);
  return (
    <>
      {items.length === 0 ? (
        <EmptyState icon={<ScheduleIcon size={22} />} tone="teal" title={filtered ? t("office.execution.noneFiltered") : t("office.execution.emptyTitle")} body={filtered ? undefined : t("office.execution.emptyBody")} />
      ) : (
        <ul className={o.list} aria-label={t("office.execution.listAria")}>
          {items.map((x) => (
            <ExecutionCard key={x.id} x={x} lists={lists} onChanged={answered.answer} />
          ))}
        </ul>
      )}
      <LoadMore paged={paged} label={t("office.execution.more")} />
    </>
  );
}

function History({ params, keep, lists }: { params: OfficeParams | null; keep?: OfficeKeep; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [ruleId, setRuleId] = useState(params?.rule ?? "");
  const [eventId, setEventId] = useState(params?.event ?? "");
  const [state, setState] = useState<TriggerExecutionState | "">(isState(params?.state) ? params.state : "");
  // The filters shown are in the address, written in place: Back from a mission or a reload come back to them.
  useEffect(() => {
    keep?.({ rule: ruleId === "" ? undefined : ruleId, event: eventId === "" ? undefined : eventId, state: state === "" ? undefined : state });
  }, [ruleId, eventId, state, keep]);
  const query: ExecutionQuery = { ruleId: ruleId || null, eventId: eventId || null, state: state || null };
  // Another query is another list: nothing of the one before is shown meanwhile, nor kept for when it comes back.
  const first = useOfficeRead<TriggerExecutionPage>((signal) => automation.executions({ ...query, limit: PAGE }, signal), [ruleId, eventId, state], ["automation"], null, { keepPrevious: false });
  const rules = lists.rules ?? [];
  const filtered = ruleId !== "" || eventId !== "" || state !== "";
  return (
    <>
      <div className={s.filters} role="group" aria-label={t("office.execution.filtersAria")}>
        <Field label={t("office.execution.filterRule")} className={s.filter}>
          <Select value={ruleId} onChange={(_, v) => setRuleId(v.value)}>
            <option value="">{t("office.execution.allRules")}</option>
            {ruleId !== "" && !rules.some((r) => r.id === ruleId) && <option value={ruleId}>{t("office.execution.thisRule")}</option>}
            {rules.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("office.execution.filterState")} className={s.filter}>
          <Select value={state} onChange={(_, v) => setState(isState(v.value) ? v.value : "")}>
            <option value="">{t("office.execution.allStates")}</option>
            {TRIGGER_EXECUTION_STATES.map((x) => (
              <option key={x} value={x}>
                {t(EXECUTION_STATE_KEYS[x])}
              </option>
            ))}
          </Select>
        </Field>
        {eventId !== "" && (
          <Button size="small" className={o.touch} icon={<Dismiss12Regular />} iconPosition="after" aria-label={t("office.execution.clearEventAria", { id: short(eventId, 8) })} onClick={() => setEventId("")}>
            {t("office.execution.eventFilter", { id: short(eventId, 8) })}
          </Button>
        )}
        <AsOf at={first.loadedAt} refreshError={first.refreshError} />
      </div>
      {first.data === null ? (
        first.error !== null ? (
          <ProblemBar problem={{ text: first.error, stale: false }} />
        ) : (
          <Spinner label={t("office.execution.readingAll")} />
        )
      ) : (
        <Executions key={`${ruleId}|${eventId}|${state}`} first={first.data} query={query} filtered={filtered} lists={lists} />
      )}
    </>
  );
}

export function HistoryPage({ id, params = null, keep }: { id: string | null; params?: OfficeParams | null; keep?: OfficeKeep }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const lists = useAutomationLists({ rules: true, templates: true, departments: true });
  return (
    <div className={o.page}>
      <Text size={200} className={o.muted}>
        {t("office.execution.intro")}
      </Text>
      <ListsProblem lists={lists} />
      {id !== null ? <OneExecution key={id} id={id} lists={lists} /> : <History params={params} keep={keep} lists={lists} />}
    </div>
  );
}
