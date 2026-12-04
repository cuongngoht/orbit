// TEMPLATES (0.8.2, Automation › Templates): the owner's words for work automation may ask for -- an external system,
// through the Enterprise API. A template says what a mission made from it is (its title, goal, deliverables, acceptance
// criteria, priority, deadline), who does it, and the INPUT a request fills in: data its employee reads
// (/input/request.json), never words of its mission -- and where a mission's accepted result is delivered (the account's
// destinations). A change of what it says is a new revision that never changes -- a mission and an approval name the
// revision they were made from -- and a template is retired, never deleted. One template has an address of its own
// (#/office/automation/templates/<id>).
import { Badge, Button, Checkbox, Field, Input, Link, MessageBar, MessageBarBody, Select, Spinner, Text, Textarea, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { Add16Regular, Delete16Regular, Edit16Regular, History16Regular } from "@fluentui/react-icons";
import {
  TEMPLATE_FIELD_TYPES,
  TEMPLATE_LIMITS,
  WORKFORCE_LIMITS,
  checkCreateMissionTemplate,
  type DestinationView,
  type MissionTarget,
  type MissionTemplateRevisionView,
  type MissionTemplateView,
  type OfficeOperations,
  type ServiceAccountView,
  type TemplateFieldType,
  type TemplateInputField,
} from "@orbit-web/contracts";
import { useState } from "react";
import { TemplateIcon } from "../../components/SectionIcons";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { errorText, get, ifMatch, isStale, send } from "../../services/api";
import { useOfficeRead, wholeOperations } from "./api";
import { automation } from "./automationApi";
import { DESTINATION_KIND_KEYS, DESTINATION_STATE_KEYS } from "./deliveryWords";
import { AsOf, EmptyState, ProblemBar, problemOf, short, useOfficeStyles, when, type Problem } from "./parts";

const TEMPLATES = "/api/automation/templates";
const templatePath = (id: string): string => `${TEMPLATES}/${encodeURIComponent(id)}`;

const FIELD_TYPE_KEYS: Record<TemplateFieldType, MessageKey> = {
  string: "office.template.field.string",
  number: "office.template.field.number",
  integer: "office.template.field.integer",
  boolean: "office.template.field.boolean",
};

const useStyles = makeStyles({
  fieldBox: { display: "flex", flexDirection: "column", gap: "8px", paddingTop: "10px", paddingRight: "12px", paddingBottom: "10px", paddingLeft: "12px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0 },
  problems: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
});

// The names a template's target, its users and its destinations are said by: the whole company's departments, employees
// and CEO, the service accounts whose grants name it, and the account's destinations (null until read).
interface Names {
  operations: OfficeOperations | null;
  serviceAccounts: readonly ServiceAccountView[];
  destinations: readonly DestinationView[] | null;
  destinationsError: string | null;
}

function useNames(): Names {
  const operations = useOfficeRead<OfficeOperations>((signal) => wholeOperations(signal), [], ["roster"]);
  const accounts = useOfficeRead<ServiceAccountView[]>((signal) => get(`/api/enterprise/service-accounts`, signal), [], ["enterprise"]);
  const destinations = useOfficeRead<DestinationView[]>((signal) => automation.destinations(signal), [], ["automation"]);
  return { operations: operations.data, serviceAccounts: accounts.data ?? [], destinations: destinations.data, destinationsError: destinations.error };
}

// A destination by its name, its kind and -- when it delivers nothing now -- its state.
function destinationText(x: DestinationView, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  const kind = t(DESTINATION_KIND_KEYS[x.kind]);
  return x.state === "enabled" ? t("office.template.destination", { name: x.name, kind }) : t("office.template.destinationState", { name: x.name, kind, state: t(DESTINATION_STATE_KEYS[x.state]) });
}

// Where its missions' accepted results are delivered: none (they stay in the office), or its destinations by name -- by
// how many while they are not read yet.
export function destinationsText(ids: readonly string[], destinations: readonly DestinationView[] | null, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  if (ids.length === 0) return t("office.template.noDestinations");
  if (destinations === null) return t("office.template.destinationsCount", { n: ids.length });
  return ids
    .map((id) => {
      const x = destinations.find((d) => d.id === id);
      return x === undefined ? t("office.template.unknownDestination") : destinationText(x, t);
    })
    .join(", ");
}

export function targetText(target: MissionTarget, names: Pick<Names, "operations">, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  if (target.kind === "ceo") return t("office.template.target.ceo");
  if (target.kind === "department") {
    const d = names.operations?.departments.find((x) => x.id === target.departmentId);
    return d === undefined ? t("office.template.target.unknownDepartment") : t("office.template.target.department", { name: d.name });
  }
  return names.operations?.employees.find((x) => x.id === target.employeeId)?.name ?? t("office.template.target.unknownEmployee");
}

export function fieldText(name: string, f: TemplateInputField, required: boolean, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  const parts = [t(FIELD_TYPE_KEYS[f.type]), required ? t("office.template.field.required") : t("office.template.field.optional")];
  if (f.type === "string") {
    if (f.minLength !== undefined && f.maxLength !== undefined) parts.push(t("office.template.field.lengths", { min: f.minLength, max: f.maxLength }));
    else if (f.maxLength !== undefined) parts.push(t("office.template.field.atMost", { n: f.maxLength }));
    else if (f.minLength !== undefined) parts.push(t("office.template.field.atLeast", { n: f.minLength }));
    if (f.enum !== undefined) parts.push(t("office.template.field.oneOf", { values: f.enum.join(", ") }));
  }
  if (f.type === "number" || f.type === "integer") {
    if (f.minimum !== undefined && f.maximum !== undefined) parts.push(t("office.template.field.range", { min: f.minimum, max: f.maximum }));
    else if (f.minimum !== undefined) parts.push(t("office.template.field.min", { n: f.minimum }));
    else if (f.maximum !== undefined) parts.push(t("office.template.field.max", { n: f.maximum }));
  }
  return `${name} — ${parts.join(", ")}${f.description !== undefined ? ` (${f.description})` : ""}`;
}

// ---- a template, as a card says it --------------------------------------------------------------------------------------

function TemplateFacts({ tp, names }: { tp: MissionTemplateView; names: Names }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const d = tp.document;
  const fields = Object.entries(d.inputSchema.properties);
  const users = names.serviceAccounts.filter((a) => a.grant.templateIds.includes(tp.id)).map((a) => a.name);
  return (
    <dl className={o.dl}>
      <dt className={o.dt}>{t("office.template.facts.title")}</dt>
      <dd className={o.dd}>{d.title}</dd>
      <dt className={o.dt}>{t("office.template.facts.target")}</dt>
      <dd className={o.dd}>{targetText(d.target, names, t)}</dd>
      <dt className={o.dt}>{t("office.template.facts.input")}</dt>
      <dd className={o.dd}>
        {fields.length === 0 ? (
          t("office.template.noFields")
        ) : (
          <ul className={o.list}>
            {fields.map(([name, f]) => (
              <li key={name}>{fieldText(name, f, d.inputSchema.required.includes(name), t)}</li>
            ))}
          </ul>
        )}
      </dd>
      <dt className={o.dt}>{t("office.template.facts.deliverables")}</dt>
      <dd className={o.dd}>{d.deliverables.length === 0 ? t("office.template.noDeliverables") : d.deliverables.map((x) => (x.required ? x.name : t("office.template.optionalFile", { name: x.name }))).join(", ")}</dd>
      <dt className={o.dt}>{t("office.template.facts.criteria")}</dt>
      <dd className={o.dd}>{d.acceptanceCriteria.length === 0 ? t("office.template.noCriteria") : d.acceptanceCriteria.join(" · ")}</dd>
      <dt className={o.dt}>{t("office.template.facts.terms")}</dt>
      <dd className={o.dd}>{t("office.template.terms", { priority: d.priority, deadline: d.deadlineHours === null ? t("office.template.deadline.none") : t("office.template.deadline.hours", { n: d.deadlineHours }) })}</dd>
      <dt className={o.dt}>{t("office.template.facts.destinations")}</dt>
      <dd className={o.dd}>{destinationsText(d.destinationIds, names.destinations, t)}</dd>
      <dt className={o.dt}>{t("office.template.facts.usedBy")}</dt>
      <dd className={o.dd}>{users.length === 0 ? t("office.template.notUsed") : users.join(", ")}</dd>
    </dl>
  );
}

function Revisions({ tp }: { tp: MissionTemplateView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  // Read again when the template moved (an edit is a new revision).
  const list = useResource<MissionTemplateRevisionView[]>((signal) => get(`${templatePath(tp.id)}/revisions`, signal), [tp.id, tp.version]);
  if (list.data === null) return list.error !== null ? <ProblemBar problem={{ text: list.error, stale: false }} /> : <Spinner size="tiny" label={t("office.template.readingRevisions")} />;
  return (
    <ul className={o.list} aria-label={t("office.template.revisionsAria", { name: tp.name })}>
      {list.data.map((r) => (
        <li key={r.revision}>
          <Text size={200}>{t("office.template.revisionLine", { n: r.revision, when: when(r.createdAt), title: r.document.title })}</Text>{" "}
          <Text size={200} className={o.mono}>
            {short(r.digest)}
          </Text>
        </li>
      ))}
    </ul>
  );
}

function TemplateCard({ tp, names, onChanged, onReload }: { tp: MissionTemplateView; names: Names; onChanged: (tp: MissionTemplateView) => void; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [editing, setEditing] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const setState = async (state: MissionTemplateView["state"]) => {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await send<MissionTemplateView>("PATCH", templatePath(tp.id), { state }, ifMatch(tp.version)));
      setRetiring(false);
    } catch (err) {
      setProblem(problemOf(err, t("office.template.stale")));
      if (isStale(err)) onReload();
    } finally {
      setBusy(false);
    }
  };
  if (editing)
    return (
      <TemplateForm
        initial={tp}
        names={names}
        onSaved={(saved) => {
          onChanged(saved);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  return (
    <li className={o.item} aria-label={tp.name}>
      <div className={s.head}>
        <div className={s.grow}>
          <Link href={officeHref("automation", "templates", tp.id)}>
            <Text weight="semibold">{tp.name}</Text>
          </Link>{" "}
          <Text size={200} className={o.muted}>
            {t("office.template.revision", { n: tp.revision })}
          </Text>
        </div>
        <Badge appearance="tint" size="small" color={tp.state === "active" ? "success" : "informative"}>
          {tp.state === "active" ? t("office.template.state.active") : t("office.template.state.retired")}
        </Badge>
        <Button size="small" className={o.touch} icon={<Edit16Regular />} disabled={busy} onClick={() => setEditing(true)}>
          {t("office.template.edit")}
        </Button>
        {tp.state === "active" ? (
          <Button size="small" className={o.touch} disabled={busy} onClick={() => setRetiring(true)}>
            {t("office.template.retire")}
          </Button>
        ) : (
          <Button size="small" className={o.touch} disabled={busy} onClick={() => void setState("active")}>
            {t("office.template.activate")}
          </Button>
        )}
      </div>
      {retiring && (
        <section className={o.form} aria-label={t("office.template.retireTitle", { name: tp.name })}>
          <Text weight="semibold">{t("office.template.retireTitle", { name: tp.name })}</Text>
          <Text size={200}>{t("office.template.retireBody")}</Text>
          <div className={o.row}>
            <Button appearance="primary" className={o.touch} disabled={busy} onClick={() => void setState("retired")}>
              {t("office.template.retireConfirm", { name: tp.name })}
            </Button>
            <Button className={o.touch} disabled={busy} onClick={() => setRetiring(false)}>
              {t("office.template.cancel")}
            </Button>
          </div>
        </section>
      )}
      <ProblemBar problem={problem} />
      <TemplateFacts tp={tp} names={names} />
      <div>
        <Button size="small" appearance="subtle" className={o.touch} icon={<History16Regular />} aria-expanded={history} onClick={() => setHistory((v) => !v)}>
          {history ? t("office.template.hideRevisions") : t("office.template.revisions")}
        </Button>
      </div>
      {history && <Revisions tp={tp} />}
    </li>
  );
}

// ---- the form (a new template, or a change of one) ------------------------------------------------------------------------

interface FieldDraft {
  // Which row it is while it is edited (a name can be typed over).
  row: number;
  name: string;
  type: TemplateFieldType;
  required: boolean;
  description: string;
  min: string;
  max: string;
  values: string;
}

interface TemplateDraft {
  name: string;
  title: string;
  goal: string;
  // "department:<id>", "employee:<id>" or "ceo".
  target: string;
  deliverables: string;
  criteria: string;
  priority: string;
  deadline: string;
  fields: FieldDraft[];
  // The destinations its missions' accepted results are delivered to.
  destinationIds: string[];
}

const targetKey = (x: MissionTarget): string => (x.kind === "ceo" ? "ceo" : x.kind === "department" ? `department:${x.departmentId}` : `employee:${x.employeeId}`);
function targetOf(key: string): MissionTarget | null {
  if (key === "ceo") return { kind: "ceo" };
  const [kind, id] = key.split(":", 2);
  if (kind === "department" && id) return { kind: "department", departmentId: id };
  if (kind === "employee" && id) return { kind: "employee", employeeId: id };
  return null;
}

const numText = (n: number | undefined): string => (n === undefined ? "" : String(n));
function fieldDraftOf(row: number, name: string, f: TemplateInputField, required: boolean): FieldDraft {
  const min = f.type === "string" ? f.minLength : f.minimum;
  const max = f.type === "string" ? f.maxLength : f.maximum;
  return { row, name, type: f.type, required, description: f.description ?? "", min: numText(min), max: numText(max), values: (f.enum ?? []).join("\n") };
}

function draftOf(tp: MissionTemplateView | null): TemplateDraft {
  if (tp === null) return { name: "", title: "", goal: "", target: "", deliverables: "", criteria: "", priority: "5", deadline: "", fields: [], destinationIds: [] };
  const d = tp.document;
  return {
    name: tp.name,
    title: d.title,
    goal: d.goal,
    target: targetKey(d.target),
    deliverables: d.deliverables.map((x) => x.name).join(", "),
    criteria: d.acceptanceCriteria.join("\n"),
    priority: String(d.priority),
    deadline: d.deadlineHours === null ? "" : String(d.deadlineHours),
    fields: Object.entries(d.inputSchema.properties).map(([name, f], i) => fieldDraftOf(i, name, f, d.inputSchema.required.includes(name))),
    destinationIds: [...d.destinationIds],
  };
}

// A number as typed: empty is none, anything else is what Number makes of it (the check says when that is no number).
const numberOf = (v: string): number | undefined => (v.trim() === "" ? undefined : Number(v.trim()));

function fieldOf(f: FieldDraft): TemplateInputField {
  const out: TemplateInputField = { type: f.type };
  if (f.description.trim() !== "") out.description = f.description.trim();
  const min = numberOf(f.min);
  const max = numberOf(f.max);
  if (f.type === "string") {
    if (min !== undefined) out.minLength = min;
    if (max !== undefined) out.maxLength = max;
    // One per line: a value may hold a comma.
    const values = f.values
      .split("\n")
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
    if (values.length > 0) out.enum = values;
  }
  if (f.type === "number" || f.type === "integer") {
    if (min !== undefined) out.minimum = min;
    if (max !== undefined) out.maximum = max;
  }
  return out;
}

// What the draft says, as the document the API keeps. What the form does not change is kept as it was: the research
// sources a template already had, and whether each file it already named is required (a new one is).
function documentOf(d: TemplateDraft, base: MissionTemplateView | null): Record<string, unknown> {
  const wasRequired = new Map((base?.document.deliverables ?? []).map((x) => [x.name, x.required]));
  const properties: Record<string, TemplateInputField> = {};
  for (const f of d.fields) properties[f.name.trim()] = fieldOf(f);
  return {
    title: d.title.trim(),
    goal: d.goal.trim(),
    target: targetOf(d.target),
    deliverables: d.deliverables
      .split(",")
      .map((x) => x.trim())
      .filter((x) => x.length > 0)
      .map((name) => ({ name, required: wasRequired.get(name) ?? true })),
    acceptanceCriteria: d.criteria
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0),
    priority: numberOf(d.priority) ?? 5,
    deadlineHours: numberOf(d.deadline) ?? null,
    workspaceId: base?.document.workspaceId ?? null,
    sourceRevisionIds: base?.document.sourceRevisionIds ?? [],
    destinationIds: d.destinationIds,
    inputSchema: { type: "object", properties, required: d.fields.filter((f) => f.required).map((f) => f.name.trim()), additionalProperties: false },
  };
}

function FieldEditor({ f, n, onChange, onRemove }: { f: FieldDraft; n: number; onChange: (patch: Partial<FieldDraft>) => void; onRemove: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const numeric = f.type === "number" || f.type === "integer";
  return (
    <div className={s.fieldBox} role="group" aria-label={t("office.template.form.fieldAria", { n })}>
      <div className={o.formGrid}>
        <Field label={t("office.template.form.fieldName")} hint={t("office.template.form.fieldNameHint")} required>
          <Input value={f.name} maxLength={64} onChange={(_, v) => onChange({ name: v.value })} />
        </Field>
        <Field label={t("office.template.form.fieldType")}>
          <Select value={f.type} onChange={(_, v) => onChange({ type: v.value as TemplateFieldType, min: "", max: "", values: "" })}>
            {TEMPLATE_FIELD_TYPES.map((ty) => (
              <option key={ty} value={ty}>
                {t(FIELD_TYPE_KEYS[ty])}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("office.template.form.fieldDescription")}>
          <Input value={f.description} maxLength={TEMPLATE_LIMITS.descriptionLength} onChange={(_, v) => onChange({ description: v.value })} />
        </Field>
        {f.type === "string" && (
          <>
            <Field label={t("office.template.form.fieldMinLength")}>
              <Input inputMode="numeric" value={f.min} onChange={(_, v) => onChange({ min: v.value })} />
            </Field>
            <Field label={t("office.template.form.fieldMaxLength")}>
              <Input inputMode="numeric" value={f.max} onChange={(_, v) => onChange({ max: v.value })} />
            </Field>
            <Field label={t("office.template.form.fieldValues")}>
              <Textarea value={f.values} resize="vertical" onChange={(_, v) => onChange({ values: v.value })} />
            </Field>
          </>
        )}
        {numeric && (
          <>
            <Field label={t("office.template.form.fieldMinimum")}>
              <Input inputMode="decimal" value={f.min} onChange={(_, v) => onChange({ min: v.value })} />
            </Field>
            <Field label={t("office.template.form.fieldMaximum")}>
              <Input inputMode="decimal" value={f.max} onChange={(_, v) => onChange({ max: v.value })} />
            </Field>
          </>
        )}
      </div>
      <div className={o.row}>
        <Checkbox checked={f.required} label={t("office.template.form.fieldRequired")} onChange={(_, v) => onChange({ required: v.checked === true })} />
        <Button size="small" appearance="subtle" className={o.touch} icon={<Delete16Regular />} onClick={onRemove}>
          {t("office.template.form.removeField")}
        </Button>
      </div>
    </div>
  );
}

// Where its missions' accepted results are delivered: any of the account's destinations but a retired one -- though one the
// revision in force already names (`named`), retired since, stays offered, said retired, until a person takes it out.
// Nothing chosen: results stay in the office.
function DestinationsField({ chosen, named, names, onChange }: { chosen: readonly string[]; named: readonly string[]; names: Names; onChange: (ids: string[]) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const all = names.destinations;
  // A retired destination is offered only where the template names it or the form holds it (one retired while it was
  // being chosen stays in sight, ticked, until it is let go), so nothing the form sends is out of sight.
  const offered = (all ?? []).filter((x) => x.state !== "retired" || named.includes(x.id) || chosen.includes(x.id));
  // One chosen that the account's list does not hold is still shown, for the same reason.
  const unnamed = all === null ? [] : chosen.filter((id) => !all.some((x) => x.id === id));
  const full = chosen.length >= TEMPLATE_LIMITS.destinations;
  // Those the template names keep their order, whatever was let go and taken again; new ones follow, as they were taken.
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...chosen.filter((x) => x !== id), id] : chosen.filter((x) => x !== id);
    onChange([...named.filter((x) => next.includes(x)), ...next.filter((x) => !named.includes(x))]);
  };
  return (
    <div role="group" aria-label={t("office.template.form.destinations")} className={o.form}>
      <Text weight="semibold">{t("office.template.form.destinations")}</Text>
      <Text size={200} className={o.muted}>
        {t("office.template.form.destinationsHint", { n: TEMPLATE_LIMITS.destinations })}
      </Text>
      {all === null && names.destinationsError !== null && <ProblemBar problem={{ text: names.destinationsError, stale: false }} />}
      {all === null && names.destinationsError === null && <Spinner size="tiny" label={t("office.template.form.readingDestinations")} />}
      {all !== null && offered.length === 0 && unnamed.length === 0 && <Text size={200}>{t("office.template.form.noDestinations")}</Text>}
      {offered.map((x) => {
        const on = chosen.includes(x.id);
        return <Checkbox key={x.id} checked={on} disabled={!on && full} label={destinationText(x, t)} onChange={(_, v) => toggle(x.id, v.checked === true)} />;
      })}
      {unnamed.map((id) => (
        <Checkbox key={id} checked label={t("office.template.form.unnamedDestination", { id: id.slice(0, 8) })} onChange={() => toggle(id, false)} />
      ))}
      <div>
        <Link href={officeHref("automation", "destinations")}>{t("office.template.form.manageDestinations")}</Link>
      </div>
    </div>
  );
}

function TemplateForm({ initial, names, onSaved, onCancel }: { initial: MissionTemplateView | null; names: Names; onSaved: (tp: MissionTemplateView) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  // The version a change is made against: a stale answer replaces it, and the form, by the current one.
  const [base, setBase] = useState(initial);
  const [d, setD] = useState<TemplateDraft>(() => draftOf(initial));
  const [nextRow, setNextRow] = useState(() => d.fields.length);
  const [problems, setProblems] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<TemplateDraft>) => setD((now) => ({ ...now, ...patch }));
  const setField = (row: number, patch: Partial<FieldDraft>) => setD((now) => ({ ...now, fields: now.fields.map((f) => (f.row === row ? { ...f, ...patch } : f)) }));
  const addField = () => {
    setD((now) => ({ ...now, fields: [...now.fields, { row: nextRow, name: "", type: "string", required: false, description: "", min: "", max: "", values: "" }] }));
    setNextRow((n) => n + 1);
  };
  const departments = (names.operations?.departments ?? []).filter((x) => !x.archived || targetKey({ kind: "department", departmentId: x.id }) === d.target);
  const employees = names.operations?.employees ?? [];
  const save = async () => {
    const body = { name: d.name.trim(), document: documentOf(d, base) };
    // Held to the rules the API holds it to before it is sent: what is wrong is said here, all of it at once.
    const checked = checkCreateMissionTemplate(body);
    const names_ = d.fields.map((f) => f.name.trim());
    const twice = names_.filter((x, i) => x !== "" && names_.indexOf(x) !== i);
    const errors = [...(checked.ok ? [] : checked.errors), ...twice.map((x) => `inputSchema.properties: ${x} is named twice`)];
    setProblems(errors);
    if (errors.length > 0 || !checked.ok) return;
    setBusy(true);
    setProblem(null);
    setStale(false);
    try {
      onSaved(base === null ? await send<MissionTemplateView>("POST", TEMPLATES, checked.value) : await send<MissionTemplateView>("PATCH", templatePath(base.id), checked.value, ifMatch(base.version)));
    } catch (err) {
      if (base !== null && isStale(err)) {
        try {
          const now = await get<MissionTemplateView>(templatePath(base.id));
          setBase(now);
          setD(draftOf(now));
          setNextRow(Object.keys(now.document.inputSchema.properties).length);
          setStale(true);
        } catch (again) {
          setProblem({ text: errorText(again), stale: false });
        }
      } else setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  const title = base === null ? t("office.template.form.createTitle") : t("office.template.form.editTitle", { name: base.name });
  const sources = base?.document.sourceRevisionIds.length ?? 0;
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
            <MessageBarBody>{t("office.template.stale")}</MessageBarBody>
          </MessageBar>
        )}
        <div className={o.formGrid}>
          <Field label={t("office.template.form.name")} required>
            <Input value={d.name} maxLength={TEMPLATE_LIMITS.nameLength} onChange={(_, v) => set({ name: v.value })} />
          </Field>
          <Field label={t("office.template.form.title")} required>
            <Input value={d.title} maxLength={WORKFORCE_LIMITS.titleLength} onChange={(_, v) => set({ title: v.value })} />
          </Field>
        </div>
        <Field label={t("office.template.form.goal")} hint={t("office.template.form.goalHint")} required>
          <Textarea value={d.goal} resize="vertical" maxLength={WORKFORCE_LIMITS.goalLength} onChange={(_, v) => set({ goal: v.value })} />
        </Field>
        <div className={o.formGrid}>
          <Field label={t("office.template.form.target")} required>
            <Select value={d.target} onChange={(_, v) => set({ target: v.value })}>
              <option value="" disabled>
                {t("office.template.form.chooseTarget")}
              </option>
              <optgroup label={t("office.template.form.departments")}>
                {departments.map((x) => (
                  <option key={x.id} value={`department:${x.id}`}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t("office.template.form.company")}>
                <option value="ceo">{t("office.template.target.ceo")}</option>
              </optgroup>
              <optgroup label={t("office.template.form.employees")}>
                {employees.map((x) => (
                  <option key={x.id} value={`employee:${x.id}`}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            </Select>
          </Field>
          <Field label={t("office.template.form.deliverables")}>
            <Input value={d.deliverables} onChange={(_, v) => set({ deliverables: v.value })} />
          </Field>
          <Field label={t("office.template.form.priority")}>
            <Input inputMode="numeric" value={d.priority} onChange={(_, v) => set({ priority: v.value })} />
          </Field>
          <Field label={t("office.template.form.deadline")}>
            <Input inputMode="numeric" value={d.deadline} onChange={(_, v) => set({ deadline: v.value })} />
          </Field>
        </div>
        <Field label={t("office.template.form.criteria")}>
          <Textarea value={d.criteria} resize="vertical" onChange={(_, v) => set({ criteria: v.value })} />
        </Field>
        <div className={o.divider} />
        <div role="group" aria-label={t("office.template.form.fields")} className={o.form}>
          <Text weight="semibold">{t("office.template.form.fields")}</Text>
          <Text size={200} className={o.muted}>
            {t("office.template.form.fieldsHint")}
          </Text>
          {d.fields.map((f, i) => (
            <FieldEditor key={f.row} f={f} n={i + 1} onChange={(patch) => setField(f.row, patch)} onRemove={() => setD((now) => ({ ...now, fields: now.fields.filter((x) => x.row !== f.row) }))} />
          ))}
          <div>
            <Button className={o.touch} icon={<Add16Regular />} disabled={d.fields.length >= TEMPLATE_LIMITS.fields} onClick={addField}>
              {t("office.template.form.addField")}
            </Button>
          </div>
        </div>
        <div className={o.divider} />
        <DestinationsField chosen={d.destinationIds} named={base?.document.destinationIds ?? []} names={names} onChange={(destinationIds) => set({ destinationIds })} />
        {sources > 0 && (
          <Text size={200} className={o.muted}>
            {t("office.template.form.sourcesKept", { n: sources })}
          </Text>
        )}
        {base !== null && (
          <Text size={200} className={o.muted}>
            {t("office.template.form.revisionNote")}
          </Text>
        )}
        {problems.length > 0 && (
          <MessageBar intent="error" layout="multiline">
            <MessageBarBody>
              {t("office.template.form.problems")}
              <ul className={s.problems}>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </MessageBarBody>
          </MessageBar>
        )}
        <ProblemBar problem={problem} />
        <div className={o.row}>
          <Button type="submit" appearance="primary" className={o.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy || d.name.trim() === "" || d.title.trim() === "" || d.goal.trim() === "" || d.target === ""}>
            {base === null ? t("office.template.form.create") : t("office.template.form.save")}
          </Button>
          <Button className={o.touch} disabled={busy} onClick={onCancel}>
            {t("office.template.form.cancel")}
          </Button>
        </div>
      </form>
    </section>
  );
}

// ---- the pages ------------------------------------------------------------------------------------------------------------

function OneTemplate({ id, names }: { id: string; names: Names }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const one = useOfficeRead<MissionTemplateView>((signal) => get(templatePath(id), signal), [id], ["automation"]);
  const all = <Link href={officeHref("automation", "templates")}>{t("office.template.allLink")}</Link>;
  if (one.data === null)
    return one.error !== null ? (
      <div className={o.stack}>
        <ProblemBar problem={{ text: one.errorCode === "not_found" ? t("office.template.notFound") : one.error, stale: false }} />
        <div>{all}</div>
      </div>
    ) : (
      <Spinner label={t("office.template.reading")} />
    );
  return (
    <div className={o.stack}>
      <div>{all}</div>
      <ul className={o.list}>
        <TemplateCard tp={one.data} names={names} onChanged={one.set} onReload={() => void one.reload()} />
      </ul>
    </div>
  );
}

function AllTemplates({ names }: { names: Names }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = useOfficeRead<MissionTemplateView[]>((signal) => get(TEMPLATES, signal), [], ["automation"]);
  const [creating, setCreating] = useState(false);
  const replace = (tp: MissionTemplateView) => {
    const now = list.data ?? [];
    list.set(now.some((x) => x.id === tp.id) ? now.map((x) => (x.id === tp.id ? tp : x)) : [...now, tp]);
  };
  return (
    <>
      <div className={o.between}>
        <AsOf at={list.loadedAt} refreshError={list.refreshError} />
        {!creating && (
          <Button className={o.touch} appearance="primary" icon={<Add16Regular />} disabled={names.operations === null} onClick={() => setCreating(true)}>
            {t("office.template.new")}
          </Button>
        )}
      </div>
      {creating && (
        <TemplateForm
          initial={null}
          names={names}
          onSaved={(tp) => {
            replace(tp);
            setCreating(false);
          }}
          onCancel={() => setCreating(false)}
        />
      )}
      {list.data === null ? (
        list.error !== null ? (
          <ProblemBar problem={{ text: list.error, stale: false }} />
        ) : (
          <Spinner label={t("office.template.reading")} />
        )
      ) : list.data.length === 0 ? (
        !creating && <EmptyState icon={<TemplateIcon size={22} />} tone="teal" title={t("office.template.emptyTitle")} body={t("office.template.emptyBody")} />
      ) : (
        <ul className={o.list} aria-label={t("office.template.listAria")}>
          {list.data.map((tp) => (
            <TemplateCard key={tp.id} tp={tp} names={names} onChanged={replace} onReload={() => void list.reload()} />
          ))}
        </ul>
      )}
    </>
  );
}

export function TemplatesPage({ id }: { id: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const names = useNames();
  return (
    <div className={o.page}>
      <Text size={200} className={o.muted}>
        {t("office.template.intro")}
      </Text>
      {id !== null ? <OneTemplate key={id} id={id} names={names} /> : <AllTemplates names={names} />}
    </div>
  );
}
