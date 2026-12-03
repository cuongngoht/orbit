// SETTINGS › API ACCESS (0.8.2): the account's SERVICE ACCOUNTS -- each one of the owner's other systems, let ask ONE
// department for missions made from the owner's templates, through /api/v1 with keys of its own -- and what they asked.
// A grant names its department, what it may do, the templates it may use and its limits; a change of it is a new
// revision, and a request keeps the one it was taken under. A key's secret is shown once, when it is issued, and leaves
// the page when the person closes it: Orbit Web keeps only its digest. A key is revoked with a reason, never deleted.
// Every result a key's missions make is accepted by the owner; a key decides on none.
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
  MessageBar,
  MessageBarBody,
  Radio,
  RadioGroup,
  Select,
  Spinner,
  Text,
  makeStyles,
  shorthands,
  tokens,
  type BadgeProps,
} from "@fluentui/react-components";
import { Add16Regular, Copy16Regular, Edit16Regular, Key16Regular } from "@fluentui/react-icons";
import {
  ENTERPRISE_LIMITS,
  ENTERPRISE_SCOPES,
  type ApiKeyView,
  type Department,
  type EnterpriseRequestPage,
  type EnterpriseRequestRecord,
  type EnterpriseRequestState,
  type EnterpriseScope,
  type IssuedApiKey,
  type MissionTemplateView,
  type Roster,
  type ServiceAccountGrant,
  type ServiceAccountLimits,
  type ServiceAccountView,
} from "@orbit-web/contracts";
import { useId, useState } from "react";
import { hrefOf, officeHref } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { errorText, get, ifMatch, isStale, send } from "../../services/api";
import { useOfficeRead } from "../office/api";
import { usePagedList } from "../office/pagedList";

const PAGE = 20;
const EXPIRY_CHOICES = ["30", "90", "365", "never"] as const;
type Expiry = (typeof EXPIRY_CHOICES)[number];

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  card: { display: "flex", flexDirection: "column", gap: "10px", paddingTop: "12px", paddingRight: "14px", paddingBottom: "12px", paddingLeft: "14px", borderRadius: "12px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  grow: { flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  facts: { display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", columnGap: "12px", rowGap: "4px", marginTop: 0, marginBottom: 0 },
  term: { color: tokens.colorNeutralForeground3 },
  detail: { marginLeft: 0, minWidth: 0, overflowWrap: "anywhere" },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "8px" },
  row: { display: "flex", alignItems: "flex-start", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, overflowWrap: "anywhere" },
  form: { display: "flex", flexDirection: "column", gap: "10px", maxWidth: "560px" },
  limits: { display: "flex", gap: "8px", flexWrap: "wrap" },
  limit: { flexBasis: "150px", flexGrow: 1 },
  actions: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  secret: { fontFamily: tokens.fontFamilyMonospace },
  dangerBtn: { backgroundColor: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand, ":hover": { backgroundColor: tokens.colorPaletteRedBorderActive, color: tokens.colorNeutralForegroundOnBrand } },
});

// The names the page shows ids by: the departments of the roster (archived ones too, for a grant that still names one)
// and the account's templates.
interface Directory {
  departments: readonly Department[];
  templates: readonly MissionTemplateView[];
}

const SCOPE_KEYS: Record<EnterpriseScope, MessageKey> = {
  "missions:create": "settings.apiAccess.scope.missions:create",
  "missions:read": "settings.apiAccess.scope.missions:read",
  "artifacts:read": "settings.apiAccess.scope.artifacts:read",
};
const KEY_STATE_KEYS: Record<ApiKeyView["state"], MessageKey> = { live: "settings.apiAccess.key.state.live", expired: "settings.apiAccess.key.state.expired", revoked: "settings.apiAccess.key.state.revoked" };
const KEY_STATE_COLORS: Record<ApiKeyView["state"], BadgeProps["color"]> = { live: "success", expired: "informative", revoked: "danger" };
const REQUEST_STATE_KEYS: Record<EnterpriseRequestState, MessageKey> = {
  accepted: "settings.apiAccess.requests.state.accepted",
  awaiting_approval: "settings.apiAccess.requests.state.awaiting_approval",
  refused: "settings.apiAccess.requests.state.refused",
  rejected: "settings.apiAccess.requests.state.rejected",
  expired: "settings.apiAccess.requests.state.expired",
  failed: "settings.apiAccess.requests.state.failed",
};
const REQUEST_STATE_COLORS: Record<EnterpriseRequestState, BadgeProps["color"]> = { accepted: "success", awaiting_approval: "warning", refused: "danger", rejected: "danger", expired: "informative", failed: "danger" };

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
const moment = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const SA_PATH = "/api/enterprise/service-accounts";
const saPath = (id: string): string => `${SA_PATH}/${encodeURIComponent(id)}`;

// A template whose missions go to this department -- active or retired.
const goesTo = (tp: MissionTemplateView, departmentId: string): boolean => tp.document.target.kind === "department" && tp.document.target.departmentId === departmentId;
// A template a service account of this department may be given: active, and its missions go to the department.
const forDepartment = (tp: MissionTemplateView, departmentId: string): boolean => tp.state === "active" && goesTo(tp, departmentId);

// Runs one change, with the button busy while it runs and its refusal said beside it.
function useAct() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async <T,>(work: () => Promise<T>, then: (v: T) => void, failed?: (err: unknown) => boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      then(await work());
    } catch (err) {
      if (failed === undefined || !failed(err)) setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, act };
}

function ErrorText({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <MessageBar intent="error">
      <MessageBarBody>{text}</MessageBarBody>
    </MessageBar>
  );
}

// ---- the grant, as a card says it ---------------------------------------------------------------------------------------

function GrantFacts({ account, dir }: { account: ServiceAccountView; dir: Directory }) {
  const { t } = useI18n();
  const s = useStyles();
  const g = account.grant;
  const department = dir.departments.find((d) => d.id === g.departmentId);
  const templates = g.templateIds.map((id) => dir.templates.find((tp) => tp.id === id)?.name ?? t("settings.apiAccess.unknownTemplate"));
  const limits = [
    g.limits.missionsPerHour === null ? null : t("settings.apiAccess.limits.perHour", { n: g.limits.missionsPerHour }),
    g.limits.missionsPerDay === null ? null : t("settings.apiAccess.limits.perDay", { n: g.limits.missionsPerDay }),
    g.limits.openMissions === null ? null : t("settings.apiAccess.limits.open", { n: g.limits.openMissions }),
  ].filter((x): x is string => x !== null);
  return (
    <dl className={s.facts}>
      <dt className={s.term}>{t("settings.apiAccess.grant.department")}</dt>
      <dd className={s.detail}>{department?.name ?? t("settings.apiAccess.unknownDepartment")}</dd>
      <dt className={s.term}>{t("settings.apiAccess.grant.scopes")}</dt>
      <dd className={s.detail}>{g.scopes.map((sc) => t(SCOPE_KEYS[sc])).join(" · ")}</dd>
      <dt className={s.term}>{t("settings.apiAccess.grant.templates")}</dt>
      <dd className={s.detail}>{templates.length === 0 ? t("settings.apiAccess.grant.noTemplates") : templates.join(" · ")}</dd>
      <dt className={s.term}>{t("settings.apiAccess.grant.limits")}</dt>
      <dd className={s.detail}>
        {limits.length === 0 ? t("settings.apiAccess.limits.none") : limits.join(" · ")} <span className={s.muted}>({t("settings.apiAccess.grant.revision", { n: g.revision })})</span>
      </dd>
    </dl>
  );
}

// ---- keys ---------------------------------------------------------------------------------------------------------------

// A live key offers its revocation while nothing else is under way on its card.
function KeyRow({ k, onRevoke }: { k: ApiKeyView; onRevoke: ((k: ApiKeyView) => void) | null }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <li className={s.row}>
      <div className={s.grow}>
        <div className={s.head}>
          <Text className={s.code}>{k.prefix}</Text>
          <Badge appearance="tint" size="small" color={KEY_STATE_COLORS[k.state]}>
            {t(KEY_STATE_KEYS[k.state])}
          </Badge>
        </div>
        <Text size={200} className={s.muted}>
          {t("settings.apiAccess.key.meta", { created: day(k.createdAt), expires: k.expiresAt === null ? t("settings.apiAccess.key.never") : day(k.expiresAt), used: k.lastUsedAt === null ? t("settings.apiAccess.key.notUsed") : moment(k.lastUsedAt) })}
        </Text>
        {k.revokedAt !== null && (
          <Text size={200} className={s.muted}>
            {t("settings.apiAccess.key.revokedMeta", { at: moment(k.revokedAt), reason: k.revokeReason ?? "" })}
          </Text>
        )}
      </div>
      {k.state === "live" && onRevoke !== null && (
        <Button size="small" onClick={() => onRevoke(k)} aria-label={t("settings.apiAccess.revokeNamed", { prefix: k.prefix })}>
          {t("settings.apiAccess.revoke")}
        </Button>
      )}
    </li>
  );
}

// The one moment a key's secret is on the page. Closing drops it: nothing here can show it again.
function SecretDialog({ issued, name, onClose }: { issued: IssuedApiKey; name: string; onClose: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  // Whether the key was copied, or this browser would not let the page copy it (no clipboard: a page that is not served
  // over HTTPS, or a refusal) -- then it is copied by hand, from the field.
  const [copy, setCopy] = useState<"idle" | "copied" | "unavailable">("idle");
  const copyKey = () => {
    const clipboard = typeof navigator === "undefined" ? undefined : (navigator.clipboard as Clipboard | undefined);
    if (clipboard === undefined) return setCopy("unavailable");
    void clipboard.writeText(issued.secret).then(
      () => setCopy("copied"),
      () => setCopy("unavailable"),
    );
  };
  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className="orbit-touch">
        <DialogBody>
          <DialogTitle>{t("settings.apiAccess.secret.title")}</DialogTitle>
          <DialogContent>
            <div className={s.form}>
              <Text>{name}</Text>
              <MessageBar intent="warning">
                <MessageBarBody>{t("settings.apiAccess.secret.body")}</MessageBarBody>
              </MessageBar>
              <Input className={s.secret} readOnly value={issued.secret} aria-label={t("settings.apiAccess.secret.aria")} onFocus={(e) => e.currentTarget.select()} />
              {copy === "unavailable" && (
                <MessageBar intent="info">
                  <MessageBarBody>{t("settings.apiAccess.secret.copyUnavailable")}</MessageBarBody>
                </MessageBar>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <Button icon={<Copy16Regular />} onClick={copyKey}>
              {copy === "copied" ? t("settings.apiAccess.secret.copied") : t("settings.apiAccess.secret.copy")}
            </Button>
            <Button appearance="primary" onClick={onClose}>
              {t("settings.apiAccess.secret.done")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function IssueKey({ account, onIssued, onCancel }: { account: ServiceAccountView; onIssued: (k: IssuedApiKey) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [expiry, setExpiry] = useState<Expiry>("90");
  const { busy, error, act } = useAct();
  const live = account.keys.filter((k) => k.state === "live").length;
  const full = live >= ENTERPRISE_LIMITS.liveKeys;
  const issue = () => void act(() => send<IssuedApiKey>("POST", `${saPath(account.id)}/keys`, { expiresInDays: expiry === "never" ? null : Number(expiry) }), onIssued);
  return (
    <div className={s.form}>
      <Field label={t("settings.apiAccess.issue.expires")}>
        <RadioGroup value={expiry} onChange={(_, d) => setExpiry(d.value as Expiry)}>
          {EXPIRY_CHOICES.map((c) => (
            <Radio key={c} value={c} label={c === "never" ? t("settings.apiAccess.issue.never") : t("settings.apiAccess.issue.days", { n: c })} />
          ))}
        </RadioGroup>
      </Field>
      {full && (
        <MessageBar intent="info">
          <MessageBarBody>{t("settings.apiAccess.issue.limit", { n: ENTERPRISE_LIMITS.liveKeys })}</MessageBarBody>
        </MessageBar>
      )}
      <ErrorText text={error} />
      <div className={s.actions}>
        <Button appearance="primary" icon={busy ? <Spinner size="extra-tiny" /> : <Key16Regular />} disabled={busy || full} onClick={issue}>
          {t("settings.apiAccess.issue")}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          {t("settings.apiAccess.form.cancel")}
        </Button>
      </div>
    </div>
  );
}

function RevokeKey({ account, k, onRevoked, onCancel }: { account: ServiceAccountView; k: ApiKeyView; onRevoked: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [reason, setReason] = useState("");
  const { busy, error, act } = useAct();
  const revoke = () => void act(() => send<ApiKeyView>("POST", `${saPath(account.id)}/keys/${encodeURIComponent(k.id)}/revoke`, { reason: reason.trim() }), onRevoked);
  return (
    <section className={s.form} aria-label={t("settings.apiAccess.revokeTitle", { prefix: k.prefix })}>
      <Text weight="semibold">{t("settings.apiAccess.revokeTitle", { prefix: k.prefix })}</Text>
      <Text size={200}>{t("settings.apiAccess.revokeBody")}</Text>
      <Field label={t("settings.apiAccess.revokeReason")} required>
        <Input value={reason} maxLength={ENTERPRISE_LIMITS.reasonLength} onChange={(_, d) => setReason(d.value)} />
      </Field>
      <ErrorText text={error} />
      <div className={s.actions}>
        <Button className={s.dangerBtn} appearance="primary" disabled={busy || reason.trim() === ""} onClick={revoke}>
          {t("settings.apiAccess.revokeNamed", { prefix: k.prefix })}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          {t("settings.apiAccess.form.cancel")}
        </Button>
      </div>
    </section>
  );
}

// ---- a service account's form (new, or a change of one) -----------------------------------------------------------------

interface Draft {
  name: string;
  description: string;
  departmentId: string;
  scopes: EnterpriseScope[];
  templateIds: string[];
  perHour: string;
  perDay: string;
  open: string;
}

const numText = (n: number | null): string => (n === null ? "" : String(n));
const draftOf = (a: ServiceAccountView | null): Draft =>
  a === null
    ? { name: "", description: "", departmentId: "", scopes: ["missions:create", "missions:read"], templateIds: [], perHour: "", perDay: "", open: "" }
    : {
        name: a.name,
        description: a.description,
        departmentId: a.grant.departmentId,
        scopes: [...a.grant.scopes],
        templateIds: [...a.grant.templateIds],
        perHour: numText(a.grant.limits.missionsPerHour),
        perDay: numText(a.grant.limits.missionsPerDay),
        open: numText(a.grant.limits.openMissions),
      };

// Empty: no limit; a whole number 1-max: that limit; anything else: undefined (not a limit).
const limitOf = (text: string, max: number): number | null | undefined => {
  const v = text.trim();
  if (v === "") return null;
  const n = Number(v);
  return /^\d+$/.test(v) && n >= 1 && n <= max ? n : undefined;
};

function limitsOf(d: Draft): ServiceAccountLimits | null {
  const missionsPerHour = limitOf(d.perHour, ENTERPRISE_LIMITS.missionsPerHourMax);
  const missionsPerDay = limitOf(d.perDay, ENTERPRISE_LIMITS.missionsPerDayMax);
  const openMissions = limitOf(d.open, ENTERPRISE_LIMITS.openMissionsMax);
  if (missionsPerHour === undefined || missionsPerDay === undefined || openMissions === undefined) return null;
  return { missionsPerHour, missionsPerDay, openMissions };
}

const toggled = <T,>(list: readonly T[], v: T, on: boolean): T[] => (on ? [...list.filter((x) => x !== v), v] : list.filter((x) => x !== v));

function ServiceAccountForm({ initial, dir, onSaved, onCancel }: { initial: ServiceAccountView | null; dir: Directory; onSaved: (a: ServiceAccountView) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  // The version the change is made against: a stale answer replaces it, with the form, by the current one.
  const [base, setBase] = useState(initial);
  const [d, setD] = useState<Draft>(() => draftOf(initial));
  const [stale, setStale] = useState(false);
  const { busy, error, setError, act } = useAct();
  const ids = useId();
  const set = (patch: Partial<Draft>) => setD((now) => ({ ...now, ...patch }));
  const departments = dir.departments.filter((x) => !x.archived || x.id === d.departmentId);
  // The templates it may be given: the department's active ones, and any the grant names now (to take one away).
  const offered = dir.templates.filter((tp) => forDepartment(tp, d.departmentId) || d.templateIds.includes(tp.id));
  const limits = limitsOf(d);
  const ready = d.name.trim() !== "" && d.departmentId !== "" && d.scopes.length > 0 && limits !== null;
  // Another department keeps only the templates that go to it -- a retired one the grant names too, which goes nowhere
  // else: choosing its department again never takes it away unseen.
  const chooseDepartment = (departmentId: string) => set({ departmentId, templateIds: d.templateIds.filter((id) => dir.templates.some((tp) => tp.id === id && goesTo(tp, departmentId))) });
  const labelOf = (tp: MissionTemplateView): string =>
    !goesTo(tp, d.departmentId) ? `${tp.name} (${t("settings.apiAccess.form.templateElsewhere")})` : tp.state === "retired" ? `${tp.name} (${t("settings.apiAccess.form.templateRetired")})` : tp.name;
  const save = () => {
    if (limits === null) return setError(t("settings.apiAccess.form.limitInvalid"));
    const grant: ServiceAccountGrant = { departmentId: d.departmentId, scopes: ENTERPRISE_SCOPES.filter((sc) => d.scopes.includes(sc)), templateIds: d.templateIds, limits };
    const body = { name: d.name.trim(), description: d.description.trim(), grant };
    setStale(false);
    void act(
      () => (base === null ? send<ServiceAccountView>("POST", SA_PATH, body) : send<ServiceAccountView>("PATCH", saPath(base.id), body, ifMatch(base.version))),
      onSaved,
      (err) => {
        if (base === null || !isStale(err)) return false;
        void get<ServiceAccountView>(saPath(base.id)).then((now) => {
          setBase(now);
          setD(draftOf(now));
          setStale(true);
        }, (again) => setError(errorText(again)));
        return true;
      },
    );
  };
  return (
    <section className={s.card} aria-label={base === null ? t("settings.apiAccess.form.createTitle") : t("settings.apiAccess.form.editTitle", { name: base.name })}>
      <Text weight="semibold">{base === null ? t("settings.apiAccess.form.createTitle") : t("settings.apiAccess.form.editTitle", { name: base.name })}</Text>
      <div className={s.form}>
        {stale && (
          <MessageBar intent="warning">
            <MessageBarBody>{t("settings.apiAccess.stale")}</MessageBarBody>
          </MessageBar>
        )}
        <Field label={t("settings.apiAccess.form.name")} required>
          <Input value={d.name} maxLength={ENTERPRISE_LIMITS.nameLength} onChange={(_, v) => set({ name: v.value })} />
        </Field>
        <Field label={t("settings.apiAccess.form.description")}>
          <Input value={d.description} maxLength={ENTERPRISE_LIMITS.descriptionLength} onChange={(_, v) => set({ description: v.value })} />
        </Field>
        <Field label={t("settings.apiAccess.form.department")} required>
          <Select value={d.departmentId} onChange={(_, v) => chooseDepartment(v.value)}>
            <option value="" disabled>
              {t("settings.apiAccess.form.chooseDepartment")}
            </option>
            {departments.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        </Field>
        <div role="group" aria-labelledby={`${ids}-scopes`}>
          <Text id={`${ids}-scopes`} weight="semibold" size={200}>
            {t("settings.apiAccess.form.scopes")}
          </Text>
          {ENTERPRISE_SCOPES.map((sc) => (
            <div key={sc}>
              <Checkbox checked={d.scopes.includes(sc)} label={t(SCOPE_KEYS[sc])} onChange={(_, v) => set({ scopes: toggled(d.scopes, sc, v.checked === true) })} />
            </div>
          ))}
        </div>
        {d.departmentId !== "" && (
          <div role="group" aria-labelledby={`${ids}-templates`}>
            <Text id={`${ids}-templates`} weight="semibold" size={200}>
              {t("settings.apiAccess.form.templates")}
            </Text>
            <Text as="p" size={200} className={s.muted}>
              {offered.length === 0 ? t("settings.apiAccess.form.noTemplatesHere") : t("settings.apiAccess.form.templatesHint")}
            </Text>
            {offered.map((tp) => (
              <div key={tp.id}>
                <Checkbox checked={d.templateIds.includes(tp.id)} label={labelOf(tp)} onChange={(_, v) => set({ templateIds: toggled(d.templateIds, tp.id, v.checked === true) })} />
              </div>
            ))}
          </div>
        )}
        <div role="group" aria-labelledby={`${ids}-limits`}>
          <Text id={`${ids}-limits`} weight="semibold" size={200}>
            {t("settings.apiAccess.form.limits")}
          </Text>
          <div className={s.limits}>
            <Field className={s.limit} label={t("settings.apiAccess.form.perHour")} validationMessage={limitOf(d.perHour, ENTERPRISE_LIMITS.missionsPerHourMax) === undefined ? t("settings.apiAccess.form.limitInvalid") : undefined}>
              <Input inputMode="numeric" value={d.perHour} onChange={(_, v) => set({ perHour: v.value })} />
            </Field>
            <Field className={s.limit} label={t("settings.apiAccess.form.perDay")} validationMessage={limitOf(d.perDay, ENTERPRISE_LIMITS.missionsPerDayMax) === undefined ? t("settings.apiAccess.form.limitInvalid") : undefined}>
              <Input inputMode="numeric" value={d.perDay} onChange={(_, v) => set({ perDay: v.value })} />
            </Field>
            <Field className={s.limit} label={t("settings.apiAccess.form.open")} validationMessage={limitOf(d.open, ENTERPRISE_LIMITS.openMissionsMax) === undefined ? t("settings.apiAccess.form.limitInvalid") : undefined}>
              <Input inputMode="numeric" value={d.open} onChange={(_, v) => set({ open: v.value })} />
            </Field>
          </div>
        </div>
        {base !== null && (
          <Text size={200} className={s.muted}>
            {t("settings.apiAccess.form.grantNote")}
          </Text>
        )}
        <ErrorText text={error} />
        <div className={s.actions}>
          <Button appearance="primary" icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy || !ready} onClick={save}>
            {base === null ? t("settings.apiAccess.form.create") : t("settings.apiAccess.form.save")}
          </Button>
          <Button disabled={busy} onClick={onCancel}>
            {t("settings.apiAccess.form.cancel")}
          </Button>
        </div>
      </div>
    </section>
  );
}

// ---- one service account ------------------------------------------------------------------------------------------------

type Mode = { kind: "view" } | { kind: "edit" } | { kind: "issue" } | { kind: "revoke"; key: ApiKeyView };

function ServiceAccountCard({ account, dir, onChanged }: { account: ServiceAccountView; dir: Directory; onChanged: (a: ServiceAccountView) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  // The secret of the key just issued, until the person closes it.
  const [issued, setIssued] = useState<IssuedApiKey | null>(null);
  const [stale, setStale] = useState(false);
  const { busy, error, setError, act } = useAct();
  // A key issued or revoked moves the service account: it is read again, keys and version both.
  const readAgain = () => void get<ServiceAccountView>(saPath(account.id)).then(onChanged, (err) => setError(errorText(err)));
  const setState = (state: ServiceAccountView["state"]) => {
    setStale(false);
    void act(() => send<ServiceAccountView>("PATCH", saPath(account.id), { state }, ifMatch(account.version)), onChanged, (err) => {
      if (!isStale(err)) return false;
      setStale(true);
      readAgain();
      return true;
    });
  };
  if (mode.kind === "edit")
    return (
      <ServiceAccountForm
        initial={account}
        dir={dir}
        onSaved={(a) => {
          onChanged(a);
          setMode({ kind: "view" });
        }}
        onCancel={() => setMode({ kind: "view" })}
      />
    );
  const keys = account.keys;
  return (
    <section className={s.card} aria-label={account.name}>
      <div className={s.head}>
        <div className={s.grow}>
          <Text weight="semibold">{account.name}</Text>
          {account.description !== "" && (
            <Text size={200} className={s.muted}>
              {account.description}
            </Text>
          )}
        </div>
        <Badge appearance="tint" size="small" color={account.state === "active" ? "success" : "informative"}>
          {account.state === "active" ? t("settings.apiAccess.state.active") : t("settings.apiAccess.state.disabled")}
        </Badge>
        <Button size="small" icon={<Edit16Regular />} disabled={busy} onClick={() => setMode({ kind: "edit" })}>
          {t("settings.apiAccess.edit")}
        </Button>
        <Button size="small" disabled={busy} onClick={() => setState(account.state === "active" ? "disabled" : "active")}>
          {account.state === "active" ? t("settings.apiAccess.disable") : t("settings.apiAccess.enable")}
        </Button>
      </div>
      {account.state === "disabled" && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("settings.apiAccess.disabledNote")}</MessageBarBody>
        </MessageBar>
      )}
      {stale && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("settings.apiAccess.stale")}</MessageBarBody>
        </MessageBar>
      )}
      <ErrorText text={error} />
      <GrantFacts account={account} dir={dir} />
      <div className={s.head}>
        <Text weight="semibold" size={200} className={s.grow}>
          {t("settings.apiAccess.keys")}
        </Text>
        {mode.kind === "view" && account.state === "active" && (
          <Button size="small" icon={<Key16Regular />} onClick={() => setMode({ kind: "issue" })}>
            {t("settings.apiAccess.issue")}
          </Button>
        )}
      </div>
      {mode.kind === "issue" && (
        <IssueKey
          account={account}
          onIssued={(k) => {
            setIssued(k);
            setMode({ kind: "view" });
            readAgain();
          }}
          onCancel={() => setMode({ kind: "view" })}
        />
      )}
      {mode.kind === "revoke" && (
        <RevokeKey
          account={account}
          k={mode.key}
          onRevoked={() => {
            setMode({ kind: "view" });
            readAgain();
          }}
          onCancel={() => setMode({ kind: "view" })}
        />
      )}
      {keys.length === 0 ? (
        <Text size={200} className={s.muted}>
          {t("settings.apiAccess.noKeys")}
        </Text>
      ) : (
        <ul className={s.list} aria-label={t("settings.apiAccess.keys")}>
          {keys.map((k) => (
            <KeyRow key={k.id} k={k} onRevoke={mode.kind === "view" ? (key) => setMode({ kind: "revoke", key }) : null} />
          ))}
        </ul>
      )}
      {issued !== null && <SecretDialog issued={issued} name={account.name} onClose={() => setIssued(null)} />}
    </section>
  );
}

// ---- what the account's systems asked ------------------------------------------------------------------------------------

const requestsPath = (serviceAccountId: string, cursor: string | null): string =>
  `/api/enterprise/requests?limit=${PAGE}${serviceAccountId === "" ? "" : `&serviceAccountId=${encodeURIComponent(serviceAccountId)}`}${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;

function RequestRow({ r, dir }: { r: EnterpriseRequestRecord; dir: Directory }) {
  const { t } = useI18n();
  const s = useStyles();
  const template = dir.templates.find((tp) => tp.id === r.templateId)?.name ?? t("settings.apiAccess.unknownTemplate");
  return (
    <li className={s.row}>
      <Badge appearance="tint" size="small" color={REQUEST_STATE_COLORS[r.state]}>
        {t(REQUEST_STATE_KEYS[r.state])}
      </Badge>
      <div className={s.grow}>
        <Text size={200}>{t("settings.apiAccess.requests.meta", { when: moment(r.createdAt), account: r.serviceAccountName, template, revision: r.templateRevision })}</Text>
        {r.externalRef !== null && (
          <Text size={200} className={s.muted}>
            {t("settings.apiAccess.requests.ref", { ref: r.externalRef })}
          </Text>
        )}
        {r.reason !== null && (
          <Text size={200} className={s.muted}>
            {r.reason.message}
          </Text>
        )}
      </div>
      {r.missionId !== null && <Link href={officeHref("mission", r.missionId)}>{t("settings.apiAccess.requests.mission")}</Link>}
      {r.state === "awaiting_approval" && r.approvalId !== null && <Link href={hrefOf({ view: { view: "governance", page: "approvals", item: r.approvalId }, settings: null })}>{t("settings.apiAccess.requests.approval")}</Link>}
    </li>
  );
}

function RequestPages({ first, serviceAccountId, dir }: { first: EnterpriseRequestPage; serviceAccountId: string; dir: Directory }) {
  const { t } = useI18n();
  const s = useStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: EnterpriseRequestPage) => p.items,
    cursorOf: (p: EnterpriseRequestPage) => p.nextCursor,
    fetchPage: (cursor, signal) => get<EnterpriseRequestPage>(requestsPath(serviceAccountId, cursor), signal),
    idOf: (r: EnterpriseRequestRecord) => r.requestId,
  });
  if (paged.items.length === 0)
    return (
      <Text size={200} className={s.muted}>
        {t("settings.apiAccess.requests.empty")}
      </Text>
    );
  return (
    <>
      <ul className={s.list} aria-label={t("settings.apiAccess.requests.aria")}>
        {paged.items.map((r) => (
          <RequestRow key={r.requestId} r={r} dir={dir} />
        ))}
      </ul>
      <ErrorText text={paged.error} />
      {paged.hasMore && (
        <div>
          <Button size="small" disabled={paged.loadingMore} onClick={paged.loadMore}>
            {paged.loadingMore ? t("settings.apiAccess.requests.loading") : t("settings.apiAccess.requests.loadMore")}
          </Button>
        </div>
      )}
    </>
  );
}

function Requests({ accounts, dir }: { accounts: readonly ServiceAccountView[]; dir: Directory }) {
  const { t } = useI18n();
  const s = useStyles();
  const [serviceAccountId, setServiceAccountId] = useState("");
  const first = useOfficeRead<EnterpriseRequestPage>((signal) => get(requestsPath(serviceAccountId, null), signal), [serviceAccountId], ["enterprise"]);
  return (
    <section className={s.card} aria-label={t("settings.apiAccess.requests.title")}>
      <div className={s.head}>
        <div className={s.grow}>
          <Text weight="semibold">{t("settings.apiAccess.requests.title")}</Text>
          <Text size={200} className={s.muted}>
            {t("settings.apiAccess.requests.about")}
          </Text>
        </div>
        <Field label={t("settings.apiAccess.requests.filter")}>
          <Select value={serviceAccountId} onChange={(_, v) => setServiceAccountId(v.value)}>
            <option value="">{t("settings.apiAccess.requests.all")}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {first.data === null ? (
        first.error !== null ? <ErrorText text={first.error} /> : <Spinner size="tiny" label={t("settings.apiAccess.requests.loading")} />
      ) : (
        // Another filter is another list: nothing loaded for one is shown under another.
        <RequestPages key={serviceAccountId} first={first.data} serviceAccountId={serviceAccountId} dir={dir} />
      )}
    </section>
  );
}

// ---- the section ----------------------------------------------------------------------------------------------------------

export function ApiAccessSection() {
  const { t } = useI18n();
  const s = useStyles();
  const accounts = useOfficeRead<ServiceAccountView[]>((signal) => get(SA_PATH, signal), [], ["enterprise"]);
  const templates = useOfficeRead<MissionTemplateView[]>((signal) => get("/api/automation/templates", signal), [], ["automation"]);
  const roster = useOfficeRead<Roster>((signal) => get("/api/office/roster", signal), [], ["roster"]);
  const [creating, setCreating] = useState(false);
  const dir: Directory = { departments: roster.data?.departments ?? [], templates: templates.data ?? [] };
  const list = accounts.data;
  const replace = (a: ServiceAccountView) => accounts.set(list === null ? [a] : list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]);
  return (
    <div className={s.root}>
      <Text>{t("settings.apiAccess.intro")}</Text>
      <Text size={200} className={s.muted}>
        {t("settings.apiAccess.howToCall", { base: "/api/v1", openapi: "/api/v1/openapi.json" })}
      </Text>
      {templates.data !== null && templates.data.every((tp) => tp.state !== "active") && (
        <MessageBar intent="info">
          <MessageBarBody>
            {t("settings.apiAccess.noTemplates")} <Link href={officeHref("automation", "templates")}>{t("settings.apiAccess.templatesLink")}</Link>
          </MessageBarBody>
        </MessageBar>
      )}
      <ErrorText text={accounts.error ?? templates.error ?? roster.error} />
      {creating ? (
        <ServiceAccountForm
          initial={null}
          dir={dir}
          onSaved={(a) => {
            replace(a);
            setCreating(false);
          }}
          onCancel={() => setCreating(false)}
        />
      ) : (
        <div>
          <Button appearance="primary" icon={<Add16Regular />} disabled={roster.data === null || templates.data === null} onClick={() => setCreating(true)}>
            {t("settings.apiAccess.new")}
          </Button>
        </div>
      )}
      {list === null ? (
        accounts.error === null && <Spinner size="tiny" label={t("settings.apiAccess.loading")} />
      ) : list.length === 0 ? (
        !creating && (
          <Text size={200} className={s.muted}>
            {t("settings.apiAccess.empty")}
          </Text>
        )
      ) : (
        <div className={s.root} role="list" aria-label={t("settings.apiAccess.listAria")}>
          {list.map((a) => (
            <div key={a.id} role="listitem">
              <ServiceAccountCard account={a} dir={dir} onChanged={replace} />
            </div>
          ))}
        </div>
      )}
      {list !== null && <Requests accounts={list} dir={dir} />}
    </div>
  );
}
