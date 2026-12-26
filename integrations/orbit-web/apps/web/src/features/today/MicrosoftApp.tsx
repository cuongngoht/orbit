// THE INSTALLATION'S MICROSOFT APP, SET UP BY A PERSON (0.9.0, ADR 0067 F9; Settings › Connections › Microsoft Teams), in the
// order it can be done in: the app's two IDs are entered; Orbit Web makes a certificate and the person puts it on the app;
// Microsoft is asked whether the three belong together. Nothing of Teams is offered before that answer.
//
// Once the app works it is one line with what there is to manage behind it. Another certificate waits beside the one in use,
// so nothing stops meanwhile. What a change ends -- another app, or none -- is said with how many it touches, and asked once
// more. Only whoever set Orbit Web up sees any of this: anybody else is told to ask them.
import { Button, Field, Input, Link, MessageBar, MessageBarBody, Radio, RadioGroup, Spinner, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { ArrowDownload16Regular, Checkmark16Filled } from "@fluentui/react-icons";
import { isGuid, type MicrosoftAppUses, type MicrosoftAppView, type MicrosoftAudience, type MicrosoftCertificateView } from "@orbit-web/contracts";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CopyButton } from "../../components/CopyButton";
import { useI18n, type I18nContextValue } from "../../i18n";
import { ProblemBar, useAction, when } from "../office/parts";
import { AskAgain } from "./AskAgain";
import { useOpener } from "./keyboard";
import { microsoftApp } from "./microsoftApi";
import { calendarDay } from "./words";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  steps: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "16px" },
  step: { display: "grid", gridTemplateColumns: "24px minmax(0, 1fr)", columnGap: "10px", alignItems: "start", minWidth: 0 },
  mark: { display: "inline-flex", alignItems: "center", justifyContent: "center", width: "24px", height: "24px", borderRadius: "9999px", fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold, ...shorthands.border("1px", "solid", tokens.colorNeutralStroke1), color: tokens.colorNeutralForeground3 },
  markNow: { backgroundColor: tokens.colorBrandBackground, color: tokens.colorNeutralForegroundOnBrand, ...shorthands.borderColor(tokens.colorBrandBackground) },
  markDone: { color: tokens.colorPaletteGreenForeground1, ...shorthands.borderColor(tokens.colorPaletteGreenBorder2) },
  body: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  title: { marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, lineHeight: "24px", outlineStyle: "none" },
  later: { color: tokens.colorNeutralForeground3 },
  // Said to a screen reader; anybody else sees the tick.
  hidden: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" },
  facts: { display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", columnGap: "14px", rowGap: "6px", alignItems: "center", marginTop: 0, marginBottom: 0, "@media (max-width: 639px)": { gridTemplateColumns: "minmax(0, 1fr)", rowGap: "2px" } },
  fact: { color: tokens.colorNeutralForeground3 },
  value: { marginLeft: 0, display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px", minWidth: 0, overflowWrap: "anywhere", "@media (max-width: 639px)": { marginBottom: "6px" } },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, overflowWrap: "anywhere" },
  field: { maxWidth: "420px" },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  inset: { display: "flex", flexDirection: "column", gap: "12px", paddingTop: "12px", paddingRight: "14px", paddingBottom: "12px", paddingLeft: "14px", borderRadius: "10px", backgroundColor: tokens.colorNeutralBackground2, minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

type T = I18nContextValue["t"];

const ENTRA = "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps";
const REGISTRATIONS = `${ENTRA}/ApplicationsListBlade`;
const credentialsOf = (clientId: string): string => `${ENTRA}/ApplicationMenuBlade/~/Credentials/appId/${clientId}`;

const shortId = (id: string): string => `${id.slice(0, 8)}…${id.slice(-4)}`;
const whoSignsIn = (a: MicrosoftAudience, t: T): string => t(a === "tenant" ? "today.microsoft.onlyThisOne" : "today.microsoft.several");
const dayOf = (at: string): string => calendarDay(at.slice(0, 10));

export const certificateIn = (app: MicrosoftAppView, state: MicrosoftCertificateView["state"]): MicrosoftCertificateView | null => app.certificates.find((c) => c.state === state) ?? null;

// What goes through the app now, each with how many there are of it.
function usedFor(u: MicrosoftAppUses | null, t: T): string {
  const [teams, mailboxes, signIns] = [u?.teamsAccounts ?? 0, u?.mailboxes ?? 0, u?.signIns ?? 0];
  const said = [
    teams === 0 ? null : teams === 1 ? t("today.microsoft.uses.teamsOne") : t("today.microsoft.uses.teams", { n: teams }),
    mailboxes === 0 ? null : mailboxes === 1 ? t("today.microsoft.uses.mailboxOne") : t("today.microsoft.uses.mailboxes", { n: mailboxes }),
    signIns === 0 ? null : signIns === 1 ? t("today.microsoft.uses.signInOne") : t("today.microsoft.uses.signIns", { n: signIns }),
  ].filter((x) => x !== null);
  return said.length === 0 ? t("today.microsoft.uses.none") : t("today.microsoft.uses.some", { what: said.join(", ") });
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  const s = useStyles();
  return (
    <>
      <dt className={s.fact}>
        <Text size={200}>{name}</Text>
      </dt>
      <dd className={s.value}>{children}</dd>
    </>
  );
}

function Outside({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer" inline>
      {children}
    </Link>
  );
}

// ---- 1: the app ----------------------------------------------------------------------------------------------------------

type Ids = { clientId: string; tenantId: string; audience: MicrosoftAudience };
const typed = (v: string): string => v.trim().toLowerCase();

function wrongWith(ids: Ids, t: T): Record<"clientId" | "tenantId", string | null> {
  const [clientId, tenantId] = [typed(ids.clientId), typed(ids.tenantId)];
  const notAnId = t("today.microsoft.notAnId");
  return { clientId: isGuid(clientId) ? null : notAnId, tenantId: !isGuid(tenantId) ? notAnId : tenantId === clientId ? t("today.microsoft.sameIds") : null };
}

// `onKeep`: there is an app to keep, and the person pressed something to change it -- so the keyboard goes on from here.
function AppForm({ app, onApp, onKeep }: { app: MicrosoftAppView; onApp: (a: MicrosoftAppView) => void; onKeep?: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [ids, setIds] = useState<Ids>({ clientId: app.clientId ?? "", tenantId: app.tenantId ?? "", audience: app.audience ?? "organizations" });
  const [said, setSaid] = useState(false);
  const [asking, setAsking] = useState(false);
  const { busy, problem, setProblem, run } = useAction();
  const wrong = wrongWith(ids, t);
  const change = (c: Partial<Ids>) => setIds((x) => ({ ...x, ...c }));
  // Another app starts over: what goes through the one there is stops until its people signed in through the other.
  const another = certificateIn(app, "in_use") !== null && typed(ids.clientId) !== app.clientId;
  const save = async (): Promise<void> => {
    if (await run(async () => onApp(await microsoftApp.save({ clientId: typed(ids.clientId), tenantId: typed(ids.tenantId), audience: ids.audience }, app.version)))) onKeep?.();
  };
  const latest = () => void run(async () => onApp(await microsoftApp.read()));
  return (
    <form
      className={s.stack}
      noValidate
      aria-label={t("today.microsoft.appTitle")}
      onSubmit={(e) => {
        e.preventDefault();
        setSaid(true);
        if (wrong.clientId !== null || wrong.tenantId !== null) return;
        if (another) setAsking(true);
        else void save();
      }}
    >
      <Text size={200}>
        {t("today.microsoft.register")} <Outside href={REGISTRATIONS}>{t("today.microsoft.openRegistrations")}</Outside>
      </Text>
      <dl className={s.facts}>
        <Fact name={t("today.microsoft.accountTypes")}>
          <Text size={200}>{t("today.microsoft.accountTypesWhat")}</Text>
        </Fact>
        <Fact name={t("today.microsoft.redirect")}>
          <Text size={200}>{t("today.microsoft.redirectWeb")}</Text>
          <code className={s.code}>{app.redirectUri}</code>
          <CopyButton text={app.redirectUri ?? ""} className={s.touch} aria-label={t("today.microsoft.copyRedirect")} />
        </Fact>
      </dl>
      <Text size={200}>{t("today.microsoft.copyIds")}</Text>
      <Field className={s.field} label={t("today.microsoft.clientId")} validationState={said && wrong.clientId !== null ? "error" : "none"} validationMessage={said ? wrong.clientId : null}>
        <Input value={ids.clientId} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" spellCheck={false} autoFocus={onKeep !== undefined} onChange={(_, d) => change({ clientId: d.value })} />
      </Field>
      <Field className={s.field} label={t("today.microsoft.tenantId")} validationState={said && wrong.tenantId !== null ? "error" : "none"} validationMessage={said ? wrong.tenantId : null}>
        <Input value={ids.tenantId} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" spellCheck={false} onChange={(_, d) => change({ tenantId: d.value })} />
      </Field>
      <Field label={t("today.microsoft.whoSignsIn")} hint={t("today.microsoft.whoSignsInHint")}>
        <RadioGroup value={ids.audience} onChange={(_, d) => change({ audience: d.value as MicrosoftAudience })}>
          <Radio value="organizations" label={t("today.microsoft.several")} />
          <Radio value="tenant" label={t("today.microsoft.onlyThisOne")} />
        </RadioGroup>
      </Field>
      {!asking && <ProblemBar problem={problem} onLoadLatest={latest} />}
      <div className={s.row}>
        <Button type="submit" appearance="primary" className={s.touch} disabledFocusable={busy}>
          {t(app.clientId === null ? "today.microsoft.saveAndMake" : "today.microsoft.save")}
        </Button>
        {onKeep !== undefined && (
          <Button className={s.touch} disabledFocusable={busy} onClick={onKeep}>
            {t("today.connections.keep")}
          </Button>
        )}
        {busy && <Spinner size="extra-tiny" aria-label={t("today.microsoft.saving")} />}
      </div>
      {asking && (
        <AskAgain
          title={t("today.microsoft.anotherTitle")}
          what={`${usedFor(app.uses, t)} ${t("today.microsoft.anotherWhat")}`}
          go={t("today.microsoft.anotherGo")}
          busy={busy}
          problem={problem}
          onGo={() => void save()}
          onKeep={() => {
            setProblem(null);
            setAsking(false);
          }}
        />
      )}
    </form>
  );
}

// ---- 2: its certificate ----------------------------------------------------------------------------------------------------

// The certificate a person puts on the app, and what Microsoft said when it was last asked for it.
function ToUpload({ app, c, onApp }: { app: MicrosoftAppView; c: MicrosoftCertificateView; onApp: (a: MicrosoftAppView) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const { busy, problem, run } = useAction();
  const check = () => void run(async () => onApp(await microsoftApp.check()));
  return (
    <div className={s.stack}>
      <Text size={200}>{t("today.microsoft.certificateWhat")}</Text>
      <div className={s.row}>
        <Button as="a" appearance="primary" className={s.touch} icon={<ArrowDownload16Regular />} href={microsoftApp.file(c)} download={c.fileName}>
          {t("today.microsoft.download", { file: c.fileName })}
        </Button>
        <Text size={200} className={s.muted}>
          {t("today.microsoft.validUntil", { day: dayOf(c.notAfter) })}
        </Text>
      </div>
      <Text size={200}>
        {t("today.microsoft.upload")} <Outside href={credentialsOf(app.clientId ?? "")}>{t("today.microsoft.openCertificates")}</Outside>
      </Text>
      <dl className={s.facts}>
        <Fact name={t("today.microsoft.thumbprint")}>
          <code className={s.code}>{c.thumbprint}</code>
          <CopyButton text={c.thumbprint} className={s.touch} aria-label={t("today.microsoft.copyThumbprint")} />
        </Fact>
      </dl>
      {c.trouble !== null && problem === null && !busy && (
        <MessageBar intent="warning" layout="multiline" role="status">
          <MessageBarBody>
            {c.trouble.message}
            {c.checkedAt !== null && ` ${t("today.microsoft.askedAt", { when: when(c.checkedAt) })}`}
          </MessageBarBody>
        </MessageBar>
      )}
      <ProblemBar problem={problem} />
      <div className={s.row}>
        <Button className={s.touch} disabledFocusable={busy} onClick={check}>
          {t("today.microsoft.check")}
        </Button>
        {busy && <Spinner size="extra-tiny" labelPosition="after" label={t("today.microsoft.checking")} />}
      </div>
    </div>
  );
}

function MakeAnother({ app, primary, onApp }: { app: MicrosoftAppView; primary: boolean; onApp: (a: MicrosoftAppView) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const { busy, problem, run } = useAction();
  return (
    <>
      <div>
        <Button className={s.touch} appearance={primary ? "primary" : "secondary"} disabledFocusable={busy} onClick={() => void run(async () => onApp(await microsoftApp.renew(app.version)))}>
          {t("today.microsoft.makeAnother")}
        </Button>
      </div>
      <ProblemBar problem={problem} onLoadLatest={() => void run(async () => onApp(await microsoftApp.read()))} />
    </>
  );
}

// ---- the three steps ---------------------------------------------------------------------------------------------------------

function Step({ n, title, stand, focus = false, children }: { n: number; title: string; stand: "done" | "now" | "later"; focus?: boolean; children?: ReactNode }) {
  const { t } = useI18n();
  const s = useStyles();
  const heading = useRef<HTMLHeadingElement>(null);
  // The button pressed to come here is gone: the keyboard goes on from this step.
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  return (
    <li className={s.step} {...(stand === "now" ? { "aria-current": "step" as const } : {})}>
      <span className={mergeClasses(s.mark, stand === "now" && s.markNow, stand === "done" && s.markDone)} aria-hidden>
        {stand === "done" ? <Checkmark16Filled /> : n}
      </span>
      <div className={s.body}>
        <Text as="h4" ref={heading} tabIndex={-1} weight="semibold" className={mergeClasses(s.title, stand === "later" && s.later)}>
          {title}
          {stand === "done" && <span className={s.hidden}> {t("today.microsoft.done")}</span>}
        </Text>
        {children}
      </div>
    </li>
  );
}

function Steps({ app, moved, onApp }: MicrosoftAppProps) {
  const { t } = useI18n();
  const s = useStyles();
  const [changing, setChanging] = useState(false);
  const opener = useOpener(changing);
  const first = app.state === "none";
  const waiting = certificateIn(app, "waiting");
  return (
    <ol className={s.steps} aria-label={t("today.microsoft.stepsAria")}>
      <Step n={1} title={t("today.microsoft.appTitle")} stand={first || changing ? "now" : "done"} focus={first && moved}>
        {first ? (
          <AppForm app={app} onApp={onApp} />
        ) : changing ? (
          <AppForm app={app} onApp={onApp} onKeep={() => setChanging(false)} />
        ) : (
          <div className={s.row}>
            <Text size={200} className={s.grow}>
              {t("today.microsoft.isApp", { id: app.clientId ?? "", who: whoSignsIn(app.audience ?? "organizations", t) })}
            </Text>
            <Button ref={opener} size="small" className={s.touch} aria-label={t("today.microsoft.changeAria")} onClick={() => setChanging(true)}>
              {t("today.microsoft.change")}
            </Button>
          </div>
        )}
      </Step>
      <Step n={2} title={t("today.microsoft.certificateTitle")} stand={first ? "later" : "now"} focus={!first && moved}>
        {first ? null : waiting !== null ? (
          <ToUpload app={app} c={waiting} onApp={onApp} />
        ) : (
          <>
            <Text size={200}>{t("today.microsoft.noCertificate")}</Text>
            <MakeAnother app={app} primary onApp={onApp} />
          </>
        )}
      </Step>
      <Step n={3} title={t("today.teams.title")} stand="later" />
    </ol>
  );
}

// ---- once it works -----------------------------------------------------------------------------------------------------------

function Manage({ app, onApp }: { app: MicrosoftAppView; onApp: (a: MicrosoftAppView) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [change, remove] = [useOpener(changing), useOpener(removing)];
  const { busy, problem, setProblem, run } = useAction();
  const inUse = certificateIn(app, "in_use");
  const keep = (): void => {
    setProblem(null);
    setRemoving(false);
  };
  if (changing) return <AppForm app={app} onApp={onApp} onKeep={() => setChanging(false)} />;
  return (
    <>
      <dl className={s.facts}>
        <Fact name={t("today.microsoft.clientId")}>
          <code className={s.code}>{app.clientId}</code>
        </Fact>
        <Fact name={t("today.microsoft.tenantId")}>
          <code className={s.code}>{app.tenantId}</code>
        </Fact>
        <Fact name={t("today.microsoft.whoSignsIn")}>
          <Text size={200}>{whoSignsIn(app.audience ?? "organizations", t)}</Text>
        </Fact>
        {inUse !== null && (
          <Fact name={t("today.microsoft.certificateTitle")}>
            <Text size={200}>{t("today.microsoft.validUntil", { day: dayOf(inUse.notAfter) })}</Text>
            <code className={s.code}>{inUse.thumbprint}</code>
          </Fact>
        )}
      </dl>
      <Text size={200} className={s.muted}>
        {usedFor(app.uses, t)}
      </Text>
      {certificateIn(app, "waiting") === null && app.runsOutAt === null && <MakeAnother app={app} primary={false} onApp={onApp} />}
      <div className={s.row}>
        <Button ref={change} className={s.touch} onClick={() => setChanging(true)}>
          {t("today.microsoft.changeApp")}
        </Button>
        <Button ref={remove} className={s.touch} onClick={() => setRemoving(true)}>
          {t("today.microsoft.remove")}
        </Button>
      </div>
      {removing && (
        <AskAgain
          title={t("today.microsoft.removeTitle")}
          what={`${usedFor(app.uses, t)} ${t("today.microsoft.removeWhat")}`}
          go={t("today.microsoft.removeGo")}
          busy={busy}
          problem={problem}
          onGo={() => void run(async () => onApp(await microsoftApp.remove(app.version)))}
          onKeep={keep}
        />
      )}
    </>
  );
}

function InUse({ app, onApp }: { app: MicrosoftAppView; onApp: (a: MicrosoftAppView) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const id = useId();
  const [managing, setManaging] = useState(false);
  const inUse = certificateIn(app, "in_use");
  const waiting = certificateIn(app, "waiting");
  return (
    <div className={s.stack}>
      <div className={s.row}>
        <Text size={200} className={mergeClasses(s.grow, s.muted)}>
          {t("today.microsoft.inUse", { id: shortId(app.clientId ?? ""), who: whoSignsIn(app.audience ?? "organizations", t), day: dayOf(inUse?.notAfter ?? "") })}
        </Text>
        <Button size="small" className={s.touch} aria-expanded={managing} {...(managing ? { "aria-controls": id } : {})} aria-label={t(managing ? "today.microsoft.manageCloseAria" : "today.microsoft.manageAria")} onClick={() => setManaging((v) => !v)}>
          {t(managing ? "today.microsoft.manageClose" : "today.microsoft.manage")}
        </Button>
      </div>
      {app.runsOutAt !== null && waiting === null && (
        <>
          <MessageBar intent="warning" layout="multiline">
            <MessageBarBody>{t("today.microsoft.runsOut", { day: dayOf(app.runsOutAt) })}</MessageBarBody>
          </MessageBar>
          <MakeAnother app={app} primary onApp={onApp} />
        </>
      )}
      {waiting !== null && (
        <section className={s.inset} aria-label={t("today.microsoft.anotherCertificate")}>
          <Text weight="semibold">{t("today.microsoft.anotherCertificate")}</Text>
          <Text size={200}>{t("today.microsoft.anotherWaits")}</Text>
          <ToUpload app={app} c={waiting} onApp={onApp} />
        </section>
      )}
      {managing && (
        <section id={id} className={s.inset} aria-label={t("today.microsoft.manageAria")}>
          <Manage app={app} onApp={onApp} />
        </section>
      )}
    </div>
  );
}

// The app as whoever set Orbit Web up sees it. `moved`: something the person did on this page brought it to where it stands,
// so what is to be done next takes the keyboard.
export interface MicrosoftAppProps {
  app: MicrosoftAppView;
  moved: boolean;
  onApp: (a: MicrosoftAppView) => void;
}

export function MicrosoftApp(p: MicrosoftAppProps) {
  return p.app.state === "ready" ? <InUse app={p.app} onApp={p.onApp} /> : <Steps {...p} />;
}
