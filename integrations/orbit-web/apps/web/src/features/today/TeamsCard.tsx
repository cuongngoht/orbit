// SETTINGS › CONNECTIONS › MICROSOFT TEAMS (0.9.0, ADR 0067 F9): the installation's app first (MicrosoftApp.tsx), and only
// once that works the person's own accounts, as many as they have: each signed in to once, at Microsoft, by them. An account
// says whether it works and how Orbit Web hears that somebody wrote to it, is checked, read, signed in to again or removed by
// itself, and signs its person in to Orbit Web too if they allow that with their password. Its chats are watched with it;
// channels are chosen, once Microsoft lets them be read; and it sends the messages employees propose once its person let it
// at Microsoft, until they stop it here. An organization that lets nobody allow an app by themselves has an administrator
// who can: the links for them are there to pass on. Below the accounts stand the messages that were proposed from them.
import { Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, MessageBar, MessageBarBody, Spinner, Switch, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { MoreHorizontal20Regular } from "@fluentui/react-icons";
import { MICROSOFT_ANSWER_KEYS, type MicrosoftAppView, type TodayConnectionView, type TodayHearing, type TodayHearingState, type TodaySourceView, type TodayTeamsAccount } from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { SourceMark } from "../../components/SourceMark";
import { useKeptSignIn, type KeptSignIn } from "../../hooks/useKeptSignIn";
import { useI18n, type MessageKey } from "../../i18n";
import { useOfficeRead } from "../office/api";
import { ProblemBar, useAction, when } from "../office/parts";
import { ProposedMessages } from "../teams/ProposedMessages";
import { AskAgain } from "./AskAgain";
import { useOpener } from "./keyboard";
import { MicrosoftApp } from "./MicrosoftApp";
import { microsoftApp } from "./microsoftApi";
import { ReadingLine, useLastReading } from "./Readings";
import { SourceList } from "./SourceList";
import { SourcePicker } from "./SourcePicker";
import { today } from "./todayApi";
import { CONNECTION_STATE, PROVIDER_MARK } from "./words";

const useStyles = makeStyles({
  card: { display: "flex", flexDirection: "column", gap: "14px", paddingTop: "14px", paddingRight: "16px", paddingBottom: "16px", paddingLeft: "16px", borderRadius: "12px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", minWidth: 0 },
  // How an account stands, and what there is to do with it: together, wherever there is room for them.
  ends: { display: "flex", alignItems: "center", gap: "6px", marginLeft: "auto", flexShrink: 0 },
  title: { flexGrow: 1, minWidth: 0, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, outlineStyle: "none" },
  stack: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "8px" },
  item: { display: "flex", flexDirection: "column", gap: "8px", paddingTop: "10px", paddingRight: "12px", paddingBottom: "10px", paddingLeft: "12px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  grow: { flexGrow: 1, flexBasis: "150px", minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  add: { display: "flex", alignItems: "flex-end", gap: "10px", flexWrap: "wrap" },
  field: { flexGrow: 1, flexBasis: "220px", maxWidth: "360px" },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  ask: { display: "flex", flexDirection: "column", gap: "10px", paddingTop: "12px", paddingRight: "14px", paddingBottom: "14px", paddingLeft: "14px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), backgroundColor: tokens.colorNeutralBackground2, outlineStyle: "none" },
  dialog: { display: "flex", flexDirection: "column", gap: "12px" },
  switch: { alignSelf: "flex-start", marginLeft: "-8px" },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

const goTo = (url: string): void => window.location.assign(url);
const nameOf = (c: TodayConnectionView): string => (c.displayName === null || c.displayName === c.login ? c.login : `${c.displayName} (${c.login})`);

// ---- coming back from Microsoft ----------------------------------------------------------------------------------------------

function Finished({ signIn }: { signIn: KeptSignIn<TodayConnectionView> | null }) {
  const { t } = useI18n();
  if (signIn === null) return null;
  if (signIn.kind === "finishing") return <Spinner size="tiny" labelPosition="after" label={t("today.teams.finishing")} style={{ justifyContent: "flex-start" }} />;
  const intent = signIn.kind === "done" ? "success" : signIn.kind === "failed" ? "error" : "warning";
  return (
    <MessageBar intent={intent} layout="multiline" role="status">
      <MessageBarBody>{signIn.kind === "done" ? t("today.teams.finished", { account: nameOf(signIn.value) }) : signIn.kind === "failed" ? signIn.text : t("today.teams.unusable")}</MessageBarBody>
    </MessageBar>
  );
}

// ---- an account --------------------------------------------------------------------------------------------------------------

// Whoever holds this browser for a moment cannot make themselves a way in: letting an account sign its person in to Orbit
// Web takes the password.
function LetItSignIn({ c, onDone, onKeep }: { c: TodayConnectionView; onDone: () => void; onKeep: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [password, setPassword] = useState("");
  const { busy, problem, run } = useAction();
  const go = async (): Promise<void> => {
    if (password !== "" && !busy && (await run(() => today.signsIn(c, { on: true, password })))) onDone();
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onKeep()}>
      <DialogSurface>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void go();
          }}
        >
          <DialogBody>
            <DialogTitle>{t("today.teams.signsInTitle", { login: c.login })}</DialogTitle>
            <DialogContent className={s.dialog}>
              <Text>{t("today.teams.signsInWhat")}</Text>
              <Field label={t("today.teams.password")}>
                <Input type="password" value={password} autoComplete="current-password" autoFocus onChange={(_, d) => setPassword(d.value)} />
              </Field>
              <ProblemBar problem={problem} />
            </DialogContent>
            <DialogActions>
              <Button type="submit" appearance="primary" disabledFocusable={busy || password === ""}>
                {t("today.teams.signsInGo")}
              </Button>
              <Button disabledFocusable={busy} onClick={onKeep}>
                {t("today.teams.signsInNot")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

// How Orbit Web hears that somebody wrote: Microsoft says so, or it is only found when it is looked for.
const HEARS: Readonly<Record<Exclude<TodayHearingState, "failing">, MessageKey>> = { told: "today.teams.hears.told", starting: "today.teams.hears.starting", unreachable: "today.teams.hears.unreachable", off: "today.teams.hears.off" };

function Hearing({ of: { state, lastAt, trouble } }: { of: TodayHearing }) {
  const { t } = useI18n();
  const s = useStyles();
  const said = state === "failing" ? t("today.teams.hears.failing", { why: trouble?.message ?? "" }) : state === "told" && lastAt !== null ? t("today.teams.hears.toldAt", { when: when(lastAt) }) : t(HEARS[state]);
  if (state === "told" || state === "starting")
    return (
      <Text size={200} className={s.muted}>
        {said}
      </Text>
    );
  return (
    <MessageBar intent={state === "off" ? "info" : "warning"} layout="multiline">
      <MessageBarBody>{said}</MessageBarBody>
    </MessageBar>
  );
}

// What an account may do beyond reading its chats takes more than Microsoft was asked for, and is asked for only by somebody
// who wants it: that its channels are read, or that it sends what employees propose.
const MORE = {
  channels: { title: "today.teams.channels", what: "today.teams.channelsWhat", copy: "today.teams.channelsApprovalCopy", go: "today.teams.channelsGo" },
  sending: { title: "today.teams.sending", what: "today.teams.sendingWhat", copy: "today.teams.sendingApprovalCopy", go: "today.teams.sendingGo" },
} as const satisfies Record<string, Record<string, MessageKey>>;

function AskForMore({ of, approvalUrl, busy, onGo, onKeep }: { of: keyof typeof MORE; approvalUrl: string | null; busy: boolean; onGo: () => void; onKeep: () => void }) {
  const { t } = useI18n();
  const words = MORE[of];
  const s = useStyles();
  const root = useRef<HTMLDivElement>(null);
  // The button that opened this is gone from the page.
  useEffect(() => {
    root.current?.focus();
  }, []);
  return (
    <div ref={root} tabIndex={-1} role="group" aria-label={t(words.title)} className={s.ask}>
      <Text size={200}>{t(words.what)}</Text>
      <div className={s.row}>
        {approvalUrl !== null && <CopyButton text={approvalUrl} say={t(words.copy)} className={s.touch} />}
        <Button size="small" appearance="primary" className={s.touch} disabledFocusable={busy} onClick={onGo}>
          {t(words.go)}
        </Button>
        <Button size="small" className={s.touch} disabledFocusable={busy} onClick={onKeep}>
          {t("today.teams.channelsNot")}
        </Button>
      </div>
    </div>
  );
}

type Asked = "sign_in" | "remove" | "channels" | "sending" | null;

interface AccountProps {
  a: TodayTeamsAccount;
  sources: readonly TodaySourceView[];
  twice: boolean;
  app: MicrosoftAppView;
  go: (url: string) => void;
  onChanged: () => void;
}

function Account({ a, sources, twice, app, go, onChanged }: AccountProps) {
  const { t } = useI18n();
  const s = useStyles();
  const c = a.connection;
  const ready = app.state === "ready";
  const reading = useLastReading(c.id);
  const [asked, setAsked] = useState<Asked>(null);
  const channels = useOpener(asked === "channels");
  const menu = useOpener(asked === "remove");
  const way = useOpener<HTMLInputElement>(asked === "sign_in");
  const sends = useOpener<HTMLInputElement>(asked === "sending");
  const { busy, problem, setProblem, run } = useAction();
  const state = CONNECTION_STATE[c.state];
  const close = (): void => {
    setProblem(null);
    setAsked(null);
  };
  // A check that failed is written on the account too: it is read again either way.
  const check = async (): Promise<void> => {
    await run(() => today.check(c));
    onChanged();
  };
  const moved = (): void => {
    onChanged();
    void reading.reload();
  };
  const readNow = async (): Promise<void> => {
    await run(() => today.read({ connectionId: c.id }));
    moved();
  };
  const signIn = (more: { channels?: boolean; sending?: boolean } = {}) => void run(async () => go((await today.startTeams(null, c.id, more)).authorizationUrl));
  const works = c.state === "connected";
  const watches = works && sources.some((x) => x.state === "active");
  const remove = async (): Promise<void> => {
    if (await run(() => today.disconnect(c))) setAsked(null);
    onChanged();
  };
  const signsIn = (on: boolean): void => {
    if (busy) return;
    if (on) setAsked("sign_in");
    else void run(() => today.signsIn(c, { on: false })).then(onChanged);
  };
  // Letting it send is said at Microsoft; that it stops, here and at once.
  const maySend = c.canWrite === true;
  const sending = (on: boolean): void => {
    if (busy) return;
    if (on) setAsked("sending");
    else void run(() => today.stopSending(c)).then(onChanged);
  };
  return (
    <li className={s.item} aria-label={c.login}>
      <div className={s.head}>
        <div className={s.grow}>
          <Text>{nameOf(c)}</Text>
          <Text size={200} className={s.muted}>
            {[twice && c.tenant !== null ? t("today.teams.inDirectory", { tenant: c.tenant }) : null, c.checkedAt === null ? t("today.connections.connectedAt", { when: when(c.connectedAt) }) : t("today.connections.checkedAt", { when: when(c.checkedAt) })].filter((x) => x !== null).join(" · ")}
          </Text>
        </div>
        <div className={s.ends}>
          {busy && asked === null && <Spinner size="extra-tiny" aria-label={t("today.teams.asking")} />}
          <Badge appearance="tint" color={state.color}>
            {t(state.key)}
          </Badge>
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Button ref={menu} size="small" appearance="subtle" className={s.touch} icon={<MoreHorizontal20Regular />} aria-label={t("today.teams.moreAria", { login: c.login })} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {watches && !reading.live && <MenuItem onClick={() => void readNow()}>{t("today.readings.now")}</MenuItem>}
                {works && <MenuItem onClick={() => void check()}>{t("today.connections.check")}</MenuItem>}
                {ready && <MenuItem onClick={() => signIn()}>{t("today.connections.signInAgain")}</MenuItem>}
                <MenuItem onClick={() => setAsked("remove")}>{t("today.teams.remove")}</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>
      </div>
      {c.trouble !== null && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            {c.trouble.message}
            {c.waitUntil !== null && ` ${t("today.connections.waits", { when: when(c.waitUntil) })}`}
          </MessageBarBody>
        </MessageBar>
      )}
      {(asked === null || asked === "channels" || asked === "sending") && <ProblemBar problem={problem} onLoadLatest={onChanged} />}
      {c.state === "reauth_required" && ready && (
        <div>
          <Button size="small" appearance="primary" className={s.touch} disabledFocusable={busy} onClick={() => signIn()}>
            {t("today.connections.signInAgain")}
          </Button>
        </div>
      )}
      {works && <Hearing of={a.hearing} />}
      {(reading.live || c.trouble === null) && <ReadingLine run={reading.run} live={reading.live} />}
      <SourceList connection={c} sources={sources} usual={null} reading={reading.at} onChanged={moved} />
      {works &&
        ready &&
        (asked !== "channels" ? (
          <div>
            <Button ref={channels} size="small" className={s.touch} aria-label={t("today.teams.channelsAria", { login: c.login })} onClick={() => setAsked("channels")}>
              {t("today.teams.channels")}
            </Button>
          </div>
        ) : a.channels ? (
          <SourcePicker connection={c} onChanged={moved} onClose={close} />
        ) : (
          <AskForMore of="channels" approvalUrl={app.channelsApprovalUrl} busy={busy} onGo={() => signIn({ channels: true })} onKeep={close} />
        ))}
      {(maySend || (works && ready)) && <Switch input={{ ref: sends }} className={s.switch} checked={maySend} label={t("today.teams.sending")} aria-label={t("today.teams.sendingAria", { login: c.login })} onChange={(_, d) => sending(d.checked)} />}
      {asked === "sending" && <AskForMore of="sending" approvalUrl={app.sendingApprovalUrl} busy={busy} onGo={() => signIn({ sending: true })} onKeep={close} />}
      {(works || a.signsIn) && <Switch input={{ ref: way }} className={s.switch} checked={a.signsIn} label={t("today.teams.signsIn")} aria-label={t("today.teams.signsInAria", { login: c.login })} onChange={(_, d) => signsIn(d.checked)} />}
      {asked === "sign_in" && (
        <LetItSignIn
          c={c}
          onDone={() => {
            setAsked(null);
            onChanged();
          }}
          onKeep={close}
        />
      )}
      {asked === "remove" && <AskAgain title={t("today.teams.removeTitle", { login: c.login })} what={t(a.signsIn ? "today.teams.removeWhatWayIn" : "today.teams.removeWhat")} go={t("today.teams.removeGo")} busy={busy} problem={problem} onGo={() => void remove()} onKeep={close} />}
    </li>
  );
}

// ---- the accounts --------------------------------------------------------------------------------------------------------------

function AddAccount({ approvalUrl, go }: { approvalUrl: string | null; go: (url: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [address, setAddress] = useState("");
  const { busy, problem, run } = useAction();
  const add = () => void run(async () => go((await today.startTeams(address.trim() === "" ? null : address.trim(), null)).authorizationUrl));
  return (
    <>
      <form
        className={s.add}
        aria-label={t("today.teams.addAria")}
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Field className={s.field} label={t("today.teams.address")}>
          <Input type="email" value={address} autoComplete="email" spellCheck={false} onChange={(_, d) => setAddress(d.value)} />
        </Field>
        <Button type="submit" appearance="primary" className={s.touch} disabledFocusable={busy}>
          {t("today.teams.add")}
        </Button>
      </form>
      <ProblemBar problem={problem} />
      {approvalUrl !== null && (
        <div className={s.row}>
          <Text size={200} className={s.muted}>
            {t("today.teams.approval")}
          </Text>
          <CopyButton text={approvalUrl} say={t("today.teams.approvalCopy")} className={s.touch} />
        </div>
      )}
    </>
  );
}

function Accounts({ app, teams, sources, focus, go, onChanged }: { app: MicrosoftAppView; teams: readonly TodayTeamsAccount[]; sources: readonly TodaySourceView[]; focus: boolean; go: (url: string) => void; onChanged: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const ready = app.state === "ready";
  const heading = useRef<HTMLHeadingElement>(null);
  // Microsoft just said the app works: adding an account is what comes next.
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  if (!ready && teams.length === 0) return null;
  const logins = teams.map((a) => a.connection.login);
  return (
    <section className={s.stack} aria-label={t("today.teams.accounts")}>
      <div className={s.stack} style={{ gap: "2px" }}>
        <Text as="h4" ref={heading} tabIndex={-1} weight="semibold" className={s.title}>
          {t("today.teams.accounts")}
        </Text>
        <Text size={200} className={s.muted}>
          {t("today.teams.accountsAbout")}
        </Text>
      </div>
      {teams.length > 0 && (
        <ul className={s.list} aria-label={t("today.teams.accounts")}>
          {teams.map((a) => (
            <Account key={a.connection.id} a={a} sources={sources.filter((x) => x.connectionId === a.connection.id)} twice={logins.filter((x) => x === a.connection.login).length > 1} app={app} go={go} onChanged={onChanged} />
          ))}
        </ul>
      )}
      {ready && <AddAccount approvalUrl={app.approvalUrl} go={go} />}
    </section>
  );
}

// ---- the card -------------------------------------------------------------------------------------------------------------------

function StandBadge({ app }: { app: MicrosoftAppView }) {
  const { t } = useI18n();
  if (app.state === "ready")
    return (
      <Badge appearance="tint" color="success">
        {t("today.teams.ready")}
      </Badge>
    );
  const step = app.state === "none" ? 1 : 2;
  return (
    <Badge appearance="tint" color={app.mayEdit && app.unavailable === null ? "informative" : "subtle"}>
      {app.mayEdit && app.unavailable === null ? t("today.teams.atStep", { n: step }) : t("today.teams.notSetUp")}
    </Badge>
  );
}

function SetUp({ app, moved, onApp }: { app: MicrosoftAppView; moved: boolean; onApp: (a: MicrosoftAppView) => void }) {
  const { t } = useI18n();
  if (app.unavailable !== null) return <Text size={200}>{t(app.unavailable === "trial" ? "today.teams.noTrial" : "today.teams.noAddress")}</Text>;
  if (app.mayEdit) return <MicrosoftApp app={app} moved={moved} onApp={onApp} />;
  return app.state === "ready" ? null : <Text size={200}>{t("today.teams.askWhoSetUp")}</Text>;
}

export function TeamsCard({ teams, sources, onChanged, go = goTo }: { teams: readonly TodayTeamsAccount[]; sources: readonly TodaySourceView[]; onChanged: () => void; go?: (url: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const { data: app, error, set, reload } = useOfficeRead<MicrosoftAppView>((signal) => microsoftApp.read(signal), [], ["today"], null, { keepPrevious: true });
  const [moved, setMoved] = useState(false);
  const changed = (): void => {
    onChanged();
    void reload();
  };
  const signIn = useKeptSignIn(MICROSOFT_ANSWER_KEYS.teams, today.finishTeams, changed);
  const took = (next: MicrosoftAppView): void => {
    if (app !== null && next.state !== app.state) setMoved(true);
    set(next);
    onChanged();
  };
  return (
    <section className={s.card} aria-label={t("today.provider.microsoftTeams")}>
      <div className={s.head}>
        <SourceMark source={PROVIDER_MARK.microsoft_teams} size={20} />
        <Text as="h3" weight="semibold" size={400} className={s.title}>
          {t("today.provider.microsoftTeams")}
        </Text>
        {app !== null && <StandBadge app={app} />}
      </div>
      <Finished signIn={signIn} />
      {app === null ? (
        error === null ? (
          <Spinner size="tiny" label={t("today.teams.loading")} />
        ) : (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )
      ) : (
        <>
          <SetUp app={app} moved={moved} onApp={took} />
          <Accounts app={app} teams={teams} sources={sources} focus={moved && app.state === "ready"} go={go} onChanged={changed} />
          <ProposedMessages accounts={teams.map((a) => a.connection)} sends={teams.some((a) => a.connection.canWrite === true)} />
        </>
      )}
    </section>
  );
}
