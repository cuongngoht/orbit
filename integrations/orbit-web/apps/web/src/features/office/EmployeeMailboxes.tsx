// ONE EMPLOYEE'S -- OR ONE DEPARTMENT'S -- MAILBOXES (0.8.2): the account's mailboxes (Settings › Connectors), each off
// until a person lets the employee (or every member of the department, unless its own grant says otherwise) read it --
// then only the folders (Microsoft) or labels (Gmail) chosen, never junk or trash; their attachments
// only if let; and, if the mailbox's sign-in may send, replies and new mail only to the addresses or @domains on the
// grant's allow-list (every recipient of every mail, a reply's too), each mail decided by the account's policy. A grant
// may run out. Orbit Web reads for the employee with the mailbox's own sign-in, which never enters its sandbox. While
// the mailbox's sign-in does not work (or its folders cannot be read), what a grant lets read is shown as it is, and it
// can only be turned off: any other change needs the mailbox to answer. A page left open past a grant's end stops
// offering to keep that end, and asks how long instead -- never a default that would widen the grant.
import { Badge, Button, Checkbox, Field, Link, MessageBar, MessageBarBody, Select, Spinner, Switch, Text, Textarea, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { CheckmarkCircle16Regular, Mail20Regular } from "@fluentui/react-icons";
import { EMAIL_LIMITS, recipientEntryOf, type EmployeeDetail, type MailboxFoldersView, type MailboxGrantView, type UpdateMailboxAccess } from "@orbit-web/contracts";
import { useState } from "react";
import { IconBadge } from "../../components/SectionIcons";
import { settingsHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useStillAhead } from "../../hooks/useStillAhead";
import { useI18n } from "../../i18n";
import { errorCode, errorText, send } from "../../services/api";
import { email } from "../settings/emailApi";
import { CONNECTION_STATE, PROVIDER_NAME } from "../settings/emailWords";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  box: { display: "flex", flexDirection: "column", gap: "10px", paddingTop: "12px", paddingRight: "14px", paddingBottom: "12px", paddingLeft: "14px", borderRadius: "12px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), backgroundColor: tokens.colorNeutralBackground2, minWidth: 0 },
  folders: { display: "flex", flexDirection: "column", gap: "2px", maxHeight: "240px", overflowY: "auto", paddingTop: "6px", paddingRight: "8px", paddingBottom: "6px", paddingLeft: "8px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), backgroundColor: "var(--orbit-card-bg)" },
  saved: { display: "inline-flex", alignItems: "center", gap: "4px", color: tokens.colorPaletteGreenForeground1 },
  group: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  wrong: { color: tokens.colorPaletteRedForeground1 },
});

// How long a grant lasts from when it is saved: as it stands now (a grant that runs out), or a choice.
const EXPIRY_CHOICES = ["never", "7", "30", "90", "365"] as const;
const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

// Whether the grant in force runs out, and has not yet: then a change may keep its end, to the second.
const runsOut = (g: MailboxGrantView, nowMs: number): boolean => g.enabled && g.expiresAt !== null && Date.parse(g.expiresAt) > nowMs;
const runsOutNow = (g: MailboxGrantView): boolean => runsOut(g, Date.now());

// What the allow-list box says, as entries: each address or @domain once, in lower case, and what is not one.
export function allowListOf(text: string): { entries: string[]; wrong: string[] } {
  const entries: string[] = [];
  const wrong: string[] = [];
  for (const word of text.split(/[\s,;]+/).filter((w) => w !== "")) {
    const entry = recipientEntryOf(word);
    if (entry === null) wrong.push(word);
    else if (!entries.includes(entry)) entries.push(entry);
  }
  return { entries, wrong };
}

interface Form {
  enabled: boolean;
  folders: string[];
  attachments: boolean;
  reply: boolean;
  send: boolean;
  recipients: string;
  expiry: string;
}

// A grant in force whose end has come keeps nothing, and is given no end for the person (""): they choose one.
const formOf = (g: MailboxGrantView, keepable: boolean): Form => ({
  enabled: g.enabled,
  folders: g.folders.map((f) => f.id),
  attachments: g.attachments,
  reply: g.reply,
  send: g.send,
  recipients: g.recipients.join("\n"),
  expiry: keepable ? "keep" : g.enabled && g.expiresAt !== null ? "" : "never",
});

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

function changeOf(g: MailboxGrantView, f: Form, entries: string[]): UpdateMailboxAccess {
  if (!f.enabled) return { connectionId: g.connectionId, enabled: false, folders: [], attachments: false, reply: false, send: false, recipients: [], expiresInDays: null };
  const writes = f.reply || f.send;
  const expiresInDays = f.expiry === "keep" ? "keep" : f.expiry === "never" ? null : Number(f.expiry);
  return { connectionId: g.connectionId, enabled: true, folders: f.folders, attachments: f.attachments, reply: f.reply, send: f.send, recipients: writes ? entries : [], expiresInDays };
}

function unchangedFrom(g: MailboxGrantView, f: Form, entries: string[]): boolean {
  if (f.enabled !== g.enabled) return false;
  if (!f.enabled) return true;
  return sameSet(f.folders, g.folders.map((x) => x.id)) && f.attachments === g.attachments && f.reply === g.reply && f.send === g.send && sameSet(f.reply || f.send ? entries : [], g.recipients) && (f.expiry === "keep" || (f.expiry === "never" && g.expiresAt === null));
}

// The folders the grant names, as it names them: while the mailbox's folders cannot be read, nothing of them can change.
function GrantedFolders({ g, form }: { g: MailboxGrantView; form: Form }) {
  const s = useStyles();
  if (g.folders.length === 0) return null;
  return (
    <div className={s.folders}>
      {g.folders.map((f) => (
        <Checkbox key={f.id} label={f.name} checked={form.folders.includes(f.id)} disabled />
      ))}
    </div>
  );
}

// Read only: the folders the grant names, as they stand -- the mailbox is not asked for its list.
function FolderChoice({ g, form, readOnly, setFolders }: { g: MailboxGrantView; form: Form; readOnly: boolean; setFolders: (ids: string[]) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const working = g.connectionState === "connected" && !readOnly;
  const listing = useResource<MailboxFoldersView>(working ? (signal) => email.folders(g.connectionId, signal) : null, [g.connectionId, g.connectionState, readOnly]);
  const listed = listing.data?.folders ?? [];
  // A folder the grant names that the mailbox no longer lists: shown, so a person may take it off.
  const gone = g.folders.filter((f) => form.folders.includes(f.id) && !listed.some((l) => l.id === f.id));
  const toggle = (id: string, on: boolean) => setFolders(on ? [...form.folders, id] : form.folders.filter((x) => x !== id));
  // A group of its own, not a Field: a Field names ONE control, and would give its label (and its id) to every box.
  const label = t("office.mailboxes.folders", { count: form.folders.length });
  return (
    <div role="group" aria-label={label} className={s.group}>
      <Text weight="semibold" size={200}>
        {label}
      </Text>
      {!working || listing.data === null ? (
        !working || listing.error !== null ? (
          <>
            {listing.error !== null && (
              <Text size={200} className={o.muted}>
                {t("office.mailboxes.foldersUnreadable", { error: listing.error })}
              </Text>
            )}
            <GrantedFolders g={g} form={form} />
          </>
        ) : (
          <Spinner size="tiny" label={t("office.mailboxes.readingFolders")} />
        )
      ) : (
        <div className={s.folders}>
          {listed.map((f) => (
            <Checkbox
              key={f.id}
              label={f.grantable ? f.name : t("office.mailboxes.neverGranted", { name: f.name })}
              disabled={!f.grantable && !form.folders.includes(f.id)}
              checked={form.folders.includes(f.id)}
              onChange={(_, d) => toggle(f.id, d.checked === true)}
            />
          ))}
          {gone.map((f) => (
            <Checkbox key={f.id} label={t("office.mailboxes.notListed", { name: f.name })} checked onChange={() => toggle(f.id, false)} />
          ))}
          {listing.data.truncated && (
            <Text size={200} className={o.muted}>
              {t("office.mailboxes.truncated", { count: EMAIL_LIMITS.folders })}
            </Text>
          )}
        </div>
      )}
      {form.folders.length > EMAIL_LIMITS.grantFolders && (
        <Text size={200} className={s.wrong} role="alert">
          {t("office.mailboxes.foldersTooMany", { count: EMAIL_LIMITS.grantFolders })}
        </Text>
      )}
    </div>
  );
}

// Whose grants these are: an employee's own, or a department's (what its members read unless their own grant says
// otherwise).
export interface MailboxHolder {
  kind: "employee" | "department";
  id: string;
  name: string;
}

const accessPathOf = (h: MailboxHolder): string => (h.kind === "employee" ? `/api/employees/${h.id}/access` : `/api/departments/${h.id}/access`);

function MailboxCard({ holder, start, readOnly }: { holder: MailboxHolder; start: MailboxGrantView; readOnly: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [saved, setSaved] = useState(start);
  // The grant's end as a page left open sees it: ahead until it comes. An end Orbit Web said there is none to keep (its
  // clock is the one that counts) is not offered again.
  const ahead = useStillAhead(saved.expiresAt);
  const [noKeep, setNoKeep] = useState<string | null>(null);
  const live = saved.enabled && (saved.expiresAt === null || ahead);
  const keepable = live && saved.expiresAt !== null && noKeep !== saved.expiresAt;
  const [form, setForm] = useState<Form>(() => formOf(start, runsOutNow(start)));
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const working = saved.connectionState === "connected";
  const writes = form.reply || form.send;
  const { entries, wrong } = allowListOf(form.recipients);
  // "Keep" chosen when there is no end to keep any more: nothing is chosen -- never a default that would widen the grant.
  const expiry = form.expiry === "keep" && !keepable ? "" : form.expiry;
  const choice: Form = { ...form, expiry };
  const unchanged = unchangedFrom(saved, choice, entries);
  const incomplete =
    form.enabled && (form.folders.length === 0 || form.folders.length > EMAIL_LIMITS.grantFolders || expiry === "" || (writes && (entries.length === 0 || wrong.length > 0)) || entries.length > EMAIL_LIMITS.recipients);
  const save = async () => {
    setBusy(true);
    setError(null);
    setSaid(false);
    try {
      const next = await send<{ mailboxes: MailboxGrantView[] }>("PUT", accessPathOf(holder), { mailboxes: [changeOf(saved, choice, entries)] });
      const mine = next.mailboxes.find((m) => m.connectionId === saved.connectionId);
      if (mine !== undefined) {
        setSaved(mine);
        setForm(formOf(mine, runsOutNow(mine)));
      }
      setSaid(true);
    } catch (err) {
      if (errorCode(err) === "nothing_to_keep") setNoKeep(saved.expiresAt);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const state = CONNECTION_STATE[saved.connectionState];
  const ranOut = saved.expiresAt !== null && !live;
  return (
    <section className={o.card} aria-label={saved.mailbox}>
      <div className={o.between}>
        <div className={s.head}>
          <IconBadge icon={<Mail20Regular />} tone={live ? "brand" : working ? "success" : "neutral"} size="md" />
          <div className={s.grow}>
            <Text weight="semibold" size={400}>
              {saved.mailbox}
            </Text>
            <Text size={200} className={o.muted}>
              {t(PROVIDER_NAME[saved.provider])}
              {live && saved.grantedAt !== null && ` · ${t("office.mailboxes.grantedAt", { when: day(saved.grantedAt) })}`}
              {live && saved.expiresAt !== null && ` · ${t("office.mailboxes.until", { when: day(saved.expiresAt) })}`}
              {ranOut && ` · ${t("office.mailboxes.expired", { when: day(saved.expiresAt as string) })}`}
            </Text>
          </div>
        </div>
        <Badge appearance="tint" color={state.color} style={{ borderRadius: "9999px" }}>
          {t(state.key)}
        </Badge>
      </div>
      {!working && (
        <Text size={200} className={o.muted}>
          {t("office.mailboxes.notWorkingBefore")}
          <Link href={settingsHref("connectors")}>{t("office.mailboxes.settingsConnectors")}</Link>
          {t("office.mailboxes.notWorkingAfter")}
        </Text>
      )}
      <Switch checked={form.enabled} disabled={readOnly || (!working && !form.enabled)} label={t(holder.kind === "employee" ? "office.mailboxes.letRead" : "office.mailboxes.letDepartmentRead", { name: holder.name, mailbox: saved.mailbox })} onChange={(_, d) => set({ enabled: d.checked })} />
      {form.enabled && (
        <div className={s.box}>
          {!working && (
            <Text size={200} className={o.muted}>
              {t("office.mailboxes.keptAsIs")}
            </Text>
          )}
          <FolderChoice g={saved} form={form} readOnly={readOnly} setFolders={(folders) => set({ folders })} />
          <Checkbox checked={form.attachments} disabled={readOnly || !working} onChange={(_, d) => set({ attachments: d.checked === true })} label={t("office.mailboxes.attachments")} />
          <Checkbox checked={form.reply} disabled={readOnly || !working || (!saved.canSend && !form.reply)} onChange={(_, d) => set({ reply: d.checked === true })} label={t("office.mailboxes.reply")} />
          <Checkbox checked={form.send} disabled={readOnly || !working || (!saved.canSend && !form.send)} onChange={(_, d) => set({ send: d.checked === true })} label={t("office.mailboxes.send")} />
          {!saved.canSend && (
            <Text size={200} className={o.muted}>
              {t("office.mailboxes.cannotSend")}
            </Text>
          )}
          {writes && (
            <Field
              label={t("office.mailboxes.recipients")}
              hint={t("office.mailboxes.recipientsHint", { count: EMAIL_LIMITS.recipients })}
              validationState={wrong.length > 0 || entries.length > EMAIL_LIMITS.recipients ? "error" : "none"}
              validationMessage={wrong.length > 0 ? t("office.mailboxes.recipientsWrong", { entries: wrong.slice(0, 5).join(", ") }) : entries.length > EMAIL_LIMITS.recipients ? t("office.mailboxes.recipientsTooMany", { count: EMAIL_LIMITS.recipients }) : undefined}
              required
            >
              <Textarea value={form.recipients} resize="vertical" disabled={readOnly || !working} onChange={(_, d) => set({ recipients: d.value })} />
            </Field>
          )}
          <Field label={t("office.mailboxes.expiry")} validationState={expiry === "" ? "warning" : "none"} validationMessage={expiry === "" ? t("office.mailboxes.expiryNoEnd") : undefined}>
            <Select value={expiry} disabled={readOnly || !working} onChange={(_, d) => set({ expiry: d.value })}>
              {expiry === "" && (
                <option value="" disabled>
                  {t("office.mailboxes.expiryChoose")}
                </option>
              )}
              {keepable && <option value="keep">{t("office.mailboxes.expiryKeep", { when: day(saved.expiresAt as string) })}</option>}
              {EXPIRY_CHOICES.map((c) => (
                <option key={c} value={c}>
                  {c === "never" ? t("office.mailboxes.expiryNever") : t("office.mailboxes.expiryDays", { days: c })}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      <div className={o.row}>
        {!readOnly && (
          <Button appearance="primary" size="small" disabled={busy || unchanged || incomplete} onClick={() => void save()}>
            {t("office.mailboxes.save")}
          </Button>
        )}
        {said && unchanged && (
          <Text size={200} className={s.saved}>
            <CheckmarkCircle16Regular aria-hidden />
            {t("office.mailboxes.saved")}
          </Text>
        )}
      </div>
      {error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
    </section>
  );
}

// `readOnly`: shown, never changed -- a holder the API refuses every grant to (an archived department).
export function MailboxGrants({ holder, start, readOnly = false }: { holder: MailboxHolder; start: MailboxGrantView[]; readOnly?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  return (
    <section className={s.root} aria-label={t("office.mailboxes.title")}>
      <div className={s.grow}>
        <Text weight="semibold" size={400}>
          {t("office.mailboxes.title")}
        </Text>
        <Text size={200} className={o.muted}>
          {t(holder.kind === "employee" ? "office.mailboxes.about" : "office.mailboxes.aboutDepartment", { name: holder.name })}
        </Text>
      </div>
      {start.length === 0 ? (
        <Text size={200} className={o.muted}>
          {t("office.mailboxes.noneBefore")}
          <Link href={settingsHref("connectors")}>{t("office.mailboxes.settingsConnectors")}</Link>
          {t("office.mailboxes.noneAfter")}
        </Text>
      ) : (
        start.map((g) => <MailboxCard key={g.connectionId} holder={holder} start={g} readOnly={readOnly} />)
      )}
    </section>
  );
}

export function EmployeeMailboxes({ employee, start }: { employee: EmployeeDetail; start: MailboxGrantView[] }) {
  return <MailboxGrants holder={{ kind: "employee", id: employee.id, name: employee.name }} start={start} />;
}
