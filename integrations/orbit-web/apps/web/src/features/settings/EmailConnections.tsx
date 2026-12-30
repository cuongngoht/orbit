// SETTINGS › CONNECTORS › MAILBOXES (0.8.2): the account's mailboxes, each connected by a person's own sign-in at
// Microsoft or Google -- started here, and finished here once the provider sends the person back through Orbit Web's own
// page (the answer waits for this tab under EMAIL_SIGN_IN_ANSWER_KEY, and is taken, and finished, once). An Outlook mailbox
// goes through the installation's Microsoft app (0.9.0), set up in Settings › Connections. Connecting a
// mailbox lets no employee read it: a person lets each employee read chosen folders, on the employee's Access page. Each
// connection says what its sign-in may do (read; send too), whether it works, and offers a check, a sign-in again and a
// disconnect (against the version read). Below, the mail employees proposed: a person cancels what was not handed over,
// and says, of a mail whose sending is not known, whether it was sent -- Orbit Web never sends one again by itself, and
// never says one was delivered: a provider that took a mail only accepted it. Each of those words settles the mail for
// good (and sending it again may put a second copy in front of its recipients), so each is asked once more first.
import { Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Link, MessageBar, MessageBarBody, Radio, RadioGroup, Select, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { Mail20Regular } from "@fluentui/react-icons";
import {
  EMAIL_OUTBOUND_CANCELLABLE,
  EMAIL_OUTBOUND_RECONCILABLE,
  EMAIL_OUTBOUND_STATES,
  EMAIL_SIGN_IN_ANSWER_KEY,
  type EmailConnectionView,
  type EmailOutboundPage,
  type EmailOutboundState,
  type EmailOutboundView,
  type EmailProviderKind,
  type EmailReconcileOutcome,
  type EmailSetupView,
} from "@orbit-web/contracts";
import { useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { hrefOf, officeHref, settingsHref } from "../../hooks/useHashRoute";
import { useKeptSignIn, type KeptSignIn } from "../../hooks/useKeptSignIn";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { errorText, isStale } from "../../services/api";
import { useOfficeRead } from "../office/api";
import { usePagedList } from "../office/pagedList";
import { email } from "./emailApi";
import { CONNECTION_STATE, OUTBOUND_STATE, PROVIDER_NAME } from "./emailWords";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  card: { display: "flex", flexDirection: "column", gap: "10px", paddingTop: "12px", paddingRight: "14px", paddingBottom: "12px", paddingLeft: "14px", borderRadius: "12px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  buttons: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "8px" },
  filters: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "flex-end" },
  body: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: tokens.fontFamilyBase, marginTop: 0, marginBottom: 0, maxHeight: "240px", overflowY: "auto", paddingTop: "8px", paddingRight: "10px", paddingBottom: "8px", paddingLeft: "10px", borderRadius: "8px", backgroundColor: tokens.colorNeutralBackground2 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

const RECONCILE: ReadonlyArray<{ outcome: EmailReconcileOutcome; key: MessageKey }> = [
  { outcome: "sent", key: "settings.email.outbound.reconcile.sent" },
  { outcome: "not_sent", key: "settings.email.outbound.reconcile.notSent" },
  { outcome: "resend", key: "settings.email.outbound.reconcile.resend" },
];

// A person's word on a mail, and what asking it once more says it does.
type OutboundWord = "cancel" | EmailReconcileOutcome;
const CONFIRM: Readonly<Record<OutboundWord, { title: MessageKey; what: MessageKey; go: MessageKey }>> = {
  cancel: { title: "settings.email.outbound.confirm.cancelTitle", what: "settings.email.outbound.confirm.cancelWhat", go: "settings.email.outbound.cancel" },
  sent: { title: "settings.email.outbound.confirm.sentTitle", what: "settings.email.outbound.confirm.sentWhat", go: "settings.email.outbound.reconcile.sent" },
  not_sent: { title: "settings.email.outbound.confirm.notSentTitle", what: "settings.email.outbound.confirm.notSentWhat", go: "settings.email.outbound.reconcile.notSent" },
  resend: { title: "settings.email.outbound.confirm.resendTitle", what: "settings.email.outbound.confirm.resendWhat", go: "settings.email.outbound.confirm.resendGo" },
};

const moment = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const goTo = (url: string): void => window.location.assign(url);

// Runs one change, with its buttons busy while it runs and its refusal said beside it.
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

// ---- finishing a sign-in the provider sent back --------------------------------------------------------------------------

function FinishSaid({ finish }: { finish: KeptSignIn<EmailConnectionView> | null }) {
  const { t } = useI18n();
  if (finish === null) return null;
  if (finish.kind === "finishing") return <Spinner size="tiny" label={t("settings.email.finishing")} />;
  if (finish.kind === "unusable")
    return (
      <MessageBar intent="warning">
        <MessageBarBody>{t("settings.email.finishUnusable")}</MessageBarBody>
      </MessageBar>
    );
  if (finish.kind === "failed")
    return (
      <MessageBar intent="error">
        <MessageBarBody>{finish.text}</MessageBarBody>
      </MessageBar>
    );
  return (
    <MessageBar intent="success">
      <MessageBarBody>{t(finish.value.canSend ? "settings.email.finishedSends" : "settings.email.finishedReads", { mailbox: finish.value.mailbox })}</MessageBarBody>
    </MessageBar>
  );
}

// ---- connecting a mailbox --------------------------------------------------------------------------------------------------

// What a provider whose mailboxes cannot be connected here waits for.
function Missing({ setup }: { setup: EmailSetupView }) {
  const { t } = useI18n();
  const missing = (p: EmailProviderKind): boolean => setup.providers.some((x) => x.provider === p && !x.available);
  if (setup.redirectUri === null) return t("settings.email.noAddress");
  return (
    <>
      {missing("microsoft") && (
        <>
          {t("settings.email.needsApp")} <Link href={settingsHref("connections")}>{t("settings.email.openApp")}</Link>{" "}
        </>
      )}
      {missing("google") && t("settings.email.needsGoogle", { uri: setup.redirectUri })}
    </>
  );
}

function ConnectMailbox({ setup, go }: { setup: EmailSetupView; go: (url: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const available = setup.providers.filter((p) => p.available).map((p) => p.provider);
  const [provider, setProvider] = useState<EmailProviderKind | null>(available[0] ?? null);
  const [alsoSend, setAlsoSend] = useState(false);
  const { busy, error, act } = useAct();
  if (available.length === 0)
    return (
      <MessageBar intent="info" layout="multiline">
        <MessageBarBody>
          {t("settings.email.unavailable")} <Missing setup={setup} />
        </MessageBarBody>
      </MessageBar>
    );
  const chosen = provider !== null && available.includes(provider) ? provider : available[0];
  const approval = setup.providers.find((p) => p.provider === chosen)?.approval ?? null;
  const start = () => void act(() => email.startSignIn(chosen, alsoSend, null), (started) => go(started.authorizationUrl));
  return (
    <section className={s.card} aria-label={t("settings.email.connectTitle")}>
      <Text weight="semibold">{t("settings.email.connectTitle")}</Text>
      {available.length > 1 && (
        <RadioGroup value={chosen} onChange={(_, d) => setProvider(d.value as EmailProviderKind)} aria-label={t("settings.email.providerAria")}>
          {available.map((p) => (
            <Radio key={p} value={p} label={t(PROVIDER_NAME[p])} />
          ))}
        </RadioGroup>
      )}
      <Checkbox checked={alsoSend} onChange={(_, d) => setAlsoSend(d.checked === true)} label={t("settings.email.alsoSend")} />
      <div className={s.buttons}>
        <Button appearance="primary" className={s.touch} disabled={busy} onClick={start}>
          {t("settings.email.signInAt", { provider: t(PROVIDER_NAME[chosen]) })}
        </Button>
      </div>
      <Text size={200} className={s.muted}>
        {t("settings.email.signInNote")}
      </Text>
      {approval !== null && (
        <div className={s.buttons}>
          <Text size={200} className={s.muted}>
            {t("settings.email.approval")}
          </Text>
          <CopyButton text={alsoSend ? approval.send : approval.read} say={t("settings.email.approvalCopy")} className={s.touch} />
        </div>
      )}
      {setup.providers.some((p) => p.provider === "microsoft" && !p.available) && (
        <Text size={200} className={s.muted}>
          {t("settings.email.needsApp")} <Link href={settingsHref("connections")}>{t("settings.email.openApp")}</Link>
        </Text>
      )}
      <ErrorText text={error} />
    </section>
  );
}

// ---- one connection -----------------------------------------------------------------------------------------------------

function DisconnectDialog({ c, onDone, onStale, onCancel }: { c: EmailConnectionView; onDone: (c: EmailConnectionView) => void; onStale: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const { busy, error, setError, act } = useAct();
  const disconnect = () =>
    void act(
      () => email.disconnect(c),
      onDone,
      (err) => {
        if (!isStale(err)) return false;
        setError(t("settings.email.stale"));
        onStale();
        return true;
      },
    );
  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => !d.open && onCancel()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("settings.email.disconnectTitle", { mailbox: c.mailbox })}</DialogTitle>
          <DialogContent>
            <Text>{t("settings.email.disconnectWhat")}</Text>
            <ErrorText text={error} />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy} onClick={disconnect}>
              {t("settings.email.disconnect")}
            </Button>
            <Button disabled={busy} onClick={onCancel}>
              {t("settings.email.keep")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function ConnectionCard({ c, setup, go, onChanged, onStale }: { c: EmailConnectionView; setup: EmailSetupView | null; go: (url: string) => void; onChanged: (c: EmailConnectionView) => void; onStale: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const { busy, error, act } = useAct();
  const [disconnecting, setDisconnecting] = useState(false);
  const state = CONNECTION_STATE[c.state];
  // A sign-in again is to the same provider, so it is offered only while this installation can still reach it.
  const canSignIn = c.state !== "disconnected" && (setup?.providers.some((p) => p.provider === c.provider && p.available) ?? false);
  const signIn = (alsoSend: boolean) => void act(() => email.startSignIn(c.provider, alsoSend, c.id), (started) => go(started.authorizationUrl));
  return (
    <section className={s.card} aria-label={c.mailbox}>
      <div className={s.head}>
        <Mail20Regular aria-hidden />
        <div className={s.grow}>
          <Text weight="semibold">{c.mailbox}</Text>
          <Text size={200} className={s.muted}>
            {[t(PROVIDER_NAME[c.provider]), c.displayName, t(c.canSend ? "settings.email.readsAndSends" : "settings.email.readsOnly")].filter((x) => x !== null && x !== "").join(" · ")}
          </Text>
        </div>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
      </div>
      <Text size={200} className={s.muted}>
        {c.state === "disconnected" && c.disconnectedAt !== null
          ? t("settings.email.disconnectedAt", { when: moment(c.disconnectedAt) })
          : c.checkedAt !== null
            ? t("settings.email.checkedAt", { when: moment(c.checkedAt) })
            : t("settings.email.connectedAt", { when: moment(c.connectedAt) })}
      </Text>
      {c.state === "reauth_required" && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("settings.email.reauthWhat")}</MessageBarBody>
        </MessageBar>
      )}
      {c.lastError !== null && c.state !== "disconnected" && (
        <Text size={200} className={s.muted}>
          {t("settings.email.lastError", { error: c.lastError })}
        </Text>
      )}
      {c.state !== "disconnected" && (
        <div className={s.buttons}>
          {c.state === "connected" && (
            <Button size="small" className={s.touch} disabled={busy} onClick={() => void act(() => email.check(c), onChanged)}>
              {t("settings.email.check")}
            </Button>
          )}
          {canSignIn && (
            <Button size="small" className={s.touch} disabled={busy} onClick={() => signIn(c.canSend)}>
              {t("settings.email.signInAgain")}
            </Button>
          )}
          {canSignIn && !c.canSend && (
            <Button size="small" className={s.touch} disabled={busy} onClick={() => signIn(true)}>
              {t("settings.email.letSend")}
            </Button>
          )}
          <Button size="small" className={s.touch} disabled={busy} onClick={() => setDisconnecting(true)}>
            {t("settings.email.disconnect")}
          </Button>
        </div>
      )}
      <ErrorText text={error} />
      {disconnecting && (
        <DisconnectDialog
          c={c}
          onDone={(next) => {
            setDisconnecting(false);
            onChanged(next);
          }}
          onStale={onStale}
          onCancel={() => setDisconnecting(false)}
        />
      )}
    </section>
  );
}

// ---- the mail employees proposed ----------------------------------------------------------------------------------------

function OutboundConfirm({ word, mailbox, busy, error, onConfirm, onCancel }: { word: OutboundWord; mailbox: string; busy: boolean; error: string | null; onConfirm: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const said = CONFIRM[word];
  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => !d.open && onCancel()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t(said.title)}</DialogTitle>
          <DialogContent>
            <Text>{t(said.what, { mailbox })}</Text>
            <ErrorText text={error} />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy} onClick={onConfirm}>
              {t(said.go)}
            </Button>
            <Button disabled={busy} onClick={onCancel}>
              {t("settings.email.outbound.confirm.notNow")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function OutboundRow({ o, onChanged, onStale }: { o: EmailOutboundView; onChanged: (o: EmailOutboundView) => void; onStale: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const { busy, error, setError, act } = useAct();
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<OutboundWord | null>(null);
  const state = OUTBOUND_STATE[o.state];
  // A mail that changed since it was read is shown as it is now: what was asked of it is asked again, if it still can be.
  const stale = (err: unknown): boolean => {
    if (!isStale(err)) return false;
    setAsked(null);
    setError(t("settings.email.outbound.stale"));
    onStale();
    return true;
  };
  const settle = (word: OutboundWord) =>
    void act(
      () => (word === "cancel" ? email.cancel(o) : email.reconcile(o, word)),
      (next) => {
        setAsked(null);
        onChanged(next);
      },
      stale,
    );
  const ask = (word: OutboundWord) => {
    setError(null);
    setAsked(word);
  };
  return (
    <li className={s.card}>
      <div className={s.head}>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
        <div className={s.grow}>
          <Text weight="semibold">{o.subject === "" ? t("settings.email.outbound.noSubject") : o.subject}</Text>
          <Text size={200} className={s.muted}>
            {t(o.operation === "reply" ? "settings.email.outbound.metaReply" : "settings.email.outbound.metaSend", { employee: o.employeeName, mailbox: o.mailbox, when: moment(o.createdAt) })}
          </Text>
          <Text size={200}>{t("settings.email.outbound.to", { to: [...o.to, ...o.cc].join(", ") })}</Text>
          {o.reason !== null && (
            <Text size={200} className={s.muted}>
              {o.reason}
            </Text>
          )}
          {o.state === "accepted_by_provider" && o.acceptedAt !== null && (
            <Text size={200} className={s.muted}>
              {t("settings.email.outbound.acceptedAt", { when: moment(o.acceptedAt) })}
            </Text>
          )}
        </div>
      </div>
      <div className={s.buttons}>
        {o.body !== null && (
          <Button size="small" appearance="subtle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {t(open ? "settings.email.outbound.hideText" : "settings.email.outbound.showText")}
          </Button>
        )}
        {o.missionId !== null && <Link href={officeHref("mission", o.missionId)}>{t("settings.email.outbound.mission")}</Link>}
        {o.state === "awaiting_approval" && o.approvalId !== null && (
          <Link href={hrefOf({ view: { view: "governance", page: "approvals", item: o.approvalId }, settings: null })}>{t("settings.email.outbound.approval")}</Link>
        )}
        {EMAIL_OUTBOUND_CANCELLABLE.includes(o.state) && (
          <Button size="small" className={s.touch} disabled={busy} onClick={() => ask("cancel")}>
            {t("settings.email.outbound.cancel")}
          </Button>
        )}
      </div>
      {open && o.body !== null && <pre className={s.body}>{o.body}</pre>}
      {EMAIL_OUTBOUND_RECONCILABLE.includes(o.state) && (
        <div className={s.root}>
          <Text size={200}>{t("settings.email.outbound.unknownWhat", { messageId: o.messageId })}</Text>
          <div className={s.buttons}>
            {RECONCILE.map((r) => (
              <Button key={r.outcome} size="small" className={s.touch} disabled={busy} onClick={() => ask(r.outcome)}>
                {t(r.key)}
              </Button>
            ))}
          </div>
        </div>
      )}
      {asked === null ? (
        <ErrorText text={error} />
      ) : (
        <OutboundConfirm
          word={asked}
          mailbox={o.mailbox}
          busy={busy}
          error={error}
          onConfirm={() => settle(asked)}
          onCancel={() => {
            setAsked(null);
            setError(null);
          }}
        />
      )}
    </li>
  );
}

function OutboundPages({ first, query, onChanged }: { first: EmailOutboundPage; query: { state: EmailOutboundState | null; connectionId: string | null }; onChanged: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [changed, setChanged] = useState<ReadonlyMap<string, EmailOutboundView>>(new Map());
  const paged = usePagedList(first, {
    itemsOf: (p: EmailOutboundPage) => p.items,
    cursorOf: (p: EmailOutboundPage) => p.nextCursor,
    fetchPage: (cursor, signal) => email.outbound({ ...query, cursor }, signal),
    idOf: (o: EmailOutboundView) => o.id,
  });
  if (paged.items.length === 0)
    return (
      <Text size={200} className={s.muted}>
        {t("settings.email.outbound.empty")}
      </Text>
    );
  // A row a person just changed shows its answer until the list is read again with it.
  const shown = paged.items.map((o) => {
    const mine = changed.get(o.id);
    return mine !== undefined && mine.version > o.version ? mine : o;
  });
  return (
    <>
      <ul className={s.list} aria-label={t("settings.email.outbound.aria")}>
        {shown.map((o) => (
          <OutboundRow
            key={o.id}
            o={o}
            onChanged={(next) => {
              setChanged((m) => new Map(m).set(next.id, next));
              onChanged();
            }}
            onStale={onChanged}
          />
        ))}
      </ul>
      <ErrorText text={paged.error} />
      {paged.hasMore && (
        <div>
          <Button size="small" disabled={paged.loadingMore} onClick={paged.loadMore}>
            {paged.loadingMore ? t("settings.email.outbound.loading") : t("settings.email.outbound.loadMore")}
          </Button>
        </div>
      )}
    </>
  );
}

function OutboundMail({ connections }: { connections: readonly EmailConnectionView[] }) {
  const { t } = useI18n();
  const s = useStyles();
  const [state, setState] = useState<EmailOutboundState | "">("");
  const [connectionId, setConnectionId] = useState("");
  const query = { state: state === "" ? null : state, connectionId: connectionId === "" ? null : connectionId };
  const first = useOfficeRead<EmailOutboundPage>((signal) => email.outbound(query, signal), [state, connectionId], ["email"]);
  return (
    <section className={s.card} aria-label={t("settings.email.outbound.title")}>
      <div className={s.grow}>
        <Text weight="semibold">{t("settings.email.outbound.title")}</Text>
        <Text size={200} className={s.muted}>
          {t("settings.email.outbound.about")}
        </Text>
      </div>
      <div className={s.filters}>
        <Field label={t("settings.email.outbound.filterState")}>
          <Select value={state} onChange={(_, d) => setState(d.value as EmailOutboundState | "")}>
            <option value="">{t("settings.email.outbound.allStates")}</option>
            {EMAIL_OUTBOUND_STATES.map((st) => (
              <option key={st} value={st}>
                {t(OUTBOUND_STATE[st].key)}
              </option>
            ))}
          </Select>
        </Field>
        {connections.length > 1 && (
          <Field label={t("settings.email.outbound.filterMailbox")}>
            <Select value={connectionId} onChange={(_, d) => setConnectionId(d.value)}>
              <option value="">{t("settings.email.outbound.allMailboxes")}</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.mailbox}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      {first.data === null ? (
        first.error !== null ? (
          <ErrorText text={first.error} />
        ) : (
          <Spinner size="tiny" label={t("settings.email.outbound.loading")} />
        )
      ) : (
        // Another filter is another list: nothing loaded for one is shown under another.
        <OutboundPages key={`${state}:${connectionId}`} first={first.data} query={query} onChanged={() => void first.reload()} />
      )}
    </section>
  );
}

// ---- the section ----------------------------------------------------------------------------------------------------------

export function EmailConnections({ go = goTo }: { go?: (url: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const setup = useResource<EmailSetupView>((signal) => email.setup(signal), []);
  const list = useOfficeRead<EmailConnectionView[]>((signal) => email.connections(signal), [], ["email"]);
  const finish = useKeptSignIn(EMAIL_SIGN_IN_ANSWER_KEY, email.finishSignIn, () => void list.reload());
  const connections = list.data ?? [];
  const replace = (c: EmailConnectionView) => list.set(connections.some((x) => x.id === c.id) ? connections.map((x) => (x.id === c.id ? c : x)) : [...connections, c]);
  return (
    <section className={s.root} aria-label={t("settings.email.title")}>
      <div className={s.grow}>
        <Text weight="semibold" size={400}>
          {t("settings.email.title")}
        </Text>
        <Text size={200}>{t("settings.email.intro")}</Text>
      </div>
      <FinishSaid finish={finish} />
      {setup.data === null ? setup.error !== null ? <ErrorText text={setup.error} /> : <Spinner size="tiny" label={t("settings.email.loading")} /> : <ConnectMailbox setup={setup.data} go={go} />}
      <ErrorText text={list.error} />
      {list.data === null ? (
        list.error === null && <Spinner size="tiny" label={t("settings.email.loading")} />
      ) : connections.length === 0 ? (
        <Text size={200} className={s.muted}>
          {t("settings.email.empty")}
        </Text>
      ) : (
        <div className={s.root} role="list" aria-label={t("settings.email.listAria")}>
          {connections.map((c) => (
            <div key={c.id} role="listitem">
              <ConnectionCard c={c} setup={setup.data} go={go} onChanged={replace} onStale={() => void list.reload()} />
            </div>
          ))}
        </div>
      )}
      {connections.length > 0 && <OutboundMail connections={connections} />}
    </section>
  );
}
