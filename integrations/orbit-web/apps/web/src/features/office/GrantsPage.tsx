// AUTOMATION GRANTS (0.8.2, Automation › Grants): what automation may start at all, the owner's -- from which event
// sources, from which templates, in which departments, how many missions an hour, a day and open at once, until when. A
// grant authorizes the intake of bounded work and nothing else: what that work then does is decided as any work's is,
// and its results are the owner's to accept. A change of its scope is a new revision; a grant is revoked for ever, never
// deleted. One grant has an address of its own (#/office/automation/grants/<id>).
import { Button, Checkbox, Field, Input, Link, MessageBar, MessageBarBody, Select, Spinner, Text, Textarea, makeStyles } from "@fluentui/react-components";
import { Add16Regular, Edit16Regular } from "@fluentui/react-icons";
import {
  AUTOMATION_LIMITS,
  checkCreateAutomationGrant,
  checkUpdateAutomationGrant,
  type AutomationGrantLimits,
  type AutomationGrantState,
  type AutomationGrantView,
} from "@orbit-web/contracts";
import { useState } from "react";
import { ScheduleIcon } from "../../components/SectionIcons";
import { officeHref } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { isStale } from "../../services/api";
import { useOfficeRead } from "./api";
import { automation } from "./automationApi";
import { Confirm, ListsProblem, Revisions, RevisionsToggle, StateBadge, departmentName, nameIn, useAutomationLists, useByWhom, withRecord, type AutomationLists, type Tone } from "./AutomationParts";
import { AsOf, EmptyState, ProblemBar, problemOf, useOfficeStyles, when, type Problem } from "./parts";

export const GRANT_STATE_KEYS: Record<AutomationGrantState, MessageKey> = { active: "office.grant.state.active", expired: "office.grant.state.expired", revoked: "office.grant.state.revoked" };
const STATE_TONES: Record<AutomationGrantState, Tone> = { active: "success", expired: "warning", revoked: "danger" };

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0 },
  problems: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
  choices: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
});

type T = (k: MessageKey, v?: Record<string, string | number>) => string;

export function limitsText(l: AutomationGrantLimits, t: T): string {
  const parts = [
    l.missionsPerHour === null ? null : t("office.grant.limit.hour", { n: l.missionsPerHour }),
    l.missionsPerDay === null ? null : t("office.grant.limit.day", { n: l.missionsPerDay }),
    l.openMissions === null ? null : t("office.grant.limit.open", { n: l.openMissions }),
  ].filter((x): x is string => x !== null);
  return parts.length === 0 ? t("office.grant.limit.none") : parts.join(" · ");
}

const namesOf = (ids: readonly string[], name: (id: string) => string): string => ids.map(name).join(", ");

// ---- a grant, as a card says it ---------------------------------------------------------------------------------------

function GrantFacts({ grant, lists }: { grant: AutomationGrantView; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const by = useByWhom();
  const sc = grant.scope;
  const u = grant.usage;
  return (
    <dl className={o.dl}>
      {grant.description !== "" && (
        <>
          <dt className={o.dt}>{t("office.grant.facts.description")}</dt>
          <dd className={o.dd}>{grant.description}</dd>
        </>
      )}
      <dt className={o.dt}>{t("office.grant.facts.sources")}</dt>
      <dd className={o.dd}>{namesOf(sc.sourceIds, (id) => nameIn(lists.sources, id, t("office.grant.unknownSource")))}</dd>
      <dt className={o.dt}>{t("office.grant.facts.templates")}</dt>
      <dd className={o.dd}>{namesOf(sc.templateIds, (id) => nameIn(lists.templates, id, t("office.grant.unknownTemplate")))}</dd>
      <dt className={o.dt}>{t("office.grant.facts.departments")}</dt>
      <dd className={o.dd}>{namesOf(sc.departmentIds, (id) => departmentName(lists.operations, id, t("office.grant.unknownDepartment")))}</dd>
      <dt className={o.dt}>{t("office.grant.facts.limits")}</dt>
      <dd className={o.dd}>{limitsText(sc.limits, t)}</dd>
      <dt className={o.dt}>{t("office.grant.facts.usage")}</dt>
      <dd className={o.dd}>{t("office.grant.usage", { hour: u.lastHour, day: u.lastDay, open: u.open })}</dd>
      <dt className={o.dt}>{t("office.grant.facts.until")}</dt>
      <dd className={o.dd}>
        {grant.state === "revoked"
          ? t("office.grant.revokedLine", { when: when(grant.revokedAt), by: by(grant.revokedBy), reason: grant.revokeReason ?? "—" })
          : grant.expiresAt === null
            ? t("office.grant.noExpiry")
            : grant.state === "expired"
              ? t("office.grant.expiredAt", { when: when(grant.expiresAt) })
              : t("office.grant.expiresAt", { when: when(grant.expiresAt) })}
      </dd>
    </dl>
  );
}

function GrantCard({ grant, lists, onChanged, onReload, own = false }: { grant: AutomationGrantView; lists: AutomationLists; onChanged: (g: AutomationGrantView) => void; onReload: () => void; own?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [mode, setMode] = useState<"view" | "edit" | "revoke">("view");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const revoke = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await automation.revokeGrant(grant.id, reason.trim()));
      setMode("view");
    } catch (err) {
      setProblem(problemOf(err, t("office.grant.stale")));
      if (isStale(err)) onReload();
    } finally {
      setBusy(false);
    }
  };
  if (mode === "edit")
    return (
      <GrantForm
        initial={grant}
        lists={lists}
        onSaved={(saved) => {
          onChanged(saved);
          setMode("view");
        }}
        onCancel={() => setMode("view")}
      />
    );
  return (
    <li className={o.item} aria-label={grant.name}>
      <div className={s.head}>
        <div className={s.grow}>
          {own ? (
            <Text weight="semibold">{grant.name}</Text>
          ) : (
            <Link href={officeHref("automation", "grants", grant.id)}>
              <Text weight="semibold">{grant.name}</Text>
            </Link>
          )}{" "}
          <Text size={200} className={o.muted}>
            {t("office.automation.revision", { n: grant.revision })}
          </Text>
        </div>
        <StateBadge tone={STATE_TONES[grant.state]}>{t(GRANT_STATE_KEYS[grant.state])}</StateBadge>
        {grant.state !== "revoked" && (
          <>
            <Button size="small" className={o.touch} icon={<Edit16Regular />} disabled={busy} onClick={() => setMode("edit")}>
              {t("office.automation.edit")}
            </Button>
            <Button size="small" className={o.touch} disabled={busy} onClick={() => setMode("revoke")}>
              {t("office.grant.revoke")}
            </Button>
          </>
        )}
      </div>
      {mode === "revoke" && (
        <Confirm
          title={t("office.grant.revokeTitle", { name: grant.name })}
          body={t("office.grant.revokeBody")}
          confirm={t("office.grant.revokeConfirm", { name: grant.name })}
          busy={busy}
          reason={{ label: "office.grant.revokeReason", value: reason, maxLength: AUTOMATION_LIMITS.reasonLength, onChange: setReason }}
          onConfirm={() => void revoke()}
          onCancel={() => setMode("view")}
        />
      )}
      <ProblemBar problem={problem} />
      <GrantFacts grant={grant} lists={lists} />
      <RevisionsToggle>
        <Revisions
          load={(signal) => automation.grantRevisions(grant.id, signal)}
          recordId={grant.id}
          version={grant.version}
          name={grant.name}
          what={(r) =>
            t("office.grant.revisionWhat", {
              sources: r.scope.sourceIds.length,
              templates: r.scope.templateIds.length,
              departments: r.scope.departmentIds.length,
              limits: limitsText(r.scope.limits, t),
            })
          }
        />
      </RevisionsToggle>
    </li>
  );
}

// ---- the form (a new grant, or a change of one) -------------------------------------------------------------------------

interface GrantDraft {
  name: string;
  description: string;
  sourceIds: string[];
  templateIds: string[];
  departmentIds: string[];
  perHour: string;
  perDay: string;
  open: string;
  // "keep" (a change that leaves the expiry as it is), "never", or "days".
  expiry: "keep" | "never" | "days";
  days: string;
}

const numText = (n: number | null): string => (n === null ? "" : String(n));

function draftOf(g: AutomationGrantView | null): GrantDraft {
  if (g === null) return { name: "", description: "", sourceIds: [], templateIds: [], departmentIds: [], perHour: "", perDay: "", open: "", expiry: "days", days: "90" };
  const l = g.scope.limits;
  return {
    name: g.name,
    description: g.description,
    sourceIds: [...g.scope.sourceIds],
    templateIds: [...g.scope.templateIds],
    departmentIds: [...g.scope.departmentIds],
    perHour: numText(l.missionsPerHour),
    perDay: numText(l.missionsPerDay),
    open: numText(l.openMissions),
    expiry: "keep",
    days: "90",
  };
}

// A limit as typed: empty is none, anything else is what Number makes of it (the check says when that is no limit).
const limitOf = (v: string): number | null => (v.trim() === "" ? null : Number(v.trim()));

const toggled = (list: string[], id: string, on: boolean): string[] => (on ? [...list, id] : list.filter((x) => x !== id));

// The records a grant may name: those that can still be named, and those it names already (whatever became of them).
function Choices({ label, all, chosen, onChange }: { label: string; all: readonly { id: string; name: string; gone: boolean }[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const o = useOfficeStyles();
  const s = useStyles();
  const { t } = useI18n();
  const shown = all.filter((x) => !x.gone || chosen.includes(x.id));
  return (
    <div role="group" aria-label={label} className={s.choices}>
      <Text weight="semibold" size={200}>
        {label}
      </Text>
      {shown.length === 0 ? (
        <Text size={200} className={o.muted}>
          {t("office.grant.form.nothingToChoose")}
        </Text>
      ) : (
        shown.map((x) => <Checkbox key={x.id} checked={chosen.includes(x.id)} label={x.gone ? t("office.grant.form.gone", { name: x.name }) : x.name} onChange={(_, v) => onChange(toggled(chosen, x.id, v.checked === true))} />)
      )}
    </div>
  );
}

function GrantForm({ initial, lists, onSaved, onCancel }: { initial: AutomationGrantView | null; lists: AutomationLists; onSaved: (g: AutomationGrantView) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [base, setBase] = useState(initial);
  const [d, setD] = useState<GrantDraft>(() => draftOf(initial));
  const [problems, setProblems] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<GrantDraft>) => setD((now) => ({ ...now, ...patch }));
  const L = AUTOMATION_LIMITS;
  const sources = (lists.sources ?? []).map((x) => ({ id: x.id, name: x.name, gone: x.state === "retired" }));
  const templates = (lists.templates ?? []).map((x) => ({ id: x.id, name: x.name, gone: x.state !== "active" }));
  const departments = (lists.operations?.departments ?? []).map((x) => ({ id: x.id, name: x.name, gone: x.archived }));
  const save = async () => {
    const scope = { sourceIds: d.sourceIds, templateIds: d.templateIds, departmentIds: d.departmentIds, limits: { missionsPerHour: limitOf(d.perHour), missionsPerDay: limitOf(d.perDay), openMissions: limitOf(d.open) } };
    const expiry = d.expiry === "keep" ? {} : { expiresInDays: d.expiry === "never" ? null : limitOf(d.days) };
    const body = { name: d.name.trim(), description: d.description.trim(), scope, ...expiry };
    // Held to the rules the API holds it to before it is sent (a scope that says nothing new makes no new revision).
    const created = base === null ? checkCreateAutomationGrant(body) : null;
    const updated = base !== null ? checkUpdateAutomationGrant(body) : null;
    const checked = created ?? updated;
    if (checked === null) return;
    setProblems(checked.ok ? [] : checked.errors);
    if (!checked.ok) return;
    setBusy(true);
    setProblem(null);
    setStale(false);
    try {
      if (created?.ok === true) onSaved(await automation.createGrant(created.value));
      else if (base !== null && updated?.ok === true) onSaved(await automation.updateGrant(base, updated.value));
    } catch (err) {
      if (base !== null && isStale(err)) {
        try {
          const now = await automation.grant(base.id);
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
  const title = base === null ? t("office.grant.form.createTitle") : t("office.grant.form.editTitle", { name: base.name });
  const complete = d.name.trim() !== "" && d.sourceIds.length > 0 && d.templateIds.length > 0 && d.departmentIds.length > 0;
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
            <MessageBarBody>{t("office.grant.stale")}</MessageBarBody>
          </MessageBar>
        )}
        <Text size={200} className={o.muted}>
          {t("office.grant.form.intro")}
        </Text>
        <Field label={t("office.grant.form.name")} required>
          <Input value={d.name} maxLength={L.nameLength} onChange={(_, v) => set({ name: v.value })} />
        </Field>
        <Field label={t("office.grant.form.description")}>
          <Textarea value={d.description} resize="vertical" maxLength={L.descriptionLength} onChange={(_, v) => set({ description: v.value })} />
        </Field>
        <div className={o.formGrid}>
          <Choices label={t("office.grant.form.sources")} all={sources} chosen={d.sourceIds} onChange={(ids) => set({ sourceIds: ids })} />
          <Choices label={t("office.grant.form.templates")} all={templates} chosen={d.templateIds} onChange={(ids) => set({ templateIds: ids })} />
          <Choices label={t("office.grant.form.departments")} all={departments} chosen={d.departmentIds} onChange={(ids) => set({ departmentIds: ids })} />
        </div>
        <div className={o.formGrid}>
          <Field label={t("office.grant.form.perHour")} hint={t("office.grant.form.limitHint")}>
            <Input inputMode="numeric" value={d.perHour} onChange={(_, v) => set({ perHour: v.value })} />
          </Field>
          <Field label={t("office.grant.form.perDay")} hint={t("office.grant.form.limitHint")}>
            <Input inputMode="numeric" value={d.perDay} onChange={(_, v) => set({ perDay: v.value })} />
          </Field>
          <Field label={t("office.grant.form.open")} hint={t("office.grant.form.limitHint")}>
            <Input inputMode="numeric" value={d.open} onChange={(_, v) => set({ open: v.value })} />
          </Field>
        </div>
        <div className={o.formGrid}>
          <Field label={t("office.grant.form.expiry")}>
            <Select value={d.expiry} onChange={(_, v) => set({ expiry: v.value as GrantDraft["expiry"] })}>
              {base !== null && <option value="keep">{base.expiresAt === null ? t("office.grant.form.keepNever") : t("office.grant.form.keep", { when: when(base.expiresAt) })}</option>}
              <option value="days">{t("office.grant.form.inDays")}</option>
              <option value="never">{t("office.grant.form.never")}</option>
            </Select>
          </Field>
          {d.expiry === "days" && (
            <Field label={t("office.grant.form.days")} hint={t("office.grant.form.daysHint", { max: L.grantDaysMax })}>
              <Input inputMode="numeric" value={d.days} onChange={(_, v) => set({ days: v.value })} />
            </Field>
          )}
        </div>
        {base !== null && (
          <Text size={200} className={o.muted}>
            {t("office.grant.form.revisionNote")}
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
            {t("office.grant.form.incomplete")}
          </Text>
        )}
        <div className={o.row}>
          <Button type="submit" appearance="primary" className={o.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy || !complete}>
            {base === null ? t("office.grant.form.create") : t("office.automation.save")}
          </Button>
          <Button className={o.touch} disabled={busy} onClick={onCancel}>
            {t("office.automation.cancel")}
          </Button>
        </div>
      </form>
    </section>
  );
}

// ---- the pages ------------------------------------------------------------------------------------------------------------

function OneGrant({ id, lists }: { id: string; lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const one = useOfficeRead<AutomationGrantView>((signal) => automation.grant(id, signal), [id], ["automation"]);
  const all = <Link href={officeHref("automation", "grants")}>{t("office.grant.allLink")}</Link>;
  if (one.data === null)
    return one.error !== null ? (
      <div className={o.stack}>
        <ProblemBar problem={{ text: one.errorCode === "not_found" ? t("office.grant.notFound") : one.error, stale: false }} />
        <div>{all}</div>
      </div>
    ) : (
      <Spinner label={t("office.grant.reading")} />
    );
  return (
    <div className={o.stack}>
      <div className={o.between}>
        {all}
        <AsOf at={one.loadedAt} refreshError={one.refreshError} />
      </div>
      <ul className={o.list}>
        <GrantCard grant={one.data} lists={lists} own onChanged={one.set} onReload={() => void one.reload()} />
      </ul>
    </div>
  );
}

function AllGrants({ lists }: { lists: AutomationLists }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = useOfficeRead<AutomationGrantView[]>((signal) => automation.grants(signal), [], ["automation"]);
  const [creating, setCreating] = useState(false);
  const replace = (g: AutomationGrantView) => list.set(withRecord(list.data ?? [], g));
  const ready = lists.sources !== null && lists.templates !== null && lists.operations !== null;
  return (
    <>
      <div className={o.between}>
        <AsOf at={list.loadedAt} refreshError={list.refreshError} />
        {!creating && (
          <Button className={o.touch} appearance="primary" icon={<Add16Regular />} disabled={!ready} onClick={() => setCreating(true)}>
            {t("office.grant.new")}
          </Button>
        )}
      </div>
      {creating && (
        <GrantForm
          initial={null}
          lists={lists}
          onSaved={(g) => {
            replace(g);
            setCreating(false);
          }}
          onCancel={() => setCreating(false)}
        />
      )}
      {list.data === null ? (
        list.error !== null ? (
          <ProblemBar problem={{ text: list.error, stale: false }} />
        ) : (
          <Spinner label={t("office.grant.readingAll")} />
        )
      ) : list.data.length === 0 ? (
        !creating && <EmptyState icon={<ScheduleIcon size={22} />} tone="teal" title={t("office.grant.emptyTitle")} body={t("office.grant.emptyBody")} />
      ) : (
        <ul className={o.list} aria-label={t("office.grant.listAria")}>
          {list.data.map((g) => (
            <GrantCard key={g.id} grant={g} lists={lists} onChanged={replace} onReload={() => void list.reload()} />
          ))}
        </ul>
      )}
    </>
  );
}

export function GrantsPage({ id }: { id: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const lists = useAutomationLists({ sources: true, templates: true, departments: true });
  return (
    <div className={o.page}>
      <Text size={200} className={o.muted}>
        {t("office.grant.intro")}
      </Text>
      <ListsProblem lists={lists} />
      {id !== null ? <OneGrant key={id} id={id} lists={lists} /> : <AllGrants lists={lists} />}
    </div>
  );
}
