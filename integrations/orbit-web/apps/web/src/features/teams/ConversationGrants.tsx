// WHAT AN EMPLOYEE -- OR THE MEMBERS OF A DEPARTMENT -- MAY READ OF A PERSON'S TEAMS (0.9.0, ADR 0067 F9): the accounts they
// connected (Settings › Connections), each off until they let the holder read it, and then only the conversations they
// choose, for a while or until they turn it off. Where the account may send messages employees propose, the holder may be let
// propose them to the chats among those: each still waits for a person, as the account's policy ships.
//
// As a mailbox's grant (features/office/EmployeeMailboxes.tsx): while the account's sign-in does not work, what a grant lets
// read is shown as it is and can only be turned off; and a page left open past a grant's end stops offering to keep that end
// and asks how long instead.
import { Badge, Button, Checkbox, Field, Link, Select, Switch, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { CheckmarkCircle16Regular, Dismiss16Regular } from "@fluentui/react-icons";
import { TEAMS_LIMITS, teamsConversationKind, type ConversationGrantView, type TeamsConversation, type UpdateConversationAccess } from "@orbit-web/contracts";
import { useId, useState } from "react";
import { SourceMark } from "../../components/SourceMark";
import { settingsHref } from "../../hooks/useHashRoute";
import { useStillAhead } from "../../hooks/useStillAhead";
import { useI18n } from "../../i18n";
import { errorCode, send } from "../../services/api";
import type { MailboxHolder } from "../office/EmployeeMailboxes";
import { ProblemBar, problemOf, useOfficeStyles, type Problem } from "../office/parts";
import { useGoesOn } from "../today/keyboard";
import { CONNECTION_STATE } from "../today/words";
import { ConversationChecklist } from "./Choices";
import { typeText } from "./words";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  box: { display: "flex", flexDirection: "column", gap: "12px", paddingTop: "12px", paddingRight: "14px", paddingBottom: "14px", paddingLeft: "14px", borderRadius: "12px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), backgroundColor: tokens.colorNeutralBackground2, minWidth: 0 },
  group: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "4px" },
  item: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 },
  // Its box says what is let; a line under it says when that comes to something.
  under: { paddingLeft: "32px" },
  expiry: { maxWidth: "320px" },
  saved: { display: "inline-flex", alignItems: "center", gap: "4px", color: tokens.colorPaletteGreenForeground1 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

const EXPIRY_CHOICES = ["7", "30", "90", "365", "never"] as const;
// What is let for the first time is let for a while.
const FIRST_EXPIRY = "90";
const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

interface Form {
  enabled: boolean;
  conversations: readonly TeamsConversation[];
  propose: boolean;
  expiry: string;
}

// `keepable`: the grant in force has an end that has not come, which a change may keep to the second. One whose end came while
// the page was open is given no end for the person (""): they choose one.
const formOf = (g: ConversationGrantView, keepable: boolean): Form => ({
  enabled: g.enabled,
  conversations: g.conversations,
  propose: g.propose,
  expiry: keepable ? "keep" : !g.enabled ? FIRST_EXPIRY : g.expiresAt === null ? "never" : "",
});

const isChat = (c: TeamsConversation): boolean => teamsConversationKind(c.key) === "chat";

function changeOf(g: ConversationGrantView, f: Form): UpdateConversationAccess {
  const { connectionId } = g;
  if (!f.enabled) return { connectionId, enabled: false, conversations: [], propose: false, expiresInDays: null };
  const expiresInDays = f.expiry === "keep" ? "keep" : f.expiry === "never" ? null : Number(f.expiry);
  return { connectionId, enabled: true, conversations: f.conversations.map((c) => c.key), propose: f.propose, expiresInDays };
}

function unchangedFrom(g: ConversationGrantView, f: Form): boolean {
  if (f.enabled !== g.enabled) return false;
  if (!f.enabled) return true;
  const now = new Set(g.conversations.map((c) => c.key));
  const same = f.conversations.length === now.size && f.conversations.every((c) => now.has(c.key));
  return same && f.propose === g.propose && (f.expiry === "keep" || (f.expiry === "never" && g.expiresAt === null));
}

const accessPathOf = (h: MailboxHolder): string => `/api/${h.kind === "employee" ? "employees" : "departments"}/${encodeURIComponent(h.id)}/access`;

function ToConnections({ say }: { say: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <Text size={200} className={o.muted}>
      {say}
      <Link href={settingsHref("connections")}>{t("teams.connections")}</Link>.
    </Text>
  );
}

// ---- what is chosen ---------------------------------------------------------------------------------------------------------

function Chosen({ g, list, still, onChange }: { g: ConversationGrantView; list: readonly TeamsConversation[]; still: boolean; onChange: (next: TeamsConversation[]) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [choosing, setChoosing] = useState(false);
  const id = useId();
  const choose = useId();
  // The one taken off is gone with its button: the keyboard goes on from what opens the list.
  const goesOn = useGoesOn(() => document.getElementById(choose));
  const label = t("teams.grants.chosen", { count: list.length });
  const full = list.length >= TEAMS_LIMITS.grantConversations;
  return (
    // A group of its own, not a Field: a Field names ONE control.
    <div role="group" aria-label={label} className={s.group}>
      <Text weight="semibold" size={200}>
        {label}
      </Text>
      {list.length === 0 ? (
        <Text size={200} className={o.muted}>
          {t("teams.grants.nothingChosen")}
        </Text>
      ) : (
        <ul className={s.list}>
          {list.map((c) => (
            <li key={c.key} className={s.item}>
              <div className={s.grow}>
                <Text>{c.name}</Text>
                <Text size={200} className={o.muted}>
                  {typeText(c, t)}
                </Text>
              </div>
              {!still && (
                <Button
                  size="small"
                  appearance="subtle"
                  className={s.touch}
                  icon={<Dismiss16Regular />}
                  aria-label={t("teams.grants.takeOffAria", { name: c.name })}
                  onClick={() => {
                    onChange(list.filter((x) => x.key !== c.key));
                    goesOn();
                  }}
                >
                  {t("teams.grants.takeOff")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!still && (
        <div>
          <Button id={choose} size="small" className={s.touch} aria-expanded={choosing} {...(choosing ? { "aria-controls": id } : {})} onClick={() => setChoosing((v) => !v)}>
            {t(choosing ? "teams.grants.chooseClose" : "teams.grants.choose")}
          </Button>
        </div>
      )}
      {choosing && !still && (
        <div id={id}>
          <ConversationChecklist connectionId={g.connectionId} account={g.account} chosen={new Set(list.map((c) => c.key))} full={full} onToggle={(c, on) => onChange(on ? [...list, c] : list.filter((x) => x.key !== c.key))} />
        </div>
      )}
      {full && (
        <Text size={200} className={o.muted}>
          {t("teams.grants.most", { count: TEAMS_LIMITS.grantConversations })}
        </Text>
      )}
    </div>
  );
}

// ---- one account --------------------------------------------------------------------------------------------------------------

function GrantCard({ holder, start, readOnly }: { holder: MailboxHolder; start: ConversationGrantView; readOnly: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [saved, setSaved] = useState(start);
  // The grant's end as a page left open sees it. One Orbit Web said there is none of to keep (its clock is the one that counts)
  // is not offered again.
  const ahead = useStillAhead(saved.expiresAt);
  const [noKeep, setNoKeep] = useState<string | null>(null);
  const live = saved.enabled && (saved.expiresAt === null || ahead);
  const keepable = live && saved.expiresAt !== null && noKeep !== saved.expiresAt;
  const [form, setForm] = useState<Form>(() => formOf(start, start.enabled && start.expiresAt !== null && Date.parse(start.expiresAt) > Date.now()));
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const working = saved.connectionState === "connected";
  const still = readOnly || !working;
  // "Keep" chosen when there is no end to keep any more: nothing is chosen -- never a default that would widen the grant.
  const expiry = form.expiry === "keep" && !keepable ? "" : form.expiry;
  const choice: Form = { ...form, expiry };
  const unchanged = unchangedFrom(saved, choice);
  const chats = form.conversations.some(isChat);
  const incomplete = form.enabled && (form.conversations.length === 0 || form.conversations.length > TEAMS_LIMITS.grantConversations || expiry === "" || (form.propose && !chats));
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(false);
    try {
      const next = await send<{ conversations: ConversationGrantView[] }>("PUT", accessPathOf(holder), { conversations: [changeOf(saved, choice)] });
      const mine = next.conversations.find((x) => x.connectionId === saved.connectionId);
      if (mine !== undefined) {
        setSaved(mine);
        setForm(formOf(mine, mine.enabled && mine.expiresAt !== null));
      }
      setSaid(true);
    } catch (err) {
      if (errorCode(err) === "nothing_to_keep") setNoKeep(saved.expiresAt);
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  const state = CONNECTION_STATE[saved.connectionState];
  const facts = [
    live && saved.grantedAt !== null ? t("office.mailboxes.grantedAt", { when: day(saved.grantedAt) }) : null,
    live && saved.expiresAt !== null ? t("office.mailboxes.until", { when: day(saved.expiresAt) }) : null,
    !live && saved.expiresAt !== null ? t("office.mailboxes.expired", { when: day(saved.expiresAt) }) : null,
  ].filter((x) => x !== null);
  return (
    <section className={o.card} aria-label={saved.account}>
      <div className={o.between}>
        <div className={s.head}>
          <SourceMark source="teams" size={20} />
          <div className={s.grow}>
            <Text weight="semibold" size={400}>
              {saved.account}
            </Text>
            {facts.length > 0 && (
              <Text size={200} className={o.muted}>
                {facts.join(" · ")}
              </Text>
            )}
          </div>
        </div>
        <Badge appearance="tint" color={state.color} style={{ borderRadius: "9999px" }}>
          {t(state.key)}
        </Badge>
      </div>
      {!working && <ToConnections say={t("teams.grants.notWorking")} />}
      <Switch checked={form.enabled} disabled={readOnly || (!working && !form.enabled)} label={t(holder.kind === "employee" ? "teams.grants.letRead" : "teams.grants.letDepartmentRead", { name: holder.name, account: saved.account })} onChange={(_, d) => set({ enabled: d.checked })} />
      {form.enabled && (
        <div className={s.box}>
          {!working && !readOnly && (
            <Text size={200} className={o.muted}>
              {t("teams.grants.keptAsIs")}
            </Text>
          )}
          <Chosen g={saved} list={form.conversations} still={still} onChange={(conversations) => set({ conversations })} />
          <div className={s.group} style={{ gap: 0 }}>
            <Checkbox checked={form.propose} disabled={still || (!saved.canSend && !form.propose)} onChange={(_, d) => set({ propose: d.checked === true })} label={t("teams.grants.propose")} />
            <div className={s.under}>
              {!saved.canSend ? (
                <ToConnections say={t("teams.grants.cannotSend")} />
              ) : (
                <Text size={200} className={form.propose && !chats ? o.warn : o.muted}>
                  {t(form.propose && !chats ? "teams.grants.proposeNeedsChat" : "teams.grants.proposeHint")}
                </Text>
              )}
            </div>
          </div>
          <Field className={s.expiry} label={t("office.mailboxes.expiry")} validationState={expiry === "" ? "warning" : "none"} validationMessage={expiry === "" ? t("office.mailboxes.expiryNoEnd") : undefined}>
            <Select value={expiry} disabled={still} onChange={(_, d) => set({ expiry: d.value })}>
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
          <Button appearance="primary" size="small" className={s.touch} disabledFocusable={busy || unchanged || incomplete} onClick={() => void save()}>
            {t("office.mailboxes.save")}
          </Button>
        )}
        {said && unchanged && (
          <Text size={200} role="status" className={s.saved}>
            <CheckmarkCircle16Regular aria-hidden />
            {t("office.mailboxes.saved")}
          </Text>
        )}
      </div>
      <ProblemBar problem={problem} />
    </section>
  );
}

// `readOnly`: shown, never changed -- a holder the API refuses every grant to (an archived department).
export function ConversationGrants({ holder, start, readOnly = false }: { holder: MailboxHolder; start: readonly ConversationGrantView[]; readOnly?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  return (
    <section className={s.root} aria-label={t("teams.grants.title")}>
      <div className={s.grow}>
        <Text weight="semibold" size={400}>
          {t("teams.grants.title")}
        </Text>
        <Text size={200} className={o.muted}>
          {t(holder.kind === "employee" ? "teams.grants.about" : "teams.grants.aboutDepartment", { name: holder.name })}
        </Text>
      </div>
      {start.length === 0 ? <ToConnections say={t("teams.grants.none")} /> : start.map((g) => <GrantCard key={g.connectionId} holder={holder} start={g} readOnly={readOnly} />)}
    </section>
  );
}
