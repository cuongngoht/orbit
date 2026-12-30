// THE MESSAGES EMPLOYEES PROPOSED FROM A PERSON'S TEAMS ACCOUNTS (0.9.0, ADR 0067 F9; Settings › Connections › Microsoft
// Teams): what each says and where it stands. One that waits is approved where every approval is, in Governance, and may be
// called off here. Of one that nobody knows the fate of, the person says what they see in the chat: Orbit Web looked, and
// never sends one again by itself.
//
// Nothing of it is shown while no account may send and none ever did.
import { Badge, Button, Field, Link, MessageBar, MessageBarBody, Select, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { TEAMS_OUTBOUND_CANCELLABLE, TEAMS_OUTBOUND_STATES, type TeamsOutboundPage, type TeamsOutboundState, type TeamsOutboundView, type TeamsReconcileOutcome } from "@orbit-web/contracts";
import { useState } from "react";
import { hrefOf, officeHref } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { isStale } from "../../services/api";
import { useOfficeRead } from "../office/api";
import { usePagedList } from "../office/pagedList";
import { ProblemBar, problemOf, useOfficeStyles, when, type Problem } from "../office/parts";
import { AskAgain } from "../today/AskAgain";
import { useOpener } from "../today/keyboard";
import { teams, type MessageQuery } from "./teamsApi";
import { MessageText } from "./TeamsSendDetail";
import { MESSAGE_STATE, whereText } from "./words";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  titles: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  title: { marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0 },
  filters: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "8px" },
  item: { display: "flex", flexDirection: "column", gap: "8px", paddingTop: "10px", paddingRight: "12px", paddingBottom: "10px", paddingLeft: "12px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  head: { display: "flex", alignItems: "flex-start", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, flexBasis: "200px", minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  row: { display: "flex", alignItems: "center", gap: "8px 12px", flexWrap: "wrap", minWidth: 0 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

// What a person may do with one, and what doing it says it does.
type Deed = "callOff" | TeamsReconcileOutcome;
const DEED: Readonly<Record<Deed, { go: MessageKey; title: MessageKey; what: MessageKey }>> = {
  callOff: { go: "teams.messages.callOff", title: "teams.messages.ask.callOffTitle", what: "teams.messages.ask.callOff" },
  sent: { go: "teams.messages.is.sent", title: "teams.messages.ask.sentTitle", what: "teams.messages.ask.sent" },
  not_sent: { go: "teams.messages.is.notSent", title: "teams.messages.ask.notSentTitle", what: "teams.messages.ask.notSent" },
  resend: { go: "teams.messages.is.resend", title: "teams.messages.ask.resendTitle", what: "teams.messages.ask.resend" },
};
const deedsFor = (m: TeamsOutboundView): readonly Deed[] => (m.state === "unknown" ? ["sent", "not_sent", "resend"] : TEAMS_OUTBOUND_CANCELLABLE.includes(m.state) ? ["callOff"] : []);

function Row({ m, onChanged, onReload }: { m: TeamsOutboundView; onChanged: (m: TeamsOutboundView) => void; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<Deed | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const text = useOpener(asked !== null);
  const state = MESSAGE_STATE[m.state];
  const go = async (deed: Deed): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await (deed === "callOff" ? teams.callOff(m) : teams.settle(m, deed));
      setAsked(null);
      onChanged(next);
    } catch (err) {
      setProblem(problemOf(err, t("teams.messages.stale")));
      // It is another by now: what was asked of it is asked again, of what it is.
      if (isStale(err)) {
        setAsked(null);
        onReload();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className={s.item} aria-label={whereText(m.conversation, t)}>
      <div className={s.head}>
        <div className={s.grow}>
          <Text weight="semibold">{whereText(m.conversation, t)}</Text>
          <Text size={200} className={o.muted}>
            {t("teams.messages.proposed", { employee: m.employeeName, account: m.account, when: when(m.createdAt) })}
          </Text>
          {m.sentAt !== null && (
            <Text size={200} className={o.muted}>
              {t("teams.messages.sentAt", { when: when(m.sentAt) })}
            </Text>
          )}
          {m.reason !== null && <Text size={200}>{m.reason}</Text>}
        </div>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
      </div>
      <div className={s.row}>
        <Button ref={text} size="small" appearance="subtle" className={s.touch} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t(open ? "teams.messages.hideText" : "teams.messages.showText")}
        </Button>
        {m.mission !== null && <Link href={officeHref("mission", m.mission.id)}>{t("teams.message.mission", { title: m.mission.title })}</Link>}
        {m.state === "awaiting_approval" && m.approvalId !== null && <Link href={hrefOf({ view: { view: "governance", page: "approvals", item: m.approvalId }, settings: null })}>{t("teams.messages.approval")}</Link>}
        {m.url !== null && (
          <Link href={m.url} target="_blank" rel="noopener noreferrer">
            {t("teams.message.open")}
          </Link>
        )}
      </div>
      {open && (
        <>
          <MessageText m={m} />
          {m.edited && (
            <Text size={200} className={o.muted}>
              {t("teams.message.yours", { employee: m.employeeName })}
            </Text>
          )}
        </>
      )}
      {deedsFor(m).length > 0 && (
        <div className={s.row}>
          {deedsFor(m).map((deed) => (
            <Button
              key={deed}
              size="small"
              className={s.touch}
              disabledFocusable={busy}
              onClick={() => {
                setProblem(null);
                setAsked(deed);
              }}
            >
              {t(DEED[deed].go)}
            </Button>
          ))}
        </div>
      )}
      {asked === null ? (
        <ProblemBar problem={problem} />
      ) : (
        <AskAgain
          title={t(DEED[asked].title)}
          what={t(DEED[asked].what, { account: m.account })}
          go={t(DEED[asked].go)}
          keep={t("teams.messages.notNow")}
          busy={busy}
          problem={problem}
          onGo={() => void go(asked)}
          onKeep={() => {
            setProblem(null);
            setAsked(null);
          }}
        />
      )}
    </li>
  );
}

function Pages({ first, query, onReload }: { first: TeamsOutboundPage; query: MessageQuery; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [changed, setChanged] = useState<ReadonlyMap<string, TeamsOutboundView>>(new Map());
  const paged = usePagedList(first, {
    itemsOf: (p: TeamsOutboundPage) => p.items,
    cursorOf: (p: TeamsOutboundPage) => p.nextCursor,
    fetchPage: (cursor, signal) => teams.messages({ ...query, cursor }, signal),
    idOf: (m: TeamsOutboundView) => m.id,
  });
  if (paged.items.length === 0)
    return (
      <Text size={200} className={o.muted}>
        {t("teams.messages.empty")}
      </Text>
    );
  // One a person just changed is shown as it answered until the list is read again with it.
  const newest = (m: TeamsOutboundView): TeamsOutboundView => {
    const mine = changed.get(m.id);
    return mine !== undefined && mine.version > m.version ? mine : m;
  };
  return (
    <>
      <ul className={s.list} aria-label={t("teams.messages.title")}>
        {paged.items.map(newest).map((m) => (
          <Row
            key={m.id}
            m={m}
            onChanged={(next) => {
              setChanged((now) => new Map(now).set(next.id, next));
              onReload();
            }}
            onReload={onReload}
          />
        ))}
      </ul>
      {paged.error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{paged.error}</MessageBarBody>
        </MessageBar>
      )}
      {paged.hasMore && (
        <div>
          <Button size="small" className={s.touch} disabledFocusable={paged.loadingMore} onClick={paged.loadMore}>
            {t(paged.loadingMore ? "teams.messages.reading" : "teams.messages.more")}
          </Button>
        </div>
      )}
    </>
  );
}

// `accounts`: those that are connected now, to choose among. `sends`: one of them may send.
export function ProposedMessages({ accounts, sends }: { accounts: readonly { id: string; login: string }[]; sends: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [state, setState] = useState<TeamsOutboundState | "">("");
  const [connectionId, setConnectionId] = useState("");
  const query: MessageQuery = { state: state === "" ? null : state, connectionId: connectionId === "" ? null : connectionId };
  const first = useOfficeRead<TeamsOutboundPage>((signal) => teams.messages(query, signal), [state, connectionId], ["teams"], null, { keepPrevious: false });
  // Once there was one, there is a list to look through, whatever it is narrowed to.
  const [any, setAny] = useState(false);
  if (!any && (first.data?.items.length ?? 0) > 0) setAny(true);
  if (!sends && !any) return null;
  return (
    <section className={s.root} aria-label={t("teams.messages.title")}>
      <div className={s.titles}>
        <Text as="h4" weight="semibold" className={s.title}>
          {t("teams.messages.title")}
        </Text>
        <Text size={200} className={o.muted}>
          {t("teams.messages.about")}
        </Text>
      </div>
      {any && (
        <div className={s.filters}>
          <Field label={t("teams.messages.state")}>
            <Select size="small" value={state} onChange={(_, d) => setState(d.value as TeamsOutboundState | "")}>
              <option value="">{t("teams.messages.everyState")}</option>
              {TEAMS_OUTBOUND_STATES.map((x) => (
                <option key={x} value={x}>
                  {t(MESSAGE_STATE[x].key)}
                </option>
              ))}
            </Select>
          </Field>
          {accounts.length > 1 && (
            <Field label={t("teams.messages.account")}>
              <Select size="small" value={connectionId} onChange={(_, d) => setConnectionId(d.value)}>
                <option value="">{t("teams.messages.everyAccount")}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.login}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
      )}
      {first.data !== null ? (
        // Narrowed differently it is another list: nothing loaded for one is shown under another.
        <Pages key={`${state}:${connectionId}`} first={first.data} query={query} onReload={() => void first.reload()} />
      ) : first.error !== null ? (
        <MessageBar intent="error">
          <MessageBarBody>{first.error}</MessageBarBody>
        </MessageBar>
      ) : (
        <Spinner size="tiny" label={t("teams.messages.reading")} style={{ justifyContent: "flex-start" }} />
      )}
    </section>
  );
}
