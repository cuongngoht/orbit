// A RULE ABOUT REVIEWS, WRITTEN AS ONE THING (0.9.0, F7, Automation › Trigger rules): which of the reviews that wait for the
// person it is about and how long they may wait, who prepares a draft of one, and how much that may use. What it stands on --
// Orbit Web's own event source, a template with the words of the work, a grant with the limits -- is made with it, and each is
// on its own page. A new one is off until its owner enables it, where every rule is.
import { Button, Checkbox, Field, Input, Link, MessageBar, MessageBarBody, Select, Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import { AUTOMATION_LIMITS, RESOURCE_BOUNDS, checkSaveReviewRule, type AutomationGrantLimits, type ReviewDepartmentChoice, type ReviewRuleChoices, type ReviewRuleView, type ReviewTerms, type SaveReviewRule, type TriggerRuleView } from "@orbit-web/contracts";
import { useId, useState, type ReactNode } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { t as tr, useI18n } from "../../i18n";
import { isStale } from "../../services/api";
import { ProblemBar, problemOf, useOfficeStyles, when, type Problem } from "../office/parts";
import { cpuText, fromGiB, fromVcpu, sizeText, toGiB, toVcpu } from "../resources/format";
import { ReviewOutlook } from "./ReviewOutlook";
import { reviews } from "./reviewsApi";

const L = AUTOMATION_LIMITS;

const useStyles = makeStyles({
  group: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0, borderTopWidth: 0, borderRightWidth: 0, borderBottomWidth: 0, borderLeftWidth: 0, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0 },
  choices: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, maxHeight: "260px", overflowY: "auto", "--orbit-vscroll-on": tokens.colorNeutralBackground2 },
  numbers: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))", gap: "12px", alignItems: "start", minWidth: 0 },
  problems: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
});

// ---- what a rule says, on its card ----------------------------------------------------------------------------------------------

// `names`: of the company's repositories (null: not read yet).
export function ReviewTermsFacts({ terms: r, names }: { terms: ReviewTerms; names: ReadonlyMap<string, string> | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const n = r.repositoryIds.length;
  const about = names === null ? t(n === 1 ? "reviews.facts.aboutOne" : "reviews.facts.aboutMany", { n }) : t("reviews.facts.aboutIs", { repositories: r.repositoryIds.map((id) => names.get(id) ?? t("reviews.facts.unknownRepository")).join(", ") });
  return (
    <>
      <dt className={o.dt}>{t("reviews.facts.about")}</dt>
      <dd className={o.dd}>{about}</dd>
      <dt className={o.dt}>{t("reviews.facts.when")}</dt>
      <dd className={o.dd}>
        {t("reviews.facts.whenIs", {
          n: r.waitHours,
          branches: r.baseBranches.length === 0 ? t("reviews.facts.anyBranch") : t("reviews.facts.branches", { names: r.baseBranches.join(", ") }),
          drafts: t(r.drafts ? "reviews.facts.drafts" : "reviews.facts.noDrafts"),
          forks: t(r.forks ? "reviews.facts.forks" : "reviews.facts.noForks"),
        })}
      </dd>
      <dt className={o.dt}>{t("reviews.facts.may")}</dt>
      <dd className={o.dd}>
        {t("reviews.facts.mayIs", { minutes: r.run.timeoutMinutes, cpu: cpuText(r.run.cpuMillis), memory: sizeText(r.run.memoryMiB), commands: t(r.commands ? "reviews.facts.commands" : "reviews.facts.noCommands") })}
      </dd>
    </>
  );
}

// ---- what the form holds ------------------------------------------------------------------------------------------------------------

interface Form {
  name: string;
  repositoryIds: string[];
  waitHours: string;
  branches: string;
  drafts: boolean;
  forks: boolean;
  departmentId: string;
  // "": the department, whose manager shares the work out.
  employeeId: string;
  commands: boolean;
  minutes: string;
  cpu: string;
  memory: string;
  perHour: string;
  perDay: string;
  open: string;
  // "keep": when its grant ends stays as it is.
  ends: "keep" | "never" | "days";
  days: string;
}

const asText = (n: number | null): string => (n === null ? "" : String(n));
// A limit as it is typed: empty is none.
const limitOf = (v: string): number | null => (v.trim() === "" ? null : Number(v.trim()));
const amount = (v: string): number => (v.trim() === "" ? Number.NaN : Number(v.trim()));

const NEW: Omit<Form, "name" | "departmentId" | "repositoryIds"> = { waitHours: "4", branches: "", drafts: false, forks: false, employeeId: "", commands: false, minutes: "30", cpu: "1", memory: "2", perHour: "2", perDay: "8", open: "3", ends: "days", days: "90" };

function formOf(v: ReviewRuleView | null, c: ReviewRuleChoices): Form {
  const r = v?.rule.document.review ?? null;
  // Where there is one to choose, it is chosen.
  const [only, other] = c.departments.filter((d) => d.closed === null);
  const [first, second] = c.repositories.filter((x) => x.watched);
  if (v === null || r === null) return { ...NEW, name: tr("reviews.rule.defaultName"), departmentId: only !== undefined && other === undefined ? only.id : "", repositoryIds: first !== undefined && second === undefined ? [first.id] : [] };
  return {
    name: v.rule.name,
    repositoryIds: [...r.repositoryIds],
    waitHours: String(r.waitHours),
    branches: r.baseBranches.join(", "),
    drafts: r.drafts,
    forks: r.forks,
    departmentId: v.departmentId ?? "",
    employeeId: v.departmentId === null ? "" : (v.employeeId ?? ""),
    commands: r.commands,
    minutes: String(r.run.timeoutMinutes),
    cpu: String(toVcpu(r.run.cpuMillis)),
    memory: String(toGiB(r.run.memoryMiB)),
    perHour: asText(v.limits.missionsPerHour),
    perDay: asText(v.limits.missionsPerDay),
    open: asText(v.limits.openMissions),
    ends: v.grant.state === "active" ? "keep" : "days",
    days: "90",
  };
}

const requestOf = (f: Form): Record<keyof SaveReviewRule, unknown> => {
  const limits: AutomationGrantLimits = { missionsPerHour: limitOf(f.perHour), missionsPerDay: limitOf(f.perDay), openMissions: limitOf(f.open) };
  const run = { cpuMillis: fromVcpu(amount(f.cpu)), memoryMiB: fromGiB(amount(f.memory)), timeoutMinutes: amount(f.minutes) };
  const review = { repositoryIds: f.repositoryIds, waitHours: amount(f.waitHours), baseBranches: [...new Set(f.branches.split(/[\s,]+/).filter((b) => b !== ""))], drafts: f.drafts, forks: f.forks, commands: f.commands, run };
  return { name: f.name, departmentId: f.departmentId, employeeId: f.employeeId === "" ? null : f.employeeId, review, limits, expiresInDays: f.ends === "keep" ? undefined : f.ends === "never" ? null : amount(f.days) };
};

// ---- its parts -----------------------------------------------------------------------------------------------------------------------

function Part({ title, children }: { title: string; children: ReactNode }) {
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className={s.group}>
      <Text as="h3" id={id} size={300} weight="semibold" className={o.headingReset}>
        {title}
      </Text>
      {children}
    </div>
  );
}

function Num({ label, unit, hint, value, onChange, step = 1, min = 1, max }: { label: string; unit?: string; hint?: string; value: string; onChange: (v: string) => void; step?: number; min?: number; max?: number }) {
  const o = useOfficeStyles();
  return (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        contentAfter={
          unit === undefined ? undefined : (
            <Text size={200} className={o.muted}>
              {unit}
            </Text>
          )
        }
        onChange={(_, d) => onChange(d.value)}
      />
    </Field>
  );
}

interface PartProps {
  f: Form;
  set: (change: Partial<Form>) => void;
  c: ReviewRuleChoices;
}

function Which({ f, set, c }: PartProps) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  const department = c.departments.find((d) => d.id === f.departmentId);
  const called = ({ id: x, fullName: name, watched }: ReviewRuleChoices["repositories"][number]): string => {
    if (!watched) return t("reviews.rule.notWatched", { name });
    return department === undefined || department.reads.includes(x) ? name : t("reviews.rule.notReadable", { name, department: department.name });
  };
  return (
    <Part title={t("reviews.rule.which")}>
      <div role="group" aria-labelledby={id} className={o.stack} style={{ gap: "2px" }}>
        <Text id={id} size={300}>
          {t("reviews.rule.repositories")}
        </Text>
        {c.repositories.length === 0 && (
          <Text size={200}>
            {t("reviews.rule.repositoriesNone")} <Link href={officeHref("company", "repositories")}>{t("reviews.rule.repositoriesOpen")}</Link>
          </Text>
        )}
        <div className={`${s.choices} orbit-vscroll`}>
          {c.repositories.map((x) => (
            <Checkbox key={x.id} label={called(x)} checked={f.repositoryIds.includes(x.id)} onChange={(_, d) => set({ repositoryIds: d.checked === true ? [...f.repositoryIds, x.id] : f.repositoryIds.filter((y) => y !== x.id) })} />
          ))}
        </div>
      </div>
      <div className={o.formGrid}>
        <Num label={t("reviews.rule.waits")} unit={t("reviews.rule.hours")} min={L.reviewWaitHoursMin} max={L.reviewWaitHoursMax} value={f.waitHours} onChange={(waitHours) => set({ waitHours })} />
        <Field label={t("reviews.rule.branches")} hint={t("reviews.rule.branchesHint")}>
          <Input value={f.branches} onChange={(_, d) => set({ branches: d.value })} />
        </Field>
      </div>
      <div className={o.stack} style={{ gap: "2px" }}>
        <Checkbox label={t("reviews.rule.drafts")} checked={f.drafts} onChange={(_, d) => set({ drafts: d.checked === true })} />
        <Checkbox label={t("reviews.rule.forks")} checked={f.forks} onChange={(_, d) => set({ forks: d.checked === true })} />
      </div>
    </Part>
  );
}

function Who({ f, set, c, moved }: PartProps & { moved: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const department: ReviewDepartmentChoice | undefined = c.departments.find((d) => d.id === f.departmentId);
  const manager = department?.manager ?? null;
  return (
    <Part title={t("reviews.rule.who")}>
      {moved && f.departmentId === "" && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{t("reviews.rule.moved")}</MessageBarBody>
        </MessageBar>
      )}
      {c.departments.length === 0 && <Text size={200}>{t("reviews.rule.departmentsNone")}</Text>}
      <div className={o.formGrid}>
        <Field label={t("reviews.rule.department")} required>
          <Select value={f.departmentId} onChange={(_, d) => set({ departmentId: d.value, employeeId: "" })}>
            <option value="">{t("reviews.rule.choose")}</option>
            {c.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.closed === null ? d.name : t("reviews.rule.departmentClosed", { name: d.name })}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("reviews.rule.person")}>
          <Select value={f.employeeId} disabled={department === undefined} onChange={(_, d) => set({ employeeId: d.value })}>
            <option value="">{manager === null ? t("reviews.rule.managerNone") : t("reviews.rule.manager", { name: manager })}</option>
            {(department?.people ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.title === "" ? p.name : `${p.name}, ${p.title}`}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {department !== undefined && department.closed !== null && (
        <Text size={200} className={o.warn}>
          {department.closed.message}
        </Text>
      )}
      <div className={o.stack} style={{ gap: "2px" }}>
        <Checkbox label={t("reviews.rule.commands")} checked={f.commands} onChange={(_, d) => set({ commands: d.checked === true })} />
        <Text size={200} className={o.muted}>
          {t("reviews.rule.commandsHint")}
        </Text>
      </div>
    </Part>
  );
}

// `keeps`: when the grant it has ends (null: a new rule, or one whose grant does not hold any more).
function Much({ f, set, keeps }: Omit<PartProps, "c"> & { keeps: { at: string | null } | null }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [cpu, memory] = [RESOURCE_BOUNDS.cpuMillis, RESOURCE_BOUNDS.memoryMiB];
  return (
    <Part title={t("reviews.rule.much")}>
      <div className={s.numbers}>
        <Num label={t("reviews.rule.perHour")} hint={t("office.grant.form.limitHint")} max={L.missionsPerHourMax} value={f.perHour} onChange={(perHour) => set({ perHour })} />
        <Num label={t("reviews.rule.perDay")} hint={t("office.grant.form.limitHint")} max={L.missionsPerDayMax} value={f.perDay} onChange={(perDay) => set({ perDay })} />
        <Num label={t("reviews.rule.open")} hint={t("reviews.rule.openHint")} max={L.openMissionsMax} value={f.open} onChange={(open) => set({ open })} />
      </div>
      <div className={s.numbers}>
        <Num label={t("reviews.rule.minutes")} unit={t("reviews.rule.minutesUnit")} min={RESOURCE_BOUNDS.timeoutMinutes.min} max={L.reviewMinutesMax} value={f.minutes} onChange={(minutes) => set({ minutes })} />
        <Num label={t("reviews.rule.cpu")} unit={t("reviews.rule.cpuUnit")} min={toVcpu(cpu.min)} max={toVcpu(cpu.max)} step={0.25} value={f.cpu} onChange={(v) => set({ cpu: v })} />
        <Num label={t("reviews.rule.memory")} unit={t("reviews.rule.memoryUnit")} min={toGiB(memory.min)} max={toGiB(memory.max)} step={0.25} value={f.memory} onChange={(v) => set({ memory: v })} />
      </div>
      <div className={o.formGrid}>
        <Field label={t("reviews.rule.ends")}>
          <Select value={f.ends} onChange={(_, d) => set({ ends: d.value as Form["ends"] })}>
            {keeps !== null && <option value="keep">{keeps.at === null ? t("office.grant.form.keepNever") : t("office.grant.form.keep", { when: when(keeps.at) })}</option>}
            <option value="days">{t("office.grant.form.inDays")}</option>
            <option value="never">{t("office.grant.form.never")}</option>
          </Select>
        </Field>
        {f.ends === "days" && <Num label={t("office.grant.form.days")} hint={t("office.grant.form.daysHint", { max: L.grantDaysMax })} max={L.grantDaysMax} value={f.days} onChange={(days) => set({ days })} />}
      </div>
    </Part>
  );
}

// ---- the whole of it ------------------------------------------------------------------------------------------------------------------

interface FormProps {
  // The rule that is changed; null: a new one.
  initial: TriggerRuleView | null;
  // The form stays as it is, at work, until this is done.
  onSaved: (r: TriggerRuleView) => Promise<void>;
  onCancel: () => void;
  // The form every rule has: what this one does not ask for is there.
  onFull?: () => void;
}

function Written({ v, c, onRead, onSaved, onCancel, onFull }: Omit<FormProps, "initial"> & { v: ReviewRuleView | null; c: ReviewRuleChoices; onRead: (v: ReviewRuleView) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [f, setF] = useState<Form>(() => formOf(v, c));
  const [problems, setProblems] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  // What is asked about; a change of the form ends that: it would be another rule.
  const [shown, setShown] = useState<SaveReviewRule | null>(null);
  const set = (change: Partial<Form>): void => {
    setShown(null);
    setF((now) => ({ ...now, ...change }));
  };
  // Held to the rules the API holds it to before it is sent.
  const written = (): SaveReviewRule | null => {
    const checked = checkSaveReviewRule(requestOf(f));
    setProblems(checked.ok ? [] : checked.errors);
    return checked.ok ? checked.value : null;
  };
  const latest = async (id: string): Promise<void> => {
    try {
      const now = await reviews.rule(id);
      onRead(now);
      setF(formOf(now, c));
      setProblem(null);
    } catch (err) {
      setProblem(problemOf(err));
    }
  };
  const save = async (): Promise<void> => {
    const body = written();
    if (body === null) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSaved(v === null ? await reviews.createRule(body) : await reviews.updateRule(v.rule, body));
    } catch (err) {
      setProblem({ ...problemOf(err, t("office.rule.stale")), stale: v !== null && isStale(err) });
      setBusy(false);
    }
  };
  const title = v === null ? t("reviews.rule.new") : t("reviews.rule.editTitle", { name: v.rule.name });
  const complete = f.name.trim() !== "" && f.repositoryIds.length > 0 && f.departmentId !== "";
  return (
    <section className={o.item} aria-label={title}>
      <Text weight="semibold">{title}</Text>
      <form
        className={o.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Text size={200} className={o.muted}>
          {t("reviews.rule.intro")}
        </Text>
        <Field label={t("reviews.rule.name")} required>
          <Input value={f.name} maxLength={L.nameLength} onChange={(_, d) => set({ name: d.value })} />
        </Field>
        <Which f={f} set={set} c={c} />
        <Who f={f} set={set} c={c} moved={v !== null && v.departmentId === null} />
        <Much f={f} set={set} keeps={v !== null && v.grant.state === "active" ? { at: v.grant.expiresAt } : null} />
        {onFull !== undefined && (
          <Text size={200}>
            {t("reviews.rule.full")}{" "}
            <Link as="button" type="button" disabled={busy} onClick={onFull}>
              {t("reviews.rule.fullOpen")}
            </Link>
          </Text>
        )}
        {problems.length > 0 && (
          <MessageBar intent="error" layout="multiline">
            <MessageBarBody>
              {t("office.automation.problems")}
              <ul className={s.problems}>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </MessageBarBody>
          </MessageBar>
        )}
        <ProblemBar problem={problem} onLoadLatest={v === null ? undefined : () => void latest(v.rule.id)} />
        <Text size={200} className={o.muted}>
          {complete ? (v === null ? t("reviews.rule.off") : t("office.rule.form.revisionNote")) : t("reviews.rule.incomplete")}
        </Text>
        <div className={o.row}>
          <Button type="submit" appearance="primary" className={o.touch} disabled={!complete} disabledFocusable={busy}>
            {v === null ? t("reviews.rule.create") : t("office.automation.save")}
          </Button>
          <Button className={o.touch} disabled={!complete} disabledFocusable={busy} onClick={() => setShown(written())}>
            {t("reviews.rule.show")}
          </Button>
          <Button className={o.touch} disabledFocusable={busy} onClick={onCancel}>
            {t("office.automation.cancel")}
          </Button>
        </div>
      </form>
      {shown !== null && <ReviewOutlook body={shown} ruleId={v?.rule.id ?? null} onClose={() => setShown(null)} />}
    </section>
  );
}

export function ReviewRuleForm({ initial, ...rest }: FormProps) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const choices = useResource<ReviewRuleChoices>((signal) => reviews.choices(signal), []);
  const rule = useResource<ReviewRuleView>(initial === null ? null : (signal) => reviews.rule(initial.id, signal), [initial?.id ?? null], { keepPrevious: false });
  if (choices.data !== null && (initial === null || rule.data !== null)) return <Written v={rule.data} c={choices.data} onRead={rule.set} {...rest} />;
  const error = choices.error ?? rule.error;
  return (
    <section className={o.item} aria-label={initial === null ? t("reviews.rule.new") : t("reviews.rule.editTitle", { name: initial.name })}>
      {error === null ? <Spinner size="tiny" label={t("reviews.rule.reading")} /> : <ProblemBar problem={{ text: error, stale: false }} />}
      <div>
        <Button size="small" className={o.touch} onClick={rest.onCancel}>
          {t("office.automation.cancel")}
        </Button>
      </div>
    </section>
  );
}
