// TRIGGER RULES (0.8.2, Automation › Trigger rules): which events of which source start work, and what work -- a
// template's revision, its input taken from the event or written by the owner -- under which automation grant. A rule is
// tried on an event before it is trusted: a simulation says what it would do with one, deciding nothing and writing
// nothing. A change of what it says is a new revision; a rule takes the events received from when it is made, and
// retired is for ever. One rule has an address of its own (#/office/automation/rules/<id>).
//
// (0.9.0, F7) A rule about reviews that wait for the owner is one of them, with a form of its own (../reviews/ReviewRule.tsx)
// that makes what it stands on with it; what that form does not ask for stays on the form every rule has.
import { Button, Checkbox, Field, Input, Link, MessageBar, MessageBarBody, Radio, RadioGroup, Select, Spinner, Text, Textarea, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { Add16Regular, Delete16Regular, Edit16Regular } from "@fluentui/react-icons";
import {
  AUTOMATION_LIMITS,
  CONDITION_OPS,
  OWN_EVENT_TYPES,
  REVIEW_EVENT_TYPE,
  checkConditions,
  checkCreateTriggerRule,
  checkSimulateRule,
  checkTriggerRuleDocument,
  checkUpdateTriggerRule,
  inputMappingProblems,
  type ConditionGroup,
  type ConditionNode,
  type ConditionOp,
  type CompanyAccess,
  type ConditionValue,
  type EventSourceKind,
  type FieldCondition,
  type IncomingEventPage,
  type InputSource,
  type MissionTarget,
  type MissionTemplateRevisionView,
  type RuleSimulation,
  type SimulateRuleRequest,
  type TemplateInputField,
  type TemplateInputSchema,
  type TriggerRuleDocument,
  type TriggerRuleState,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import { useMemo, useState } from "react";
import { ScheduleIcon } from "../../components/SectionIcons";
import { officeHref } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { isStale } from "../../services/api";
import { TryReviewRule } from "../reviews/ReviewOutlook";
import { ReviewRuleForm, ReviewTermsFacts } from "../reviews/ReviewRule";
import { TeamsRuleNote } from "../teams/Listening";
import { useOpener, useStepped } from "../today/keyboard";
import { office, useOfficeRead } from "./api";
import { automation } from "./automationApi";
import { Confirm, ListsProblem, READING, Revisions, RevisionsToggle, StateBadge, departmentName, nameIn, useAutomationLists, withRecord, type AutomationLists, type Tone } from "./AutomationParts";
import { GRANT_STATE_KEYS, limitsText } from "./GrantsPage";
import { AsOf, EmptyState, ProblemBar, problemOf, short, useOfficeStyles, when, type Problem } from "./parts";
import { KIND_KEYS } from "./SourcesPage";
import { fieldText, targetText } from "./TemplatesPage";

type T = (k: MessageKey, v?: Record<string, string | number>) => string;

const L = AUTOMATION_LIMITS;

const STATE_KEYS: Record<TriggerRuleState, MessageKey> = { enabled: "office.rule.state.enabled", disabled: "office.rule.state.disabled", retired: "office.rule.state.retired" };
const STATE_TONES: Record<TriggerRuleState, Tone> = { enabled: "success", disabled: "subtle", retired: "danger" };

const OP_KEYS: Record<ConditionOp, MessageKey> = {
  eq: "office.rule.op.eq",
  neq: "office.rule.op.neq",
  in: "office.rule.op.in",
  contains: "office.rule.op.contains",
  startsWith: "office.rule.op.startsWith",
  exists: "office.rule.op.exists",
  gt: "office.rule.op.gt",
  lt: "office.rule.op.lt",
};

// Where the event type a source's events carry is read from, said on the form.
const TYPES_HINT_KEYS: Record<EventSourceKind, MessageKey> = {
  generic_webhook: "office.rule.form.typesHint.generic_webhook",
  github: "office.rule.form.typesHint.github",
  azure_devops: "office.rule.form.typesHint.azure_devops",
  internal: "office.rule.form.typesHint.internal",
  email: "office.rule.form.typesHint.email",
  microsoft_teams: "office.rule.form.typesHint.microsoft_teams",
};

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0 },
  problems: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
  bullets: { marginTop: "2px", marginBottom: 0, paddingLeft: "18px" },
  // Takes the keyboard when it takes the place of what was pressed; the ring would only be around all of it.
  form: { listStyleType: "none", minWidth: 0, outlineStyle: "none" },
  box: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  condRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 2fr) auto",
    gap: "8px",
    alignItems: "end",
    "@media (max-width: 719px)": { gridTemplateColumns: "1fr" },
  },
});

// ---- what a rule says, in words -----------------------------------------------------------------------------------------

export function durationText(seconds: number, t: T): string {
  if (seconds === 0) return t("office.rule.cooldownNone");
  if (seconds % 3600 === 0) return t("office.rule.hours", { n: seconds / 3600 });
  if (seconds % 60 === 0) return t("office.rule.minutes", { n: seconds / 60 });
  return t("office.rule.seconds", { n: seconds });
}

const valueText = (v: ConditionValue | ConditionValue[]): string => (Array.isArray(v) ? v.map((x) => JSON.stringify(x)).join(", ") : JSON.stringify(v));

function conditionText(c: FieldCondition, t: T): string {
  if (c.op === "exists") return t(c.value === false ? "office.rule.cond.absent" : "office.rule.cond.present", { field: c.field });
  return t("office.rule.cond.line", { field: c.field, op: t(OP_KEYS[c.op]), value: valueText(c.value) });
}

const membersOf = (g: ConditionGroup): { word: "all" | "any"; nodes: ConditionNode[] } => ("all" in g ? { word: "all", nodes: g.all } : { word: "any", nodes: g.any });

function nodeText(n: ConditionNode, t: T): string {
  if ("field" in n) return conditionText(n, t);
  const { word, nodes } = membersOf(n);
  return t(word === "all" ? "office.rule.cond.allOf" : "office.rule.cond.anyOf", { list: nodes.map((x) => nodeText(x, t)).join("; ") });
}

function Conditions({ group }: { group: ConditionGroup }) {
  const { t } = useI18n();
  const s = useStyles();
  const { word, nodes } = membersOf(group);
  if (nodes.length === 0) return <>{word === "all" ? t("office.rule.cond.none") : t("office.rule.cond.never")}</>;
  return (
    <>
      {word === "all" ? t("office.rule.cond.every") : t("office.rule.cond.some")}
      <ul className={s.bullets}>
        {nodes.map((n, i) => (
          // A rule's conditions are a fixed list: their place is who they are.
          <li key={i}>{nodeText(n, t)}</li>
        ))}
      </ul>
    </>
  );
}

const inputLine = (name: string, src: InputSource, t: T): string => ("from" in src ? t("office.rule.inputFrom", { name, field: src.from }) : t("office.rule.inputValue", { name, value: JSON.stringify(src.value) }));

// ---- a rule, as a card says it --------------------------------------------------------------------------------------------

// The company's repositories by name, asked for once a rule that names some is shown.
function useRepositoryNames(rules: readonly TriggerRuleView[] | null): ReadonlyMap<string, string> | null {
  const wanted = rules?.some((r) => r.document.review !== null) ?? false;
  const { data } = useOfficeRead<CompanyAccess>(wanted ? (signal) => office.companyAccess(signal) : null, [wanted], ["roster"]);
  return useMemo(() => (data === null ? null : new Map(data.repositories.map((r) => [r.id, r.fullName]))), [data]);
}

const saysNothing = (g: ConditionGroup): boolean => "all" in g && g.all.length === 0;

function RuleFacts({ rule, lists, names }: { rule: TriggerRuleView; lists: AutomationLists; names: ReadonlyMap<string, string> | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const d = rule.document;
  const template = lists.templates?.find((x) => x.id === d.templateId);
  const grant = lists.grants?.find((x) => x.id === d.grantId);
  const inputs = Object.entries(d.input);
  // What the work of a rule about reviews is given is the same for all of them: said here is what its owner chose.
  const about = d.review;
  return (
    <dl className={o.dl}>
      {rule.description !== "" && (
        <>
          <dt className={o.dt}>{t("office.rule.facts.description")}</dt>
          <dd className={o.dd}>{rule.description}</dd>
        </>
      )}
      {about !== null ? (
        <ReviewTermsFacts terms={about} names={names} />
      ) : (
        <>
          <dt className={o.dt}>{t("office.rule.facts.takes")}</dt>
          <dd className={o.dd}>{t("office.rule.takes", { types: d.eventTypes.join(", "), source: nameIn(lists.sources, d.sourceId, t("office.rule.unknownSource")) })}</dd>
        </>
      )}
      {(about === null || !saysNothing(d.conditions)) && (
        <>
          <dt className={o.dt}>{t(about === null ? "office.rule.facts.conditions" : "reviews.facts.conditions")}</dt>
          <dd className={o.dd}>
            <Conditions group={d.conditions} />
          </dd>
        </>
      )}
      <dt className={o.dt}>{t("office.rule.facts.makes")}</dt>
      <dd className={o.dd}>
        {t("office.rule.makes", { template: nameIn(lists.templates, d.templateId, t("office.rule.unknownTemplate")), n: d.templateRevision })}
        {template !== undefined && template.revision > d.templateRevision && <> · {t("office.rule.newerRevision", { n: template.revision })}</>}
      </dd>
      {about === null && (
        <>
          <dt className={o.dt}>{t("office.rule.facts.input")}</dt>
          <dd className={o.dd}>
            {inputs.length === 0 ? (
              t("office.rule.noInput")
            ) : (
              <ul className={s.bullets}>
                {inputs.map(([name, src]) => (
                  <li key={name}>{inputLine(name, src, t)}</li>
                ))}
              </ul>
            )}
          </dd>
        </>
      )}
      <dt className={o.dt}>{t("office.rule.facts.grant")}</dt>
      <dd className={o.dd}>
        {grant === undefined ? (
          lists.grants === null ? READING : t("office.rule.unknownGrant")
        ) : (
          <Link href={officeHref("automation", "grants", grant.id)}>{grant.state === "active" ? grant.name : t("office.rule.grantNotActive", { name: grant.name, state: t(GRANT_STATE_KEYS[grant.state]) })}</Link>
        )}
      </dd>
      {about !== null && grant !== undefined && (
        <>
          <dt className={o.dt}>{t("reviews.facts.limits")}</dt>
          <dd className={o.dd}>{limitsText(grant.scope.limits, t)}</dd>
        </>
      )}
      {(about === null || d.cooldownSeconds > 0) && (
        <>
          <dt className={o.dt}>{t("office.rule.facts.cooldown")}</dt>
          <dd className={o.dd}>{durationText(d.cooldownSeconds, t)}</dd>
        </>
      )}
      <dt className={o.dt}>{t("office.rule.facts.lastStarted")}</dt>
      <dd className={o.dd}>{rule.lastStartedAt === null ? t("office.rule.neverStarted") : when(rule.lastStartedAt)}</dd>
    </dl>
  );
}

interface CardProps {
  rule: TriggerRuleView;
  lists: AutomationLists;
  names: ReadonlyMap<string, string> | null;
  onChanged: (r: TriggerRuleView) => void;
  onReload: () => void;
  own?: boolean;
}

function RuleCard({ rule, lists, names, onChanged, onReload, own = false }: CardProps) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  // "full": a rule about reviews, on the form every rule has.
  const [mode, setMode] = useState<"view" | "edit" | "full" | "retire" | "try">("view");
  const about = rule.document.review !== null;
  const writing = mode === "edit" || mode === "full";
  const form = useStepped<HTMLLIElement>(writing ? mode : "card");
  const edit = useOpener(writing);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const move = async (state: TriggerRuleState) => {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await automation.updateRule(rule, { state }));
      setMode("view");
    } catch (err) {
      setProblem(problemOf(err, t("office.rule.stale")));
      if (isStale(err)) onReload();
    } finally {
      setBusy(false);
    }
  };
  if (writing) {
    const done = {
      initial: rule,
      onSaved: async (saved: TriggerRuleView) => {
        // What a rule about reviews stands on may have been made anew with it.
        if (about) await lists.reload();
        onChanged(saved);
        setMode("view");
      },
      onCancel: () => setMode("view"),
    };
    return (
      <li ref={form} tabIndex={-1} className={s.form}>
        {about && mode === "edit" ? <ReviewRuleForm {...done} onFull={() => setMode("full")} /> : <RuleForm {...done} onSaved={(saved) => void done.onSaved(saved)} lists={lists} />}
      </li>
    );
  }
  const live = rule.state !== "retired";
  return (
    <li className={o.item} aria-label={rule.name}>
      <div className={s.head}>
        <div className={s.grow}>
          {own ? (
            <Text weight="semibold">{rule.name}</Text>
          ) : (
            <Link href={officeHref("automation", "rules", rule.id)}>
              <Text weight="semibold">{rule.name}</Text>
            </Link>
          )}{" "}
          <Text size={200} className={o.muted}>
            {t("office.automation.revision", { n: rule.revision })}
          </Text>
        </div>
        <StateBadge tone={STATE_TONES[rule.state]}>{t(STATE_KEYS[rule.state])}</StateBadge>
        {live && (
          <>
            <Button ref={edit} size="small" className={o.touch} icon={<Edit16Regular />} disabled={busy} onClick={() => setMode("edit")}>
              {t("office.automation.edit")}
            </Button>
            <Button size="small" className={o.touch} disabled={busy} onClick={() => void move(rule.state === "enabled" ? "disabled" : "enabled")}>
              {rule.state === "enabled" ? t("office.rule.disable") : t("office.rule.enable")}
            </Button>
            <Button size="small" className={o.touch} disabled={busy} aria-expanded={mode === "try"} onClick={() => setMode(mode === "try" ? "view" : "try")}>
              {t(about ? "reviews.rule.show" : "office.rule.try.open")}
            </Button>
            <Button size="small" className={o.touch} disabled={busy} onClick={() => setMode("retire")}>
              {t("office.rule.retire")}
            </Button>
          </>
        )}
      </div>
      {mode === "retire" && (
        <Confirm
          title={t("office.rule.retireTitle", { name: rule.name })}
          body={t("office.rule.retireBody")}
          confirm={t("office.rule.retireConfirm", { name: rule.name })}
          busy={busy}
          onConfirm={() => void move("retired")}
          onCancel={() => setMode("view")}
        />
      )}
      <ProblemBar problem={problem} />
      <RuleFacts rule={rule} lists={lists} names={names} />
      <div>
        <Link href={officeHref("automation", "history", null, { rule: rule.id })}>{t("office.rule.whatItStarted")}</Link>
      </div>
      {mode === "try" && (about ? <TryReviewRule rule={rule} onClose={() => setMode("view")} /> : <TryRule document={rule.document} lists={lists} onClose={() => setMode("view")} />)}
      <RevisionsToggle>
        <Revisions
          load={(signal) => automation.ruleRevisions(rule.id, signal)}
          recordId={rule.id}
          version={rule.version}
          name={rule.name}
          what={(r) => t("office.rule.revisionWhat", { types: r.document.eventTypes.join(", "), template: nameIn(lists.templates, r.document.templateId, t("office.rule.unknownTemplate")), n: r.document.templateRevision })}
        />
      </RevisionsToggle>
    </li>
  );
}

// ---- trying a rule on an event ---------------------------------------------------------------------------------------------

const POLICY_KEYS: Record<"allow" | "deny" | "require_approval", MessageKey> = {
  allow: "office.rule.try.policy.allow",
  deny: "office.rule.try.policy.deny",
  require_approval: "office.rule.try.policy.require_approval",
};

function headlineOf(sim: RuleSimulation, t: T): { intent: "success" | "warning" | "info"; text: string } {
  if (!sim.typeMatched) return { intent: "info", text: t("office.rule.try.typeMissed", { type: sim.event.type }) };
  if (!sim.conditionsHold) return { intent: "info", text: t("office.rule.try.conditionsMissed") };
  const startable = sim.blockers.length === 0 && sim.input.ok && sim.mission !== null && sim.policy !== null && sim.policy.verdict !== "deny";
  if (!startable) return { intent: "warning", text: t("office.rule.try.matchedBlocked") };
  if (sim.policy?.verdict === "require_approval") return { intent: "success", text: t("office.rule.try.wouldAsk", { title: sim.mission?.title ?? "" }) };
  return { intent: "success", text: t("office.rule.try.wouldStart", { title: sim.mission?.title ?? "" }) };
}

const projectedText = (v: unknown): string => JSON.stringify(v);

function SimulationResult({ sim, lists }: { sim: RuleSimulation; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [fields, setFields] = useState(false);
  const head = headlineOf(sim, t);
  const entries = Object.entries(sim.event.projection);
  return (
    <section className={o.stack} aria-label={t("office.rule.try.resultAria")}>
      <MessageBar intent={head.intent}>
        <MessageBarBody>{head.text}</MessageBarBody>
      </MessageBar>
      <dl className={o.dl}>
        <dt className={o.dt}>{t("office.rule.try.event")}</dt>
        <dd className={o.dd}>{sim.event.id === null ? t("office.rule.try.sampleEvent", { type: sim.event.type }) : t("office.rule.try.recordedEvent", { type: sim.event.type, id: short(sim.event.id) })}</dd>
        <dt className={o.dt}>{t("office.rule.try.type")}</dt>
        <dd className={o.dd}>{sim.typeMatched ? t("office.rule.try.typeTaken") : t("office.rule.try.typeNotTaken")}</dd>
        <dt className={o.dt}>{t("office.rule.try.conditions")}</dt>
        <dd className={o.dd}>
          {sim.trace.length === 0 ? (
            t("office.rule.try.noConditions")
          ) : (
            <ul className={s.bullets}>
              {sim.trace.map((c, i) => (
                // The trace is a fixed list, in the rule's order.
                <li key={i}>
                  {t(c.holds ? "office.rule.try.holds" : "office.rule.try.doesNotHold", {
                    condition: conditionText(c, t),
                    actual: c.present ? projectedText(c.actual) : t("office.rule.try.nothing"),
                  })}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt className={o.dt}>{t("office.rule.try.input")}</dt>
        <dd className={o.dd}>
          {sim.input.ok ? (
            Object.keys(sim.input.value).length === 0 ? (
              t("office.rule.noInput")
            ) : (
              <ul className={s.bullets}>
                {Object.entries(sim.input.value).map(([k, v]) => (
                  <li key={k}>{t("office.rule.inputValue", { name: k, value: JSON.stringify(v) })}</li>
                ))}
              </ul>
            )
          ) : (
            <ul className={s.bullets}>
              {sim.input.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </dd>
        <dt className={o.dt}>{t("office.rule.try.mission")}</dt>
        <dd className={o.dd}>
          {sim.mission === null
            ? t("office.rule.try.noMission")
            : t("office.rule.try.missionLine", {
                title: sim.mission.title,
                n: sim.mission.templateRevision,
                target: targetText(sim.mission.target, { operations: lists.operations }, t),
                department: departmentName(lists.operations, sim.mission.departmentId, t("office.rule.try.noDepartment")),
              })}
        </dd>
        <dt className={o.dt}>{t("office.rule.try.policy")}</dt>
        <dd className={o.dd}>
          {sim.policy === null ? (
            t("office.rule.try.policy.none")
          ) : (
            <>
              {t(POLICY_KEYS[sim.policy.verdict])}
              {sim.policy.reasonCodes.length > 0 && (
                <>
                  {" "}
                  <Text size={200} className={o.mono}>
                    {sim.policy.reasonCodes.join(", ")}
                  </Text>
                </>
              )}
            </>
          )}
        </dd>
        {sim.blockers.length > 0 && (
          <>
            <dt className={o.dt}>{t("office.rule.try.blockers")}</dt>
            <dd className={o.dd}>
              <ul className={s.bullets}>
                {sim.blockers.map((b, i) => (
                  <li key={`${i}:${b}`}>{b}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
      <div>
        <Button size="small" appearance="subtle" className={o.touch} aria-expanded={fields} onClick={() => setFields((v) => !v)}>
          {fields ? t("office.rule.try.hideFields") : t("office.rule.try.showFields", { n: entries.length })}
        </Button>
      </div>
      {fields && (
        <ul className={o.list} aria-label={t("office.rule.try.fieldsAria")}>
          {entries.map(([k, v]) => (
            <li key={k}>
              <Text size={200} className={o.mono}>
                {k} = {projectedText(v)}
              </Text>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// A rule document tried on an event of its source -- one recorded, or a sample the owner writes.
function TryRule({ document, lists, onClose }: { document: TriggerRuleDocument; lists: AutomationLists; onClose: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const recent = useOfficeRead<IncomingEventPage>((signal) => automation.events({ sourceId: document.sourceId, limit: 25 }, signal), [document.sourceId], ["automation"]);
  const events = recent.data?.items ?? [];
  const [mode, setMode] = useState<"recorded" | "sample">("recorded");
  const [picked, setPicked] = useState("");
  const [type, setType] = useState(document.eventTypes[0] ?? "");
  const [payload, setPayload] = useState("{\n}");
  const [result, setResult] = useState<RuleSimulation | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  // The event tried by default: the newest of a type the rule takes, else the newest.
  const eventId = picked !== "" ? picked : (events.find((e) => document.eventTypes.includes(e.eventType))?.id ?? events[0]?.id ?? "");
  const recorded = mode === "recorded" && recent.data !== null && events.length > 0;
  const run = async () => {
    let event: SimulateRuleRequest["event"];
    if (recorded) event = { id: eventId };
    else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        setProblems([t("office.rule.try.payloadInvalid")]);
        return;
      }
      event = { type: type.trim(), payload: parsed as Record<string, unknown> };
    }
    const checked = checkSimulateRule({ document, event });
    setProblems(checked.ok ? [] : checked.errors);
    if (!checked.ok) return;
    setBusy(true);
    setProblem(null);
    try {
      setResult(await automation.simulate(checked.value));
    } catch (err) {
      setResult(null);
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={s.box} aria-label={t("office.rule.try.title")}>
      <Text weight="semibold">{t("office.rule.try.title")}</Text>
      <Text size={200} className={o.muted}>
        {t("office.rule.try.intro")}
      </Text>
      {recent.data === null && recent.error === null ? (
        <Spinner size="tiny" label={t("office.rule.try.readingEvents")} />
      ) : (
        <RadioGroup layout="horizontal" value={recorded ? "recorded" : "sample"} aria-label={t("office.rule.try.whichAria")} onChange={(_, v) => setMode(v.value as "recorded" | "sample")}>
          <Radio value="recorded" disabled={events.length === 0} label={events.length === 0 ? t("office.rule.try.noRecorded") : t("office.rule.try.recorded")} />
          <Radio value="sample" label={t("office.rule.try.sample")} />
        </RadioGroup>
      )}
      {recent.error !== null && <ProblemBar problem={{ text: recent.error, stale: false }} />}
      {recorded ? (
        <Field label={t("office.rule.try.pick")}>
          <Select value={eventId} onChange={(_, v) => setPicked(v.value)}>
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {t("office.rule.try.eventOption", { type: e.eventType, when: when(e.receivedAt), id: short(e.id, 8) })}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <>
          <Field label={t("office.rule.try.sampleType")}>
            <Input value={type} maxLength={L.eventTypeLength} onChange={(_, v) => setType(v.value)} />
          </Field>
          <Field label={t("office.rule.try.samplePayload")} hint={t("office.rule.try.samplePayloadHint")}>
            <Textarea value={payload} resize="vertical" rows={6} className={o.mono} onChange={(_, v) => setPayload(v.value)} />
          </Field>
        </>
      )}
      {problems.length > 0 && (
        <MessageBar intent="error" layout="multiline">
          <MessageBarBody>
            {t("office.automation.problems")}
            <ul className={s.problems}>
              {problems.map((p, i) => (
                <li key={`${i}:${p}`}>{p}</li>
              ))}
            </ul>
          </MessageBarBody>
        </MessageBar>
      )}
      <ProblemBar problem={problem} />
      <div className={o.row}>
        <Button appearance="primary" className={o.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy || (recorded && eventId === "")} onClick={() => void run()}>
          {t("office.rule.try.run")}
        </Button>
        <Button className={o.touch} disabled={busy} onClick={onClose}>
          {t("office.rule.try.close")}
        </Button>
      </div>
      {result !== null && <SimulationResult sim={result} lists={lists} />}
    </section>
  );
}

// ---- the form (a new rule, or a change of one) ---------------------------------------------------------------------------

// What a condition's value is, as the form writes it.
type ValueKind = "text" | "number" | "boolean";

interface CondRow {
  key: number;
  field: string;
  op: ConditionOp;
  kind: ValueKind;
  // One value; the values of `in`, one a line; "true" or "false".
  text: string;
}

interface InputDraft {
  mode: "event" | "value" | "unset";
  from: string;
  value: string;
}

interface RuleDraft {
  name: string;
  description: string;
  enabled: boolean;
  sourceId: string;
  eventTypes: string;
  match: "all" | "any";
  rows: CondRow[];
  // Conditions written as JSON (groups in groups, or values the rows cannot say); null: the rows.
  json: string | null;
  templateId: string;
  // null: the template's current revision.
  templateRevision: number | null;
  input: Record<string, InputDraft>;
  grantId: string;
  cooldown: string;
}

let rowKeys = 0;
const newKey = (): number => (rowKeys += 1);

const kindOf = (v: ConditionValue): ValueKind => (typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "text");
const LINE_BREAK = /[\r\n]/;
// The operators whose value is always of one kind.
const OP_KIND: Partial<Record<ConditionOp, ValueKind>> = { exists: "boolean", gt: "number", lt: "number", startsWith: "text" };

// A condition as a row of the form (null: the rows cannot say it -- values of more than one kind, or a text the form
// would change -- so the conditions are written as JSON).
function rowOf(c: FieldCondition): CondRow | null {
  if (c.op === "exists") return { key: newKey(), field: c.field, op: c.op, kind: "boolean", text: c.value === false ? "false" : "true" };
  const values = Array.isArray(c.value) ? c.value : [c.value];
  const kind = kindOf(values[0] ?? "");
  const unsayable = (x: ConditionValue): boolean => kindOf(x) !== kind || (typeof x === "string" && (LINE_BREAK.test(x) || (c.op === "in" && (x === "" || x.trim() !== x))));
  if (values.some(unsayable)) return null;
  return { key: newKey(), field: c.field, op: c.op, kind, text: values.map(String).join("\n") };
}

function rowsOf(g: ConditionGroup): { match: "all" | "any"; rows: CondRow[] } | null {
  const { word, nodes } = membersOf(g);
  const rows: CondRow[] = [];
  for (const n of nodes) {
    const row = "field" in n ? rowOf(n) : null;
    if (row === null) return null;
    rows.push(row);
  }
  return { match: word, rows };
}

const valueOf = (kind: ValueKind, text: string): ConditionValue => (kind === "number" ? (text.trim() === "" ? Number.NaN : Number(text.trim())) : kind === "boolean" ? text !== "false" : text);

function conditionOfRow(r: CondRow): FieldCondition {
  const field = r.field.trim();
  if (r.op === "exists") return { field, op: r.op, value: r.text !== "false" };
  if (r.op === "in")
    return {
      field,
      op: r.op,
      value: r.text
        .split("\n")
        .map((x) => x.trim())
        .filter((x) => x !== "")
        .map((x) => valueOf(r.kind, x)),
    };
  return { field, op: r.op, value: valueOf(OP_KIND[r.op] ?? r.kind, r.text) };
}

const groupOfRows = (d: RuleDraft): ConditionGroup => {
  const nodes = d.rows.map(conditionOfRow);
  return d.match === "all" ? { all: nodes } : { any: nodes };
};

// A row given another operator: a kind it fixes, a value of the new kind starts empty, and a list's values become one value
// only when the list held one (the one-line field would hide the line breaks of more, and still send them).
function withOp(r: CondRow, op: ConditionOp): CondRow {
  const kind = OP_KIND[op] ?? (r.op === "exists" ? "text" : r.kind);
  const lines = r.text
    .split("\n")
    .map((x) => x.trim())
    .filter((x) => x !== "");
  const kept = r.op === "in" && op !== "in" ? (lines.length === 1 ? (lines[0] ?? "") : "") : r.text;
  const text = op === "exists" ? "true" : kind !== r.kind || r.op === "exists" ? "" : kept;
  return { ...r, op, kind, text };
}

// What the rows say that no condition can: a yes-or-no value of a list written otherwise than true or false (one value
// of the other operators is chosen, never written).
function rowProblems(rows: readonly CondRow[], t: T): string[] {
  const wrong = (r: CondRow): boolean =>
    r.op === "in" &&
    r.kind === "boolean" &&
    r.text
      .split("\n")
      .map((x) => x.trim())
      .some((x) => x !== "" && x !== "true" && x !== "false");
  return rows.flatMap((r, i) => (wrong(r) ? [t("office.rule.form.booleanValues", { n: i + 1 })] : []));
}

const typesOf = (text: string): string[] => text.split(/[\s,]+/).filter((x) => x !== "");

const defaultInput = (required: boolean): InputDraft => ({ mode: required ? "event" : "unset", from: "", value: "" });

function inputOf(d: RuleDraft, schema: TemplateInputSchema): Record<string, InputSource> {
  const out: Record<string, InputSource> = {};
  for (const [name, f] of Object.entries(schema.properties)) {
    const x = d.input[name] ?? defaultInput(schema.required.includes(name));
    if (x.mode === "event") out[name] = { from: x.from.trim() };
    else if (x.mode === "value") out[name] = { value: f.type === "boolean" ? x.value !== "false" : f.type === "string" ? x.value : x.value.trim() === "" ? Number.NaN : Number(x.value.trim()) };
  }
  return out;
}

function draftOf(r: TriggerRuleView | null): RuleDraft {
  if (r === null) return { name: "", description: "", enabled: false, sourceId: "", eventTypes: "", match: "all", rows: [], json: null, templateId: "", templateRevision: null, input: {}, grantId: "", cooldown: "0" };
  const doc = r.document;
  const flat = rowsOf(doc.conditions);
  const input: Record<string, InputDraft> = {};
  for (const [k, v] of Object.entries(doc.input)) input[k] = "from" in v ? { mode: "event", from: v.from, value: "" } : { mode: "value", from: "", value: String(v.value) };
  return {
    name: r.name,
    description: r.description,
    enabled: r.state === "enabled",
    sourceId: doc.sourceId,
    eventTypes: doc.eventTypes.join(", "),
    match: flat?.match ?? "all",
    rows: flat?.rows ?? [],
    json: flat === null ? JSON.stringify(doc.conditions, null, 2) : null,
    templateId: doc.templateId,
    templateRevision: doc.templateRevision,
    input,
    grantId: doc.grantId,
    cooldown: String(doc.cooldownSeconds),
  };
}

function ValueInput({ row, onChange }: { row: CondRow; onChange: (r: CondRow) => void }) {
  const { t } = useI18n();
  const set = (text: string) => onChange({ ...row, text });
  if (row.op === "exists")
    return (
      <Field label={t("office.rule.form.value")}>
        <Select value={row.text === "false" ? "false" : "true"} onChange={(_, v) => set(v.value)}>
          <option value="true">{t("office.rule.form.isThere")}</option>
          <option value="false">{t("office.rule.form.isNotThere")}</option>
        </Select>
      </Field>
    );
  if (row.op === "in")
    return (
      <Field label={t("office.rule.form.values")} hint={t("office.rule.form.valuesHint", { n: L.conditionValues })}>
        <Textarea value={row.text} resize="vertical" rows={3} onChange={(_, v) => set(v.value)} />
      </Field>
    );
  if (row.kind === "boolean")
    return (
      <Field label={t("office.rule.form.value")}>
        <Select value={row.text === "false" ? "false" : "true"} onChange={(_, v) => set(v.value)}>
          <option value="true">{t("office.rule.form.true")}</option>
          <option value="false">{t("office.rule.form.false")}</option>
        </Select>
      </Field>
    );
  return (
    <Field label={t("office.rule.form.value")}>
      <Input value={row.text} inputMode={row.kind === "number" ? "decimal" : undefined} maxLength={L.conditionValueLength} onChange={(_, v) => set(v.value)} />
    </Field>
  );
}

function ConditionRow({ row, n, onChange, onRemove }: { row: CondRow; n: number; onChange: (r: CondRow) => void; onRemove: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  return (
    <div className={s.condRow} role="group" aria-label={t("office.rule.form.conditionN", { n })}>
      <Field label={t("office.rule.form.field")}>
        <Input value={row.field} placeholder="issue.labels.name" maxLength={L.fieldPathLength} onChange={(_, v) => onChange({ ...row, field: v.value })} />
      </Field>
      <Field label={t("office.rule.form.op")}>
        <Select value={row.op} onChange={(_, v) => onChange(withOp(row, v.value as ConditionOp))}>
          {CONDITION_OPS.map((op) => (
            <option key={op} value={op}>
              {t(OP_KEYS[op])}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("office.rule.form.kind")}>
        <Select value={row.kind} disabled={OP_KIND[row.op] !== undefined} onChange={(_, v) => onChange({ ...row, kind: v.value as ValueKind, text: v.value === "boolean" ? "true" : row.kind === "boolean" ? "" : row.text })}>
          <option value="text">{t("office.rule.kind.text")}</option>
          <option value="number">{t("office.rule.kind.number")}</option>
          <option value="boolean">{t("office.rule.kind.boolean")}</option>
        </Select>
      </Field>
      <ValueInput row={row} onChange={onChange} />
      <Button size="small" appearance="subtle" className={o.touch} icon={<Delete16Regular />} aria-label={t("office.rule.form.removeCondition", { n })} onClick={onRemove} />
    </div>
  );
}

function ConditionsEditor({ d, set }: { d: RuleDraft; set: (patch: Partial<RuleDraft>) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [note, setNote] = useState<string | null>(null);
  const asRows = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(d.json ?? "");
    } catch {
      setNote(t("office.rule.form.jsonInvalid"));
      return;
    }
    const checked = checkConditions(parsed);
    if (!checked.ok) {
      setNote(checked.errors.join(" "));
      return;
    }
    const flat = rowsOf(checked.value);
    if (flat === null) {
      setNote(t("office.rule.form.staysJson"));
      return;
    }
    setNote(null);
    set({ json: null, match: flat.match, rows: flat.rows });
  };
  if (d.json !== null)
    return (
      <div className={s.box} role="group" aria-label={t("office.rule.form.conditions")}>
        <Field label={t("office.rule.form.conditionsJson")} hint={t("office.rule.form.conditionsJsonHint", { depth: L.conditionDepth, n: L.conditions })}>
          <Textarea value={d.json} resize="vertical" rows={8} className={o.mono} onChange={(_, v) => set({ json: v.value })} />
        </Field>
        {note !== null && (
          <Text size={200} className={o.muted}>
            {note}
          </Text>
        )}
        <div>
          <Button size="small" className={o.touch} onClick={asRows}>
            {t("office.rule.form.asRows")}
          </Button>
        </div>
      </div>
    );
  return (
    <div className={s.box} role="group" aria-label={t("office.rule.form.conditions")}>
      <Text weight="semibold" size={200}>
        {t("office.rule.form.conditions")}
      </Text>
      <RadioGroup layout="horizontal" value={d.match} aria-label={t("office.rule.form.matchAria")} onChange={(_, v) => set({ match: v.value as "all" | "any" })}>
        <Radio value="all" label={t("office.rule.form.matchAll")} />
        <Radio value="any" label={t("office.rule.form.matchAny")} />
      </RadioGroup>
      {d.rows.length === 0 && (
        <Text size={200} className={o.muted}>
          {d.match === "all" ? t("office.rule.form.noConditions") : t("office.rule.form.noConditionsAny")}
        </Text>
      )}
      {d.rows.map((r, i) => (
        <ConditionRow key={r.key} row={r} n={i + 1} onChange={(next) => set({ rows: d.rows.map((x) => (x.key === r.key ? next : x)) })} onRemove={() => set({ rows: d.rows.filter((x) => x.key !== r.key) })} />
      ))}
      <div className={o.row}>
        <Button size="small" className={o.touch} icon={<Add16Regular />} disabled={d.rows.length >= L.conditions} onClick={() => set({ rows: [...d.rows, { key: newKey(), field: "", op: "eq", kind: "text", text: "" }] })}>
          {t("office.rule.form.addCondition")}
        </Button>
        <Button size="small" appearance="subtle" className={o.touch} onClick={() => set({ json: JSON.stringify(groupOfRows(d), null, 2) })}>
          {t("office.rule.form.asJson")}
        </Button>
      </div>
    </div>
  );
}

function ConstantInput({ field, value, onChange }: { field: TemplateInputField; value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  if (field.type === "boolean")
    return (
      <Field label={t("office.rule.form.value")}>
        <Select value={value === "false" ? "false" : "true"} onChange={(_, v) => onChange(v.value)}>
          <option value="true">{t("office.rule.form.true")}</option>
          <option value="false">{t("office.rule.form.false")}</option>
        </Select>
      </Field>
    );
  if (field.type === "string" && field.enum !== undefined)
    return (
      <Field label={t("office.rule.form.value")}>
        <Select value={value} onChange={(_, v) => onChange(v.value)}>
          <option value="">{t("office.rule.form.choose")}</option>
          {field.enum.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </Select>
      </Field>
    );
  return (
    <Field label={t("office.rule.form.value")}>
      <Input value={value} inputMode={field.type === "string" ? undefined : "decimal"} maxLength={L.constantLength} onChange={(_, v) => onChange(v.value)} />
    </Field>
  );
}

function InputEditor({ schema, input, onChange }: { schema: TemplateInputSchema; input: Record<string, InputDraft>; onChange: (name: string, x: InputDraft) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const names = Object.keys(schema.properties);
  return (
    <div className={s.box} role="group" aria-label={t("office.rule.form.input")}>
      <Text weight="semibold" size={200}>
        {t("office.rule.form.input")}
      </Text>
      <Text size={200} className={o.muted}>
        {names.length === 0 ? t("office.rule.form.noInputFields") : t("office.rule.form.inputIntro")}
      </Text>
      {names.map((name) => {
        const f = schema.properties[name] as TemplateInputField;
        const required = schema.required.includes(name);
        const x = input[name] ?? defaultInput(required);
        return (
          <div key={name} className={o.formGrid} role="group" aria-label={name}>
            <Field label={fieldText(name, f, required, t)}>
              <Select value={x.mode} onChange={(_, v) => onChange(name, { ...x, mode: v.value as InputDraft["mode"] })}>
                <option value="event">{t("office.rule.form.fromEvent")}</option>
                <option value="value">{t("office.rule.form.writtenValue")}</option>
                <option value="unset">{t("office.rule.form.notGiven")}</option>
              </Select>
            </Field>
            {x.mode === "event" && (
              <Field label={t("office.rule.form.eventField")}>
                <Input value={x.from} placeholder="issue.title" maxLength={L.fieldPathLength} onChange={(_, v) => onChange(name, { ...x, from: v.value })} />
              </Field>
            )}
            {x.mode === "value" && <ConstantInput field={f} value={x.value} onChange={(value) => onChange(name, { ...x, value })} />}
          </div>
        );
      })}
    </div>
  );
}

// (0.8.2) What a rule on an email source needs: work its mail starts goes to ONE employee by name, who was let read the
// source's folder -- so a template for a department or the CEO is refused, and the rule stands only while that employee
// may read the folder (the API holds it to that when the rule is saved, at every match and at an approval).
function EmailRuleNote({ folder, mailbox, target }: { folder: string; mailbox: string; target: MissionTarget | null }) {
  const { t } = useI18n();
  if (target !== null && target.kind !== "employee") {
    return (
      <MessageBar intent="warning" layout="multiline">
        <MessageBarBody>{t(target.kind === "ceo" ? "office.rule.form.emailTargetCeo" : "office.rule.form.emailTargetDepartment", { folder, mailbox })}</MessageBarBody>
      </MessageBar>
    );
  }
  return (
    <Text size={200}>
      {t("office.rule.form.emailNote", { folder, mailbox })}
    </Text>
  );
}

function RuleForm({ initial, lists, onSaved, onCancel }: { initial: TriggerRuleView | null; lists: AutomationLists; onSaved: (r: TriggerRuleView) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [base, setBase] = useState(initial);
  const [d, setD] = useState<RuleDraft>(() => draftOf(initial));
  const [problems, setProblems] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  // The document tried last (a change of the form ends the try: it would be of another document).
  const [trying, setTrying] = useState<TriggerRuleDocument | null>(null);
  const set = (patch: Partial<RuleDraft>) => {
    setTrying(null);
    setD((now) => ({ ...now, ...patch }));
  };
  const source = lists.sources?.find((x) => x.id === d.sourceId) ?? null;
  const template = lists.templates?.find((x) => x.id === d.templateId) ?? null;
  const revisions = useOfficeRead<MissionTemplateRevisionView[]>(d.templateId !== "" ? (signal) => automation.templateRevisions(d.templateId, signal) : null, [d.templateId], ["automation"]);
  const revision = d.templateRevision ?? template?.revision ?? null;
  const current = template !== null && revision === template.revision ? template.document.inputSchema : null;
  const schema = current ?? revisions.data?.find((r) => r.revision === revision)?.document.inputSchema ?? null;
  // Whom the chosen template revision's missions go to: what a rule on mail needs to be one employee by name.
  const target = template !== null && revision === template.revision ? template.document.target : (revisions.data?.find((r) => r.revision === revision)?.document.target ?? null);
  const sources = (lists.sources ?? []).filter((x) => x.state !== "retired" || x.id === d.sourceId);
  const templates = (lists.templates ?? []).filter((x) => x.state === "active" || x.id === d.templateId);
  const grants = (lists.grants ?? []).filter((x) => x.state !== "revoked" || x.id === d.grantId);
  // What the form says, held to the rules the API holds it to (and the template revision's input) before it is sent.
  const build = (): { document: TriggerRuleDocument } | { errors: string[] } => {
    const rowsSay = d.json === null ? rowProblems(d.rows, t) : [];
    if (rowsSay.length > 0) return { errors: rowsSay };
    let conditions: unknown = groupOfRows(d);
    if (d.json !== null) {
      try {
        conditions = d.json.trim() === "" ? undefined : JSON.parse(d.json);
      } catch {
        return { errors: [t("office.rule.form.jsonInvalid")] };
      }
    }
    const cooldown = d.cooldown.trim() === "" ? 0 : Number(d.cooldown.trim());
    const raw = { sourceId: d.sourceId, eventTypes: typesOf(d.eventTypes), conditions, templateId: d.templateId, templateRevision: revision ?? 0, input: schema === null ? {} : inputOf(d, schema), grantId: d.grantId, cooldownSeconds: cooldown, review: base?.document.review ?? null };
    const checked = checkTriggerRuleDocument(raw);
    if (!checked.ok) return { errors: checked.errors };
    const mapping = schema === null ? [t("office.rule.form.schemaUnknown")] : inputMappingProblems(schema, checked.value.input);
    return mapping.length > 0 ? { errors: mapping } : { document: checked.value };
  };
  const tryIt = () => {
    const built = build();
    setProblems("errors" in built ? built.errors : []);
    setTrying("errors" in built ? null : built.document);
  };
  const save = async () => {
    const built = build();
    if ("errors" in built) {
      setProblems(built.errors);
      return;
    }
    const body = { name: d.name.trim(), description: d.description.trim(), document: built.document };
    const created = base === null ? checkCreateTriggerRule({ ...body, state: d.enabled ? "enabled" : "disabled" }) : null;
    const updated = base !== null ? checkUpdateTriggerRule(body) : null;
    const checked = created ?? updated;
    if (checked === null) return;
    setProblems(checked.ok ? [] : checked.errors);
    if (!checked.ok) return;
    setBusy(true);
    setProblem(null);
    setStale(false);
    try {
      if (created?.ok === true) onSaved(await automation.createRule(created.value));
      else if (base !== null && updated?.ok === true) onSaved(await automation.updateRule(base, updated.value));
    } catch (err) {
      if (base !== null && isStale(err)) {
        try {
          const now = await automation.rule(base.id);
          setBase(now);
          setD(draftOf(now));
          setStale(true);
        } catch (again) {
          setProblem(problemOf(again));
        }
      } else setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  const title = base === null ? t("office.rule.form.createTitle") : t("office.rule.form.editTitle", { name: base.name });
  const complete = d.name.trim() !== "" && d.sourceId !== "" && typesOf(d.eventTypes).length > 0 && d.templateId !== "" && d.grantId !== "";
  const kind = source?.kind ?? null;
  const covers = (g: { scope: { sourceIds: string[]; templateIds: string[] } }): boolean => (d.sourceId === "" || g.scope.sourceIds.includes(d.sourceId)) && (d.templateId === "" || g.scope.templateIds.includes(d.templateId));
  const chosenTypes = typesOf(d.eventTypes);
  // A rule about reviews takes nothing but them, and is made on a form of its own.
  const about = base !== null && base.document.review !== null;
  const ownTypes = (kind === null ? [] : (OWN_EVENT_TYPES[kind] ?? [])).filter((x) => about === (x === REVIEW_EVENT_TYPE));
  return (
    <section className={o.item} aria-label={title}>
      <Text weight="semibold">{title}</Text>
      <form
        className={o.form}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {stale && (
          <MessageBar intent="warning">
            <MessageBarBody>{t("office.rule.stale")}</MessageBarBody>
          </MessageBar>
        )}
        <Text size={200} className={o.muted}>
          {t("office.rule.form.intro")}
        </Text>
        <Field label={t("office.rule.form.name")} required>
          <Input value={d.name} maxLength={L.nameLength} onChange={(_, v) => set({ name: v.value })} />
        </Field>
        <Field label={t("office.rule.form.description")}>
          <Textarea value={d.description} resize="vertical" maxLength={L.descriptionLength} onChange={(_, v) => set({ description: v.value })} />
        </Field>
        <div className={o.formGrid}>
          <Field label={t("office.rule.form.source")} required>
            <Select
              value={d.sourceId}
              onChange={(_, v) => {
                const next = lists.sources?.find((x) => x.id === v.value) ?? null;
                // Event types carry over between two sources that take the same ones (any two webhooks).
                const sameFamily = (next === null ? undefined : OWN_EVENT_TYPES[next.kind]) === (kind === null ? undefined : OWN_EVENT_TYPES[kind]);
                set({ sourceId: v.value, eventTypes: sameFamily ? d.eventTypes : "" });
              }}
            >
              <option value="">{t("office.rule.form.choose")}</option>
              {sources.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.state === "active" ? t("office.rule.form.sourceOption", { name: x.name, kind: t(KIND_KEYS[x.kind]) }) : t("office.rule.form.sourceOptionState", { name: x.name, kind: t(KIND_KEYS[x.kind]), state: x.state })}
                </option>
              ))}
            </Select>
          </Field>
          {kind !== null && OWN_EVENT_TYPES[kind] !== undefined ? (
            <div role="group" aria-label={t("office.rule.form.eventTypes")}>
              <Text weight="semibold" size={200}>
                {t("office.rule.form.eventTypes")}
              </Text>
              {ownTypes.map((x) => (
                <Checkbox
                  key={x}
                  checked={chosenTypes.includes(x)}
                  label={x}
                  onChange={(_, v) => set({ eventTypes: (v.checked === true ? [...chosenTypes.filter((y) => y !== x), x] : chosenTypes.filter((y) => y !== x)).join(", ") })}
                />
              ))}
              {kind === "internal" && !about && (
                <Text as="p" size={200} className={o.muted}>
                  {t("reviews.rule.ownForm")}
                </Text>
              )}
            </div>
          ) : (
            <Field label={t("office.rule.form.eventTypes")} required hint={t(kind === null ? "office.rule.form.typesHint.none" : TYPES_HINT_KEYS[kind], { n: L.ruleEventTypes })}>
              <Input value={d.eventTypes} onChange={(_, v) => set({ eventTypes: v.value })} />
            </Field>
          )}
        </div>
        <ConditionsEditor d={d} set={set} />
        <div className={o.formGrid}>
          <Field label={t("office.rule.form.template")} required>
            <Select value={d.templateId} onChange={(_, v) => set({ templateId: v.value, templateRevision: null })}>
              <option value="">{t("office.rule.form.choose")}</option>
              {templates.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.state === "active" ? x.name : t("office.rule.form.templateRetired", { name: x.name })}
                </option>
              ))}
            </Select>
          </Field>
          {template !== null && (
            <Field label={t("office.rule.form.templateRevision")} hint={t("office.rule.form.templateRevisionHint")}>
              <Select value={String(revision ?? "")} onChange={(_, v) => set({ templateRevision: Number(v.value) })}>
                {(revisions.data ?? [{ revision: template.revision }]).map((r) => (
                  <option key={r.revision} value={String(r.revision)}>
                    {r.revision === template.revision ? t("office.rule.form.revisionCurrent", { n: r.revision }) : t("office.rule.form.revisionOld", { n: r.revision })}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {d.templateId !== "" &&
          (schema === null ? (
            revisions.error !== null ? (
              <ProblemBar problem={{ text: revisions.error, stale: false }} />
            ) : (
              <Spinner size="tiny" label={t("office.rule.form.readingSchema")} />
            )
          ) : (
            <InputEditor schema={schema} input={d.input} onChange={(name, x) => set({ input: { ...d.input, [name]: x } })} />
          ))}
        {kind === "email" && source !== null && source.mailbox !== null && <EmailRuleNote folder={source.mailbox.folderName} mailbox={source.mailbox.mailbox} target={target} />}
        {kind === "microsoft_teams" && source !== null && source.conversation !== null && <TeamsRuleNote c={source.conversation} target={target} />}
        <div className={o.formGrid}>
          <Field label={t("office.rule.form.grant")} required hint={t("office.rule.form.grantHint")}>
            <Select value={d.grantId} onChange={(_, v) => set({ grantId: v.value })}>
              <option value="">{t("office.rule.form.choose")}</option>
              {grants.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.state !== "active"
                    ? t("office.rule.grantNotActive", { name: x.name, state: t(GRANT_STATE_KEYS[x.state]) })
                    : covers(x)
                      ? x.name
                      : t("office.rule.form.grantNotCovering", { name: x.name })}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("office.rule.form.cooldown")} hint={t("office.rule.form.cooldownHint", { max: L.cooldownSecondsMax })}>
            <Input inputMode="numeric" value={d.cooldown} onChange={(_, v) => set({ cooldown: v.value })} />
          </Field>
        </div>
        {base === null && <Checkbox checked={d.enabled} label={t("office.rule.form.enabled")} onChange={(_, v) => set({ enabled: v.checked === true })} />}
        {base !== null && (
          <Text size={200} className={o.muted}>
            {t("office.rule.form.revisionNote")}
          </Text>
        )}
        {problems.length > 0 && (
          <MessageBar intent="error" layout="multiline">
            <MessageBarBody>
              {t("office.automation.problems")}
              <ul className={s.problems}>
                {problems.map((p, i) => (
                  <li key={`${i}:${p}`}>{p}</li>
                ))}
              </ul>
            </MessageBarBody>
          </MessageBar>
        )}
        <ProblemBar problem={problem} />
        {!complete && (
          <Text size={200} className={o.muted}>
            {t("office.rule.form.incomplete")}
          </Text>
        )}
        <div className={o.row}>
          <Button type="submit" appearance="primary" className={o.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy || !complete}>
            {base === null ? t("office.rule.form.create") : t("office.automation.save")}
          </Button>
          <Button className={o.touch} disabled={busy || !complete} onClick={tryIt}>
            {t("office.rule.try.open")}
          </Button>
          <Button className={o.touch} disabled={busy} onClick={onCancel}>
            {t("office.automation.cancel")}
          </Button>
        </div>
      </form>
      {trying !== null && <TryRule document={trying} lists={lists} onClose={() => setTrying(null)} />}
    </section>
  );
}

// ---- the pages ------------------------------------------------------------------------------------------------------------

function OneRule({ id, lists }: { id: string; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const one = useOfficeRead<TriggerRuleView>((signal) => automation.rule(id, signal), [id], ["automation"]);
  const names = useRepositoryNames(one.data === null ? null : [one.data]);
  const all = <Link href={officeHref("automation", "rules")}>{t("office.rule.allLink")}</Link>;
  if (one.data === null)
    return one.error !== null ? (
      <div className={o.stack}>
        <ProblemBar problem={{ text: one.errorCode === "not_found" ? t("office.rule.notFound") : one.error, stale: false }} />
        <div>{all}</div>
      </div>
    ) : (
      <Spinner label={t("office.rule.reading")} />
    );
  return (
    <div className={o.stack}>
      <div className={o.between}>
        {all}
        <AsOf at={one.loadedAt} refreshError={one.refreshError} />
      </div>
      <ul className={o.list}>
        <RuleCard rule={one.data} lists={lists} names={names} own onChanged={one.set} onReload={() => void one.reload()} />
      </ul>
    </div>
  );
}

function AllRules({ lists }: { lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const list = useOfficeRead<TriggerRuleView[]>((signal) => automation.rules(signal), [], ["automation"]);
  const names = useRepositoryNames(list.data);
  const [creating, setCreating] = useState<"any" | "review" | null>(null);
  const form = useStepped<HTMLDivElement>(creating ?? "list");
  const anyOpener = useOpener(creating === "any");
  const reviewOpener = useOpener(creating === "review");
  const replace = (r: TriggerRuleView) => list.set(withRecord(list.data ?? [], r));
  const made = (r: TriggerRuleView): void => {
    replace(r);
    setCreating(null);
  };
  const blank = { initial: null, onCancel: () => setCreating(null) };
  const ready = lists.sources !== null && lists.templates !== null && lists.grants !== null;
  // What a rule needs before one can be made: a source to listen to, a template to make work from, a grant to start it under.
  const missing = [
    lists.sources !== null && !lists.sources.some((x) => x.state !== "retired") ? t("office.rule.needs.source") : null,
    lists.templates !== null && !lists.templates.some((x) => x.state === "active") ? t("office.rule.needs.template") : null,
    lists.grants !== null && !lists.grants.some((x) => x.state === "active") ? t("office.rule.needs.grant") : null,
  ].filter((x): x is string => x !== null);
  return (
    <>
      <div className={o.between}>
        <AsOf at={list.loadedAt} refreshError={list.refreshError} />
        {creating === null && (
          <div className={o.row}>
            <Button ref={reviewOpener} className={o.touch} icon={<Add16Regular />} onClick={() => setCreating("review")}>
              {t("reviews.rule.new")}
            </Button>
            <Button ref={anyOpener} className={o.touch} appearance="primary" icon={<Add16Regular />} disabled={!ready || missing.length > 0} onClick={() => setCreating("any")}>
              {t("office.rule.new")}
            </Button>
          </div>
        )}
      </div>
      {missing.length > 0 && (
        <MessageBar intent="info" layout="multiline">
          <MessageBarBody>
            {t("office.rule.needs.intro")} {missing.join(" ")} {t("reviews.rule.needsNothing")}{" "}
            <Link href={officeHref("automation", "sources")}>{t("office.rule.needs.sourcesLink")}</Link> · <Link href={officeHref("automation", "templates")}>{t("office.rule.needs.templatesLink")}</Link> ·{" "}
            <Link href={officeHref("automation", "grants")}>{t("office.rule.needs.grantsLink")}</Link>
          </MessageBarBody>
        </MessageBar>
      )}
      {creating !== null && (
        <div ref={form} tabIndex={-1} className={s.form}>
          {creating === "review" ? <ReviewRuleForm {...blank} onSaved={(r) => lists.reload().then(() => made(r))} /> : <RuleForm {...blank} onSaved={made} lists={lists} />}
        </div>
      )}
      {list.data === null ? (
        list.error !== null ? (
          <ProblemBar problem={{ text: list.error, stale: false }} />
        ) : (
          <Spinner label={t("office.rule.readingAll")} />
        )
      ) : list.data.length === 0 ? (
        creating === null && <EmptyState icon={<ScheduleIcon size={22} />} tone="teal" title={t("office.rule.emptyTitle")} body={t("office.rule.emptyBody")} />
      ) : (
        <ul className={o.list} aria-label={t("office.rule.listAria")}>
          {list.data.map((r) => (
            <RuleCard key={r.id} rule={r} lists={lists} names={names} onChanged={replace} onReload={() => void list.reload()} />
          ))}
        </ul>
      )}
    </>
  );
}

export function RulesPage({ id }: { id: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const lists = useAutomationLists({ sources: true, grants: true, templates: true, departments: true });
  return (
    <div className={o.page}>
      <Text size={200} className={o.muted}>
        {t("office.rule.intro")}
      </Text>
      <ListsProblem lists={lists} />
      {id !== null ? <OneRule key={id} id={id} lists={lists} /> : <AllRules lists={lists} />}
    </div>
  );
}

// What the form's rows say a rule's conditions are, and the rows a rule's conditions are said in (null: they stay JSON).
export const conditionRows = {
  rowsOf,
  groupOf: (match: "all" | "any", rows: CondRow[]): ConditionGroup => groupOfRows({ ...draftOf(null), match, rows }),
};
