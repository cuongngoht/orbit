// SETTINGS › CONNECTIONS (0.9.0): who the person is at GitHub and at Azure DevOps -- by signing in there themselves, never
// the sign-in this installation has under Connectors -- and which of their repositories and projects Orbit watches to find
// their work. Each connection says as whom, whether it works and when it was last checked, and offers a check, a sign-in
// again, another account and a disconnect; the last two say what they end, and are asked once more first. What is watched
// is read by itself at its own pace, and when the person asks; how the last reading went is said beside it.
import { Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarBody, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import type { TodayConnectionsView, TodayConnectionView, TodayPreferencesView, TodayProviderView, TodaySourceView } from "@orbit-web/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { SourceMark } from "../../components/SourceMark";
import { useI18n } from "../../i18n";
import { useOfficeRead } from "../office/api";
import { ProblemBar, useAction, when } from "../office/parts";
import { ReadingLine, useLastReading } from "./Readings";
import { SignInPanel, useSignIn, type FollowedSignIn } from "./SignInPanel";
import { SourceList } from "./SourceList";
import { SourcePicker } from "./SourcePicker";
import { today } from "./todayApi";
import { CONNECTION_STATE, PROVIDER_MARK, PROVIDER_NAME } from "./words";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  card: { display: "flex", flexDirection: "column", gap: "12px", paddingTop: "14px", paddingRight: "16px", paddingBottom: "16px", paddingLeft: "16px", borderRadius: "12px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", minWidth: 0 },
  title: { flexGrow: 1, minWidth: 0, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0 },
  grow: { flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  buttons: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
  dialog: { display: "flex", flexDirection: "column", gap: "12px" },
  field: { maxWidth: "360px" },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "4px" },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

const tenantOf = (typed: string): string | null => (typed.trim() === "" ? null : typed.trim());

function TenantField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <Field className={s.field} label={t("today.connections.tenant")} hint={t("today.connections.tenantHint")}>
      <Input value={value} placeholder="contoso.onmicrosoft.com" autoComplete="off" spellCheck={false} onChange={(_, d) => onChange(d.value)} />
    </Field>
  );
}

// What a person asked that ends something: said in full, and done only once they say so again.
function AskAgain({ title, what, go, busy, problem, tenant, onGo, onKeep }: { title: string; what: string; go: string; busy: boolean; problem: ReturnType<typeof useAction>["problem"]; tenant?: { value: string; onChange: (v: string) => void }; onGo: () => void; onKeep: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => !d.open && onKeep()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent className={s.dialog}>
            <Text>{what}</Text>
            {tenant !== undefined && <TenantField value={tenant.value} onChange={tenant.onChange} />}
            <ProblemBar problem={problem} />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabledFocusable={busy} onClick={onGo}>
              {go}
            </Button>
            <Button disabledFocusable={busy} onClick={onKeep}>
              {t("today.connections.keep")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// How the last sign-in ended: a failure until another is begun, and a success beside the connection it made.
function SignInEnded({ signIn }: { signIn: FollowedSignIn }) {
  const { t } = useI18n();
  const { view, active } = signIn;
  if (view === null || active || !view.mine || view.flow.state === "idle") return null;
  const intent = view.flow.state === "connected" ? "success" : view.flow.state === "cancelled" ? "info" : "error";
  return (
    <MessageBar intent={intent} layout="multiline" role="status">
      <MessageBarBody>{view.flow.message ?? t("today.signIn.ended")}</MessageBarBody>
    </MessageBar>
  );
}

function Identity({ c }: { c: TodayConnectionView }) {
  const { t } = useI18n();
  const s = useStyles();
  const provider = t(PROVIDER_NAME[c.provider]);
  const write = c.canWrite === null ? null : t(c.canWrite ? "today.connections.canWrite" : "today.connections.readsOnly", { provider });
  return (
    <>
      <div className={s.grow}>
        <Text>{c.displayName === null || c.displayName === c.login ? c.login : t("today.connections.identity", { name: c.displayName, login: c.login })}</Text>
        <Text size={200} className={s.muted}>
          {[c.tenant === null ? null : t("today.connections.atTenant", { tenant: c.tenant }), c.checkedAt === null ? t("today.connections.connectedAt", { when: when(c.connectedAt) }) : t("today.connections.checkedAt", { when: when(c.checkedAt) })].filter((x) => x !== null).join(" · ")}
        </Text>
        {write !== null && (
          <Text size={200} className={s.muted}>
            {write}
          </Text>
        )}
      </div>
      {c.trouble !== null && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            {c.trouble.message}
            {c.waitUntil !== null && ` ${t("today.connections.waits", { when: when(c.waitUntil) })}`}
          </MessageBarBody>
        </MessageBar>
      )}
    </>
  );
}

function Connected({ c, sources, usual, signIn, onStart, onChanged }: { c: TodayConnectionView; sources: readonly TodaySourceView[]; usual: number | null; signIn: FollowedSignIn; onStart: (tenant: string | null, replace: boolean) => Promise<boolean>; onChanged: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [asked, setAsked] = useState<"another" | "disconnect" | null>(null);
  // "chosen": the picker was closed, and the button that opened it has the keyboard again.
  const [choosing, setChoosing] = useState<"no" | "yes" | "chosen">("no");
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (choosing === "chosen") opener.current?.focus();
  }, [choosing]);
  const [tenant, setTenant] = useState("");
  const { busy, problem, setProblem, run } = useAction();
  const reads = useAction();
  const reading = useLastReading(c.id);
  const moved = (): void => {
    onChanged();
    void reading.reload();
  };
  const provider = t(PROVIDER_NAME[c.provider]);
  const azure = c.provider === "azure_devops";
  const ask = (what: "another" | "disconnect" | null): void => {
    setProblem(null);
    setAsked(what);
  };
  // A check that failed is written on the connection too: it is read again either way.
  const check = async (): Promise<void> => {
    await run(() => today.check(c));
    onChanged();
  };
  const disconnect = async (): Promise<void> => {
    if (await run(() => today.disconnect(c))) setAsked(null);
    onChanged();
  };
  const readNow = async (): Promise<void> => {
    await reads.run(() => today.read({ connectionId: c.id }));
    moved();
  };
  // Why it could not begin is said on the card, where every sign-in is.
  const another = (): void => {
    ask(null);
    void onStart(tenantOf(tenant), true);
  };
  return (
    <>
      <Identity c={c} />
      {!signIn.active && (
        <div className={s.buttons}>
          {c.state === "connected" ? (
            <Button size="small" className={s.touch} disabledFocusable={busy} onClick={() => void check()}>
              {t("today.connections.check")}
            </Button>
          ) : (
            <Button size="small" appearance="primary" className={s.touch} disabledFocusable={busy} onClick={() => void onStart(c.tenant, false)}>
              {t("today.connections.signInAgain")}
            </Button>
          )}
          <Button size="small" className={s.touch} disabledFocusable={busy} onClick={() => ask("another")}>
            {t("today.connections.another")}
          </Button>
          <Button size="small" className={s.touch} disabledFocusable={busy} onClick={() => ask("disconnect")}>
            {t("today.connections.disconnect")}
          </Button>
          {busy && <Spinner size="extra-tiny" aria-label={t("today.connections.checking", { provider })} />}
        </div>
      )}
      {asked === null && <ProblemBar problem={problem} onLoadLatest={onChanged} />}
      <div className={s.head}>
        <Text weight="semibold" className={s.title}>
          {t("today.sources.title")}
        </Text>
        {c.state === "connected" && sources.some((x) => x.state === "active") && (
          <Button size="small" className={s.touch} disabledFocusable={reads.busy || reading.live} onClick={() => void readNow()}>
            {t("today.readings.now")}
          </Button>
        )}
      </div>
      {(reading.live || c.trouble === null) && <ReadingLine run={reading.run} live={reading.live} />}
      <ProblemBar problem={reads.problem} />
      <SourceList connection={c} sources={sources} usual={usual} reading={reading.at} onChanged={moved} />
      {c.state === "connected" &&
        (choosing === "yes" ? (
          <SourcePicker connection={c} onChanged={moved} onClose={() => setChoosing("chosen")} />
        ) : (
          <div>
            <Button ref={opener} size="small" className={s.touch} appearance={sources.length === 0 ? "primary" : "secondary"} onClick={() => setChoosing("yes")}>
              {t(azure ? "today.picker.openAzure" : "today.picker.openGithub")}
            </Button>
          </div>
        ))}
      {asked === "disconnect" && <AskAgain title={t("today.connections.disconnectTitle", { login: c.login, provider })} what={t("today.connections.disconnectWhat", { provider })} go={t("today.connections.disconnect")} busy={busy} problem={problem} onGo={() => void disconnect()} onKeep={() => ask(null)} />}
      {asked === "another" && (
        <AskAgain
          title={t("today.connections.anotherTitle", { provider })}
          what={t("today.connections.anotherWhat", { login: c.login })}
          go={t("today.connections.anotherGo")}
          busy={busy}
          problem={problem}
          {...(azure ? { tenant: { value: tenant, onChange: setTenant } } : {})}
          onGo={another}
          onKeep={() => ask(null)}
        />
      )}
    </>
  );
}

function ProviderCard({ p, sources, usual, onChanged }: { p: TodayProviderView; sources: readonly TodaySourceView[]; usual: number | null; onChanged: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [tenant, setTenant] = useState("");
  // Whether this page started the sign-in shown: the button pressed for it is gone, and the panel takes the keyboard.
  const [started, setStarted] = useState(false);
  const { busy, problem, run } = useAction();
  const signIn = useSignIn(p.provider, p.signIn, onChanged);
  const provider = t(PROVIDER_NAME[p.provider]);
  const c = p.connection;
  const azure = p.provider === "azure_devops";
  const state = c === null ? { key: "today.connections.state.none", color: "subtle" } as const : CONNECTION_STATE[c.state];
  const start = (at: string | null, replace: boolean): Promise<boolean> =>
    run(async () => {
      signIn.said(await today.startSignIn(p.provider, { tenant: azure ? at : null, replace }));
      setStarted(true);
    });
  const cancel = () => void run(async () => signIn.said(await today.cancelSignIn(p.provider)));
  return (
    <section className={s.card} aria-label={provider}>
      <div className={s.head}>
        <SourceMark source={PROVIDER_MARK[p.provider]} size={20} />
        <Text as="h3" weight="semibold" size={400} className={s.title}>
          {provider}
        </Text>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
      </div>
      {signIn.active && signIn.view !== null && <SignInPanel view={signIn.view} busy={busy} focus={started} onCancel={cancel} />}
      <SignInEnded signIn={signIn} />
      <ProblemBar problem={problem} />
      {c !== null && <Connected c={c} sources={sources} usual={usual} signIn={signIn} onStart={start} onChanged={onChanged} />}
      {c === null && !signIn.active && (
        <>
          <Text size={200}>{t(azure ? "today.connections.noneAzure" : "today.connections.noneGithub")}</Text>
          {azure && <TenantField value={tenant} onChange={setTenant} />}
          <div>
            <Button appearance="primary" className={s.touch} disabledFocusable={busy} onClick={() => void start(tenantOf(tenant), false)}>
              {t("today.connections.connect", { provider })}
            </Button>
          </div>
          {!azure && (
            <Text size={200} className={s.muted}>
              {t("today.connections.githubPermissions")}
            </Text>
          )}
        </>
      )}
    </section>
  );
}

function Ended({ ended }: { ended: readonly TodayConnectionView[] }) {
  const { t } = useI18n();
  const s = useStyles();
  if (ended.length === 0) return null;
  return (
    <section aria-label={t("today.connections.endedTitle")}>
      <Text size={200} weight="semibold">
        {t("today.connections.endedTitle")}
      </Text>
      <ul className={s.list}>
        {ended.map((c) => (
          <li key={c.id}>
            <Text size={200} className={s.muted}>
              {t(c.endedReason === "identity_changed" ? "today.connections.endedChanged" : "today.connections.endedDisconnected", { provider: t(PROVIDER_NAME[c.provider]), login: c.login, when: when(c.endedAt) })}
            </Text>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ConnectionsSection() {
  const { t } = useI18n();
  const s = useStyles();
  const view = useOfficeRead<TodayConnectionsView>((signal) => today.connections(signal), [], ["today"]);
  const sources = useOfficeRead<TodaySourceView[]>((signal) => today.sources(signal), [], ["today"]);
  // Only to say what "default" is; a page that cannot read it goes on without.
  const day = useOfficeRead<TodayPreferencesView>((signal) => today.preferences(signal), [], ["today"]);
  const { reload: reloadView } = view;
  const { reload: reloadSources } = sources;
  const reload = useCallback(() => {
    void reloadView();
    void reloadSources();
  }, [reloadView, reloadSources]);
  const failed = view.error ?? sources.error;
  return (
    <div className={s.root}>
      <Text size={200}>{t("today.connections.intro")}</Text>
      {failed !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{failed}</MessageBarBody>
        </MessageBar>
      )}
      {view.data === null || sources.data === null
        ? failed === null && <Spinner size="tiny" label={t("today.connections.loading")} />
        : view.data.providers.map((p) => <ProviderCard key={p.provider} p={p} sources={(sources.data ?? []).filter((x) => x.connectionId === p.connection?.id)} usual={day.data?.syncMinutes ?? null} onChanged={reload} />)}
      {view.data !== null && <Ended ended={view.data.ended} />}
    </div>
  );
}
