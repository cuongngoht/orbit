// WHAT ONE SCOPE SETS OF THE COMPANY'S RESOURCES (0.8.2), and what that comes to: one row per repository, MCP server,
// mailbox and (0.9.0) Teams account -- the rule this scope sets (the company: what everybody holds by default, the most anybody may be given, the
// branches nobody writes to; a department or an employee: INHERIT or a mode, and the branches it narrows to) and, beside
// it, what the employee (or the department's members) then hold and which layer decided it, read back from the API.
// Each row is saved on its own and names the version read: a rule changed meanwhile is refused (409 stale_rule) and the
// page reads it again. A temporary assistant is offered restrictions only: it holds at most what its lead holds. A scope
// the API refuses every change to (an archived department) is shown read only, with nothing to save.
import { Badge, Button, Field, Input, Select, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import {
  GRANTED_IN_PARTS,
  GRANTED_MODES,
  MAX_MODE,
  MODE_RANK,
  checkAccessRules,
  modesAllowed,
  type AccessMode,
  type AccessResource,
  type AccessResourceKind,
  type AccessRule,
  type AccessRuleChange,
  type AccessScope,
  type EffectiveAccessView,
  type GrantedMode,
} from "@orbit-web/contracts";
import { useState } from "react";
import { useI18n, type MessageKey } from "../../i18n";
import { errorCode, send } from "../../services/api";
import { ProblemBar, problemOf, useOfficeStyles, type Problem } from "./parts";

export const MODE_KEYS: Record<AccessMode, MessageKey> = {
  INHERIT: "office.accessRules.mode.INHERIT",
  NO_ACCESS: "office.accessRules.mode.NO_ACCESS",
  READ_ONLY: "office.accessRules.mode.READ_ONLY",
  READ_WRITE: "office.accessRules.mode.READ_WRITE",
};

export const LAYER_KEYS: Record<EffectiveAccessView["decidedBy"], MessageKey> = {
  inactive: "office.accessRules.layer.inactive",
  company_mandatory: "office.accessRules.layer.company_mandatory",
  company_default: "office.accessRules.layer.company_default",
  department: "office.accessRules.layer.department",
  employee: "office.accessRules.layer.employee",
  company_ceiling: "office.accessRules.layer.company_ceiling",
  lead: "office.accessRules.layer.lead",
};

const KIND_KEYS: Record<AccessResourceKind, MessageKey> = {
  repository: "office.accessRules.kind.repository",
  mcp_server: "office.accessRules.kind.mcp_server",
  mailbox: "office.accessRules.kind.mailbox",
  teams_account: "office.accessRules.kind.teams_account",
  database: "office.accessRules.kind.database",
  pipeline: "office.accessRules.kind.pipeline",
  environment: "office.accessRules.kind.environment",
};

const SECTION_KEYS: Record<AccessResourceKind, MessageKey> = {
  repository: "office.accessRules.section.repository",
  mcp_server: "office.accessRules.section.mcp_server",
  mailbox: "office.accessRules.section.mailbox",
  teams_account: "office.accessRules.section.teams_account",
  database: "office.accessRules.section.database",
  pipeline: "office.accessRules.section.pipeline",
  environment: "office.accessRules.section.environment",
};

// What is let part by part (a mailbox's folders, a Teams account's conversations), under a ceiling of the company's.
const CEILING_KEYS: Readonly<Partial<Record<AccessResourceKind, MessageKey>>> = { mailbox: "office.accessRules.mailboxCeilingLabel", teams_account: "office.accessRules.teamsCeilingLabel" };

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  section: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 2fr)",
    gap: "8px 16px",
    alignItems: "start",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
    "@media (max-width: 719px)": { gridTemplateColumns: "minmax(0, 1fr)" },
  },
  who: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0, overflowWrap: "anywhere" },
  fields: { display: "flex", flexWrap: "wrap", gap: "8px 12px", alignItems: "flex-end", minWidth: 0 },
  field: { minWidth: "160px", flexGrow: 1, flexBasis: "160px" },
  wide: { minWidth: "220px", flexGrow: 2, flexBasis: "220px" },
  holds: { display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center", minWidth: 0 },
});

// What a scope sets of a resource when it has set nothing: the company holds it closed by default under the kind's own
// ceiling; below it, INHERIT.
function unsetRule(scope: AccessScope, r: AccessResource): AccessRule {
  return { kind: r.kind, resourceId: r.id, mode: scope === "company" ? "NO_ACCESS" : "INHERIT", ceiling: null, branches: [], setBy: null, setAt: null, version: 0 };
}

const branchesOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((b) => b.trim()).filter((b) => b.length > 0))];

interface Form {
  mode: AccessMode;
  ceiling: GrantedMode;
  branches: string;
}

const formOf = (rule: AccessRule): Form => ({ mode: rule.mode, ceiling: rule.ceiling ?? MAX_MODE[rule.kind], branches: rule.branches.join(", ") });

// The modes a row offers: a temporary assistant's own setting only restricts.
function modesFor(scope: AccessScope, kind: AccessResourceKind, assistant: boolean): readonly AccessMode[] {
  const all = modesAllowed(scope, kind);
  return assistant ? all.filter((m) => m !== MAX_MODE[kind]) : all;
}

export function Holds({ view }: { view: EffectiveAccessView | undefined }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  if (view === undefined) return null;
  return (
    <div className={s.holds}>
      <Badge appearance="tint" color={view.mode === "NO_ACCESS" ? "subtle" : view.mode === "READ_WRITE" ? "brand" : "success"} style={{ borderRadius: "9999px" }}>
        {t(MODE_KEYS[view.mode])}
      </Badge>
      <Text size={200} className={o.muted}>
        {t("office.accessRules.decidedBy", { layer: t(LAYER_KEYS[view.decidedBy]) })}
      </Text>
      {view.mode !== "NO_ACCESS" && view.branches.length > 0 && (
        <Text size={200} className={o.muted}>
          {t("office.accessRules.onlyBranches", { branches: view.branches.map((list) => list.join(" | ")).join(" ∩ ") })}
        </Text>
      )}
      {view.mode === "READ_WRITE" && view.protectedBranches.length > 0 && (
        <Text size={200} className={o.muted}>
          {t("office.accessRules.protectedBranches", { branches: view.protectedBranches.join(", ") })}
        </Text>
      )}
    </div>
  );
}

function RuleRow({
  scope,
  path,
  resource,
  start,
  holds,
  assistant,
  readOnly,
  onSaved,
}: {
  scope: AccessScope;
  path: string;
  resource: AccessResource;
  start: AccessRule;
  holds: EffectiveAccessView | undefined;
  assistant: boolean;
  readOnly: boolean;
  onSaved: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [form, setForm] = useState<Form>(() => formOf(start));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const kind = resource.kind;
  const modes = modesFor(scope, kind, assistant);
  const company = scope === "company";
  // The company's rule of what is let in parts is a ceiling alone: what a grant may let, at most (No access: closed to
  // everybody).
  const ceilingOnly = company && GRANTED_IN_PARTS.includes(kind);
  const change: AccessRuleChange = {
    kind,
    resourceId: resource.id,
    mode: ceilingOnly ? "NO_ACCESS" : form.mode,
    ...(company ? { ceiling: form.ceiling } : {}),
    ...(kind === "repository" ? { branches: branchesOf(form.branches) } : {}),
    version: start.version,
  };
  const checked = checkAccessRules({ rules: [change] }, scope);
  const unchanged = form.mode === start.mode && (!company || form.ceiling === (start.ceiling ?? MAX_MODE[kind])) && branchesOf(form.branches).join(",") === start.branches.join(",");
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await send("PUT", path, { rules: [change] });
      await onSaved();
    } catch (err) {
      setProblem(problemOf(err));
      // A rule changed meanwhile: what is set now is read again (this row keeps what the person chose).
      if (errorCode(err) === "stale_rule") await onSaved();
    } finally {
      setBusy(false);
    }
  };
  const ceilings = GRANTED_MODES.filter((m) => MODE_RANK[m] <= MODE_RANK[MAX_MODE[kind]]);
  return (
    <div className={s.row} role="group" aria-label={resource.name}>
      <div className={s.who}>
        <Text weight="semibold" size={300}>
          {resource.name}
        </Text>
        <Text size={200} className={o.muted}>
          {t(KIND_KEYS[kind])}
          {resource.detail !== "" ? ` · ${resource.detail}` : ""}
        </Text>
        {!resource.available && (
          <Badge appearance="outline" color="warning" size="small" style={{ borderRadius: "9999px", alignSelf: "flex-start" }}>
            {t("office.accessRules.unavailable")}
          </Badge>
        )}
        {!company && <Holds view={holds} />}
      </div>
      <div className={o.stack} style={{ gap: "8px" }}>
        <div className={s.fields}>
          {!ceilingOnly && modes.length > 0 && (
            <Field className={s.field} label={t(company ? "office.accessRules.defaultLabel" : scope === "department" ? "office.accessRules.departmentLabel" : "office.accessRules.employeeLabel")}>
              <Select value={form.mode} disabled={readOnly} onChange={(_, d) => setForm((f) => ({ ...f, mode: d.value as AccessMode }))}>
                {modes.map((m) => (
                  <option key={m} value={m}>
                    {t(MODE_KEYS[m])}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {company && (
            <Field className={s.field} label={t((ceilingOnly ? CEILING_KEYS[kind] : undefined) ?? "office.accessRules.ceilingLabel")} hint={t("office.accessRules.ceilingHint")}>
              <Select value={form.ceiling} disabled={readOnly} onChange={(_, d) => setForm((f) => ({ ...f, ceiling: d.value as GrantedMode }))}>
                {ceilings.map((m) => (
                  <option key={m} value={m}>
                    {m === "NO_ACCESS" ? t("office.accessRules.closed") : t(MODE_KEYS[m])}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {kind === "repository" && (
            <Field className={s.wide} label={t(company ? "office.accessRules.protectedLabel" : "office.accessRules.branchesLabel")} hint={t(company ? "office.accessRules.protectedHint" : "office.accessRules.branchesHint")}>
              <Input value={form.branches} placeholder="main, release/*" readOnly={readOnly} onChange={(_, d) => setForm((f) => ({ ...f, branches: d.value }))} />
            </Field>
          )}
        </div>
        <div className={o.row}>
          {!readOnly && (
            <Button appearance="primary" size="small" disabled={busy || unchanged || !checked.ok} onClick={() => void save()} aria-label={t("office.accessRules.saveAria", { name: resource.name })}>
              {t("office.accessRules.save")}
            </Button>
          )}
          {!checked.ok && !unchanged && (
            <Text size={200} className={o.danger}>
              {checked.errors.join(" ")}
            </Text>
          )}
          {start.version > 0 && start.setAt !== null && (
            <Text size={200} className={o.muted}>
              {t("office.accessRules.setAt", { at: new Date(start.setAt).toLocaleString() })}
            </Text>
          )}
        </div>
        <ProblemBar problem={problem} />
      </div>
    </div>
  );
}

// The resources an employee's or a department's page shows: every one of the company's, as its effective access names
// them (one not usable now is decided "inactive" for whoever could hold it).
export const resourcesOf = (effective: readonly EffectiveAccessView[]): AccessResource[] => effective.map((e) => ({ kind: e.kind, id: e.resourceId, name: e.name, detail: "", available: e.decidedBy !== "inactive" }));

export function AccessRules({
  scope,
  path,
  resources,
  rules,
  effective,
  assistant = false,
  readOnly = false,
  onSaved,
}: {
  scope: AccessScope;
  // Where this scope's rules are changed (PUT).
  path: string;
  resources: AccessResource[];
  rules: AccessRule[];
  // What the employee -- or the department's members -- hold now (null: the company's own page).
  effective: EffectiveAccessView[] | null;
  assistant?: boolean;
  // Shown, never changed: a scope the API refuses every change to (an archived department).
  readOnly?: boolean;
  onSaved: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  // A department sets no rule of what is let in parts: its members read a mailbox, or a conversation, through its grant.
  const kinds: AccessResourceKind[] = scope === "department" ? ["repository", "mcp_server"] : ["repository", "mcp_server", ...GRANTED_IN_PARTS];
  return (
    <div className={s.root}>
      {kinds.map((kind) => {
        const rows = resources.filter((r) => r.kind === kind);
        return (
          <section key={kind} className={s.section} aria-label={t(SECTION_KEYS[kind])}>
            <Text weight="semibold" size={400}>
              {t(SECTION_KEYS[kind])}
            </Text>
            {rows.length === 0 ? (
              <Text size={200} className={o.muted}>
                {t("office.accessRules.none")}
              </Text>
            ) : (
              rows.map((r) => {
                const rule = rules.find((x) => x.kind === r.kind && x.resourceId === r.id) ?? unsetRule(scope, r);
                return (
                  <RuleRow
                    // A rule read again (a new version) starts its row again.
                    key={`${r.kind}:${r.id}:${rule.version}`}
                    scope={scope}
                    path={path}
                    resource={r}
                    start={rule}
                    holds={effective?.find((e) => e.kind === r.kind && e.resourceId === r.id)}
                    assistant={assistant}
                    readOnly={readOnly}
                    onSaved={onSaved}
                  />
                );
              })
            )}
          </section>
        );
      })}
    </div>
  );
}
