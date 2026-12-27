// EVENT SOURCES (0.8.2, Automation › Event sources): where the events automation reads come from -- a webhook an outside
// system signs with a secret Orbit Web made (a system of its own, a GitHub repository, an Azure DevOps project), or
// Orbit Web's own facts (a mission completed), or the mail arriving in one folder of a mailbox the account connected (an
// email source, fixed to that folder when it is made), or what others write in one conversation of a person's Teams account
// (0.9.0, fixed to it in the same way). A source says what it takes; a change of that is a new revision. Its secret
// is shown once, when it is made, and a new one may let the one it replaces verify a while longer, so the sender can be
// changed without losing an event. A source is paused (its events are kept, ignored) or retired for ever, never deleted.
// One source has a page of its own (#/office/automation/sources/<id>) with the events it sent, newest first: what each
// is, and whether anything came of it -- never what it said beyond the fields its rules read.
import {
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
  Select,
  Spinner,
  Text,
  Textarea,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Add16Regular, Copy16Regular, Edit16Regular } from "@fluentui/react-icons";
import {
  AUTOMATION_LIMITS,
  EVENT_SOURCE_KINDS,
  INCOMING_EVENT_STATES,
  OWN_EVENT_TYPES,
  checkCreateEventSource,
  checkUpdateEventSource,
  defaultSourceSettings,
  isWebhookKind,
  type EventSourceKind,
  type EventSourceState,
  type EventSourceView,
  type EventSourceWithSecret,
  type SourceMailboxView,
  type IgnoredReason,
  type IncomingEventPage,
  type IncomingEventState,
  type IncomingEventView,
  type ProjectedValue,
} from "@orbit-web/contracts";
import { useState } from "react";
import { ScheduleIcon } from "../../components/SectionIcons";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useStillAhead } from "../../hooks/useStillAhead";
import { useI18n, type MessageKey } from "../../i18n";
import { isStale } from "../../services/api";
import { ConversationPicker } from "../teams/Choices";
import { Listens, ListeningFacts } from "../teams/Listening";
import { useOfficeRead } from "./api";
import { automation } from "./automationApi";
import { PROVIDER_NAME } from "../settings/emailWords";
import { Confirm, Digest, LoadMore, Revisions, RevisionsToggle, StateBadge, withRecord, type Tone } from "./AutomationParts";
import { MailboxFolderPicker } from "./MailboxFolderPicker";
import { usePagedList } from "./pagedList";
import { AsOf, EmptyState, ProblemBar, problemOf, useOfficeStyles, when, type Problem } from "./parts";

export const KIND_KEYS: Record<EventSourceKind, MessageKey> = {
  generic_webhook: "office.source.kind.generic_webhook",
  github: "office.source.kind.github",
  azure_devops: "office.source.kind.azure_devops",
  internal: "office.source.kind.internal",
  email: "office.source.kind.email",
  microsoft_teams: "office.source.kind.microsoft_teams",
};

const STATE_KEYS: Record<EventSourceState, MessageKey> = { active: "office.source.state.active", paused: "office.source.state.paused", retired: "office.source.state.retired" };
const STATE_TONES: Record<EventSourceState, Tone> = { active: "success", paused: "warning", retired: "informative" };

export const EVENT_STATE_KEYS: Record<IncomingEventState, MessageKey> = { received: "office.event.state.received", evaluated: "office.event.state.evaluated", ignored: "office.event.state.ignored" };
const EVENT_STATE_TONES: Record<IncomingEventState, Tone> = { received: "warning", evaluated: "success", ignored: "subtle" };
export const IGNORED_KEYS: Record<IgnoredReason, MessageKey> = {
  too_large: "office.event.ignored.too_large",
  source_paused: "office.event.ignored.source_paused",
  unparseable: "office.event.ignored.unparseable",
  too_deep: "office.event.ignored.too_deep",
  own_mail: "office.event.ignored.own_mail",
  auto_reply: "office.event.ignored.auto_reply",
};
// The event types a source takes that no outside system sends, as a person reads them.
const OWN_TYPE_KEYS: Readonly<Record<string, MessageKey>> = {
  MissionCompleted: "office.source.internal.MissionCompleted",
  ReviewWaiting: "office.source.internal.ReviewWaiting",
  MailReceived: "office.source.email.MailReceived",
  TeamsMessageReceived: "office.source.teams.TeamsMessageReceived",
};
const ownTypeKey = (type: string): MessageKey => OWN_TYPE_KEYS[type] ?? "office.source.internal.other";

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0 },
  secret: { fontFamily: tokens.fontFamilyMonospace },
  address: { fontFamily: tokens.fontFamilyMonospace, overflowWrap: "anywhere" },
  problems: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
  fields: { marginTop: 0, marginBottom: 0, paddingLeft: "18px", overflowWrap: "anywhere" },
});

// A webhook's address as this page reaches Orbit Web: what a sender is given, when it reaches Orbit Web the same way.
export const hookAddress = (hookPath: string): string => `${typeof window === "undefined" ? "" : window.location.origin}${hookPath}`;

const kb = (bytes: number): string => String(Math.round(bytes / 1024));

// ---- how a sender is set up -------------------------------------------------------------------------------------------

const HOW: Record<Exclude<EventSourceKind, "internal" | "email" | "microsoft_teams">, MessageKey> = { generic_webhook: "office.source.how.generic_webhook", github: "office.source.how.github", azure_devops: "office.source.how.azure_devops" };

function HowToSend({ source }: { source: EventSourceView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  if (source.kind === "email") return <Text size={200}>{source.mailbox === null ? t("office.source.how.emailNone") : t("office.source.how.email", { folder: source.mailbox.folderName, mailbox: source.mailbox.mailbox })}</Text>;
  if (source.kind === "microsoft_teams") return <Listens c={source.conversation} />;
  if (source.kind === "internal" || source.hookPath === null) return <Text size={200}>{t("office.source.how.internal")}</Text>;
  return (
    <div className={o.stack}>
      <Text size={200} className={s.address}>
        {hookAddress(source.hookPath)}
      </Text>
      <Text size={200}>{t(HOW[source.kind], { tolerance: source.settings.toleranceSeconds })}</Text>
      <Text size={200} className={o.muted}>
        {t("office.source.how.reach", { path: source.hookPath })}
      </Text>
    </div>
  );
}

// The one moment a secret is on the page. Closing drops it: nothing here can show it again.
function SecretDialog({ made, onClose }: { made: EventSourceWithSecret; onClose: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [copy, setCopy] = useState<"idle" | "copied" | "unavailable">("idle");
  const secret = made.secret ?? "";
  const copySecret = () => {
    const clipboard = typeof navigator === "undefined" ? undefined : (navigator.clipboard as Clipboard | undefined);
    if (clipboard === undefined) return setCopy("unavailable");
    void clipboard.writeText(secret).then(
      () => setCopy("copied"),
      () => setCopy("unavailable"),
    );
  };
  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className="orbit-touch">
        <DialogBody>
          <DialogTitle>{t("office.source.secret.title", { name: made.source.name })}</DialogTitle>
          <DialogContent>
            <div className={o.form}>
              <MessageBar intent="warning">
                <MessageBarBody>{t("office.source.secret.body")}</MessageBarBody>
              </MessageBar>
              <Input className={s.secret} readOnly value={secret} aria-label={t("office.source.secret.aria")} onFocus={(e) => e.currentTarget.select()} />
              {copy === "unavailable" && (
                <MessageBar intent="info">
                  <MessageBarBody>{t("office.source.secret.copyUnavailable")}</MessageBarBody>
                </MessageBar>
              )}
              <HowToSend source={made.source} />
            </div>
          </DialogContent>
          <DialogActions>
            <Button icon={<Copy16Regular />} onClick={copySecret}>
              {copy === "copied" ? t("office.source.secret.copied") : t("office.source.secret.copy")}
            </Button>
            <Button appearance="primary" onClick={onClose}>
              {t("office.source.secret.done")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// ---- a source, as a card says it ---------------------------------------------------------------------------------------

// How Orbit Web's sync of an email source's folder stands: read through when, failing since when and why, places lost,
// and mail passed over (its provider would not give it, or kept failing to) with why the last one was.
function syncLine(m: SourceMailboxView, t: ReturnType<typeof useI18n>["t"]): string {
  const read = m.lastSyncedAt === null ? t("office.source.mailbox.notReadYet") : t("office.source.mailbox.readThrough", { when: when(m.lastSyncedAt) });
  const failing = m.failures > 0 ? ` ${t("office.source.mailbox.failing", { n: m.failures, error: m.lastError ?? "—" })}` : "";
  const resyncs = m.resyncs > 0 ? ` ${t("office.source.mailbox.resyncs", { n: m.resyncs })}` : "";
  const passed = m.passedOver > 0 ? ` ${t("office.source.mailbox.passedOver", { n: m.passedOver, why: m.lastPassedOver ?? "—" })}` : "";
  return `${read}${failing}${resyncs}${passed}`;
}

const MAILBOX_STANDING: Readonly<Record<SourceMailboxView["connectionState"], MessageKey | null>> = {
  connected: null,
  reauth_required: "office.source.mailbox.reauth",
  disconnected: "office.source.mailbox.disconnected",
};

function MailboxFacts({ m }: { m: SourceMailboxView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const standing = MAILBOX_STANDING[m.connectionState];
  return (
    <>
      <dt className={o.dt}>{t("office.source.facts.mailbox")}</dt>
      <dd className={o.dd}>
        {t("office.source.mailbox.watches", { folder: m.folderName, mailbox: m.mailbox, provider: t(PROVIDER_NAME[m.provider]) })}
        {standing !== null && (
          <>
            {" "}
            <Text weight="semibold">{t(standing)}</Text>
          </>
        )}
      </dd>
      <dt className={o.dt}>{t("office.source.facts.sync")}</dt>
      <dd className={o.dd}>{syncLine(m, t)}</dd>
    </>
  );
}

function SourceFacts({ source }: { source: EventSourceView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const st = source.settings;
  const webhook = isWebhookKind(source.kind);
  // The secret a newer one replaced verifies until then, and not after: a page left open stops saying it does.
  const previousHolds = useStillAhead(source.previousSecretUntil);
  return (
    <dl className={o.dl}>
      {source.description !== "" && (
        <>
          <dt className={o.dt}>{t("office.source.facts.description")}</dt>
          <dd className={o.dd}>{source.description}</dd>
        </>
      )}
      <dt className={o.dt}>{t("office.source.facts.takes")}</dt>
      <dd className={o.dd}>
        {webhook
          ? source.kind === "generic_webhook"
            ? t("office.source.takesGeneric", { kb: kb(st.maxBodyBytes), tolerance: st.toleranceSeconds, matches: st.matchesPerEvent })
            : t("office.source.takesWebhook", { kb: kb(st.maxBodyBytes), matches: st.matchesPerEvent })
          : t("office.source.takesInternal", { types: st.eventTypes.map((x) => t(ownTypeKey(x))).join(", "), matches: st.matchesPerEvent })}
      </dd>
      {source.mailbox !== null && <MailboxFacts m={source.mailbox} />}
      {source.conversation !== null && <ListeningFacts c={source.conversation} />}
      {webhook && (
        <>
          <dt className={o.dt}>{t("office.source.facts.secret")}</dt>
          <dd className={o.dd}>
            {t("office.source.secretSet", { when: when(source.secretSetAt) })}
            {previousHolds && source.previousSecretUntil !== null && ` ${t("office.source.previousUntil", { when: when(source.previousSecretUntil) })}`}
          </dd>
        </>
      )}
      <dt className={o.dt}>{t("office.source.facts.events")}</dt>
      <dd className={o.dd}>
        {t("office.source.eventsLine", { n: source.eventsLastDay, ignored: source.ignoredLastDay, last: source.lastEventAt === null ? t("office.source.never") : when(source.lastEventAt) })}
      </dd>
    </dl>
  );
}

function SourceCard({ source, onChanged, onReload, own = false }: { source: EventSourceView; onChanged: (s: EventSourceView) => void; onReload: () => void; own?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [mode, setMode] = useState<"view" | "edit" | "retire" | "rotate">("view");
  const [keepHours, setKeepHours] = useState("24");
  const [made, setMade] = useState<EventSourceWithSecret | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      setMode("view");
    } catch (err) {
      setProblem(problemOf(err, t("office.source.stale")));
      if (isStale(err)) onReload();
    } finally {
      setBusy(false);
    }
  };
  const setState = (state: EventSourceState) => act(async () => onChanged(await automation.updateSource(source, { state })));
  const hours = Number(keepHours);
  const hoursOk = keepHours.trim() !== "" && Number.isInteger(hours) && hours >= 0 && hours <= AUTOMATION_LIMITS.keepPreviousHoursMax;
  const rotate = () =>
    act(async () => {
      const next = await automation.rotateSecret(source.id, hours);
      onChanged(next.source);
      setMade(next);
    });
  if (mode === "edit")
    return (
      <SourceForm
        initial={source}
        onSaved={(saved) => {
          onChanged(saved.source);
          setMode("view");
        }}
        onCancel={() => setMode("view")}
      />
    );
  const retired = source.state === "retired";
  return (
    <li className={o.item} aria-label={source.name}>
      <div className={s.head}>
        <div className={s.grow}>
          {own ? (
            <Text weight="semibold">{source.name}</Text>
          ) : (
            <Link href={officeHref("automation", "sources", source.id)}>
              <Text weight="semibold">{source.name}</Text>
            </Link>
          )}{" "}
          <Text size={200} className={o.muted}>
            {t(KIND_KEYS[source.kind])} · {t("office.automation.revision", { n: source.revision })}
          </Text>
        </div>
        <StateBadge tone={STATE_TONES[source.state]}>{t(STATE_KEYS[source.state])}</StateBadge>
        {!retired && (
          <>
            <Button size="small" className={o.touch} icon={<Edit16Regular />} disabled={busy} onClick={() => setMode("edit")}>
              {t("office.automation.edit")}
            </Button>
            {source.state === "active" ? (
              <Button size="small" className={o.touch} disabled={busy} onClick={() => void setState("paused")}>
                {t("office.source.pause")}
              </Button>
            ) : (
              <Button size="small" className={o.touch} disabled={busy} onClick={() => void setState("active")}>
                {t("office.source.resume")}
              </Button>
            )}
            {isWebhookKind(source.kind) && (
              <Button size="small" className={o.touch} disabled={busy} onClick={() => setMode("rotate")}>
                {t("office.source.rotate")}
              </Button>
            )}
            <Button size="small" className={o.touch} disabled={busy} onClick={() => setMode("retire")}>
              {t("office.source.retire")}
            </Button>
          </>
        )}
      </div>
      {mode === "retire" && (
        <Confirm
          title={t("office.source.retireTitle", { name: source.name })}
          body={t("office.source.retireBody")}
          confirm={t("office.source.retireConfirm", { name: source.name })}
          busy={busy}
          onConfirm={() => void setState("retired")}
          onCancel={() => setMode("view")}
        />
      )}
      {mode === "rotate" && (
        <section className={o.form} aria-label={t("office.source.rotateTitle", { name: source.name })}>
          <Text weight="semibold">{t("office.source.rotateTitle", { name: source.name })}</Text>
          <Text size={200}>{t("office.source.rotateBody")}</Text>
          <Field label={t("office.source.keepHours")} hint={t("office.source.keepHoursHint", { max: AUTOMATION_LIMITS.keepPreviousHoursMax })} validationMessage={hoursOk ? undefined : t("office.source.keepHoursInvalid", { max: AUTOMATION_LIMITS.keepPreviousHoursMax })}>
            <Input inputMode="numeric" value={keepHours} onChange={(_, v) => setKeepHours(v.value)} />
          </Field>
          <div className={o.row}>
            <Button appearance="primary" className={o.touch} disabled={busy || !hoursOk} onClick={() => void rotate()}>
              {t("office.source.rotateConfirm")}
            </Button>
            <Button className={o.touch} disabled={busy} onClick={() => setMode("view")}>
              {t("office.automation.cancel")}
            </Button>
          </div>
        </section>
      )}
      <ProblemBar problem={problem} />
      <SourceFacts source={source} />
      {!retired && <HowToSend source={source} />}
      <RevisionsToggle>
        <Revisions
          load={(signal) => automation.sourceRevisions(source.id, signal)}
          recordId={source.id}
          version={source.version}
          name={source.name}
          what={(r) =>
            isWebhookKind(source.kind)
              ? t("office.source.revisionWebhook", { kb: kb(r.settings.maxBodyBytes), tolerance: r.settings.toleranceSeconds, matches: r.settings.matchesPerEvent })
              : t("office.source.revisionInternal", { types: r.settings.eventTypes.join(", "), matches: r.settings.matchesPerEvent })
          }
        />
      </RevisionsToggle>
      {made !== null && <SecretDialog made={made} onClose={() => setMade(null)} />}
    </li>
  );
}

// ---- the form (a new source, or a change of one) ----------------------------------------------------------------------

interface SourceDraft {
  name: string;
  description: string;
  kind: EventSourceKind;
  maxKb: string;
  // The largest event the source takes as it is kept, in bytes: sent as it is while the field above still says it (a size
  // set through the API need not be whole kilobytes).
  bytes: number;
  tolerance: string;
  matches: string;
  eventTypes: string[];
  // An email source's: the mailbox connection and the folder (Microsoft) or label (Gmail) it watches; a Teams source's: the
  // account's connection and the conversation it listens to -- chosen when it is made, fixed afterwards.
  connectionId: string;
  folderId: string;
  conversation: string;
}

function draftOf(s: EventSourceView | null): SourceDraft {
  const kind = s?.kind ?? "generic_webhook";
  const st = s?.settings ?? defaultSourceSettings(kind);
  return {
    name: s?.name ?? "",
    description: s?.description ?? "",
    kind,
    maxKb: kb(st.maxBodyBytes),
    bytes: st.maxBodyBytes,
    tolerance: String(st.toleranceSeconds),
    matches: String(st.matchesPerEvent),
    eventTypes: [...st.eventTypes],
    connectionId: s?.mailbox?.connectionId ?? s?.conversation?.connectionId ?? "",
    folderId: s?.mailbox?.folderId ?? "",
    conversation: s?.conversation?.key ?? "",
  };
}

const intOf = (v: string): number => (v.trim() === "" ? Number.NaN : Number(v.trim()));

// What a new source reads, where a person chooses that.
function readsOf(d: SourceDraft): Record<string, unknown> {
  if (d.kind === "email") return { mailbox: { connectionId: d.connectionId, folderId: d.folderId } };
  return d.kind === "microsoft_teams" ? { conversation: { connectionId: d.connectionId, key: d.conversation } } : {};
}

function settingsOf(d: SourceDraft): Record<string, unknown> {
  const maxBodyBytes = d.maxKb.trim() === kb(d.bytes) ? d.bytes : intOf(d.maxKb) * 1024;
  return { maxBodyBytes, toleranceSeconds: intOf(d.tolerance), matchesPerEvent: intOf(d.matches), eventTypes: OWN_EVENT_TYPES[d.kind] === undefined ? [] : d.eventTypes };
}

function SourceForm({ initial, onSaved, onCancel }: { initial: EventSourceView | null; onSaved: (made: EventSourceWithSecret) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [base, setBase] = useState(initial);
  const [d, setD] = useState<SourceDraft>(() => draftOf(initial));
  const [problems, setProblems] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<SourceDraft>) => setD((now) => ({ ...now, ...patch }));
  const L = AUTOMATION_LIMITS;
  const save = async () => {
    const body = base === null ? { name: d.name.trim(), description: d.description.trim(), kind: d.kind, settings: settingsOf(d), ...readsOf(d) } : { name: d.name.trim(), description: d.description.trim(), settings: settingsOf(d) };
    // Held to the rules the API holds it to before it is sent.
    const checked = base === null ? checkCreateEventSource(body) : checkUpdateEventSource(body, base.kind);
    setProblems(checked.ok ? [] : checked.errors);
    if (!checked.ok) return;
    setBusy(true);
    setProblem(null);
    setStale(false);
    try {
      onSaved(base === null ? await automation.createSource(checked.value as Parameters<typeof automation.createSource>[0]) : { source: await automation.updateSource(base, checked.value), secret: null });
    } catch (err) {
      if (base !== null && isStale(err)) {
        try {
          const now = await automation.source(base.id);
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
  const title = base === null ? t("office.source.form.createTitle") : t("office.source.form.editTitle", { name: base.name });
  const webhook = isWebhookKind(d.kind);
  // A new source that reads for the account is made only once it is chosen what.
  const unchosen = base === null && ((d.kind === "email" && d.folderId === "") || (d.kind === "microsoft_teams" && d.conversation === ""));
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
            <MessageBarBody>{t("office.source.stale")}</MessageBarBody>
          </MessageBar>
        )}
        <div className={o.formGrid}>
          <Field label={t("office.source.form.name")} required>
            <Input value={d.name} maxLength={L.nameLength} onChange={(_, v) => set({ name: v.value })} />
          </Field>
          <Field label={t("office.source.form.kind")} hint={base === null ? t("office.source.form.kindHint") : t("office.source.form.kindFixed")}>
            <Select value={d.kind} disabled={base !== null} onChange={(_, v) => setD((now) => ({ ...draftOf(null), name: now.name, description: now.description, kind: v.value as EventSourceKind, eventTypes: defaultSourceSettings(v.value as EventSourceKind).eventTypes }))}>
              {(base === null ? EVENT_SOURCE_KINDS : [d.kind]).map((k) => (
                <option key={k} value={k}>
                  {t(KIND_KEYS[k])}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={t("office.source.form.description")}>
          <Textarea value={d.description} resize="vertical" maxLength={L.descriptionLength} onChange={(_, v) => set({ description: v.value })} />
        </Field>
        {d.kind === "email" &&
          (base === null ? (
            <MailboxFolderPicker connectionId={d.connectionId} folderId={d.folderId} onChange={(connectionId, folderId) => set({ connectionId, folderId })} />
          ) : (
            <Text size={200} className={o.muted}>
              {base.mailbox === null ? t("office.source.how.emailNone") : t("office.source.mailbox.fixed", { folder: base.mailbox.folderName, mailbox: base.mailbox.mailbox })}
            </Text>
          ))}
        {d.kind === "microsoft_teams" &&
          (base === null ? (
            <ConversationPicker connectionId={d.connectionId} chosen={d.conversation} onChange={(connectionId, conversation) => set({ connectionId, conversation })} />
          ) : (
            <Text size={200} className={o.muted}>
              {base.conversation === null ? t("teams.source.nothing") : t("teams.source.fixed", { name: base.conversation.name, account: base.conversation.account })}
            </Text>
          ))}
        <div className={o.formGrid}>
          {webhook && (
            <Field label={t("office.source.form.maxKb")} hint={t("office.source.form.maxKbHint", { min: L.maxBodyBytesMin / 1024, max: L.maxBodyBytesMax / 1024 })}>
              <Input inputMode="numeric" value={d.maxKb} onChange={(_, v) => set({ maxKb: v.value })} />
            </Field>
          )}
          {d.kind === "generic_webhook" && (
            <Field label={t("office.source.form.tolerance")} hint={t("office.source.form.toleranceHint", { min: L.toleranceSecondsMin, max: L.toleranceSecondsMax })}>
              <Input inputMode="numeric" value={d.tolerance} onChange={(_, v) => set({ tolerance: v.value })} />
            </Field>
          )}
          <Field label={t("office.source.form.matches")} hint={t("office.source.form.matchesHint", { max: L.matchesPerEventMax })}>
            <Input inputMode="numeric" value={d.matches} onChange={(_, v) => set({ matches: v.value })} />
          </Field>
        </div>
        {OWN_EVENT_TYPES[d.kind] !== undefined && (
          <div role="group" aria-label={t("office.source.form.eventTypes")} className={o.stack}>
            <Text weight="semibold" size={200}>
              {t("office.source.form.eventTypes")}
            </Text>
            {(OWN_EVENT_TYPES[d.kind] ?? []).map((type) => (
              <Checkbox
                key={type}
                checked={d.eventTypes.includes(type)}
                label={t(ownTypeKey(type))}
                onChange={(_, v) => set({ eventTypes: v.checked === true ? [...d.eventTypes, type] : d.eventTypes.filter((x) => x !== type) })}
              />
            ))}
          </div>
        )}
        {base === null && webhook && (
          <Text size={200} className={o.muted}>
            {t("office.source.form.secretNote")}
          </Text>
        )}
        {base !== null && (
          <Text size={200} className={o.muted}>
            {t("office.source.form.revisionNote")}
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
        <div className={o.row}>
          <Button type="submit" appearance="primary" className={o.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy || d.name.trim() === "" || unchosen}>
            {base === null ? t("office.source.form.create") : t("office.automation.save")}
          </Button>
          <Button className={o.touch} disabled={busy} onClick={onCancel}>
            {t("office.automation.cancel")}
          </Button>
        </div>
      </form>
    </section>
  );
}

// ---- the events a source sent -------------------------------------------------------------------------------------------

const valueText = (v: ProjectedValue | null): string => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));

// What one event's fields say, as its rules read them -- read when asked for, one event at a time.
function EventFields({ eventId }: { eventId: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const one = useResource<IncomingEventView>((signal) => automation.event(eventId, signal), [eventId]);
  if (one.data === null) return one.error !== null ? <ProblemBar problem={{ text: one.error, stale: false }} /> : <Spinner size="tiny" label={t("office.event.readingFields")} />;
  const fields = Object.entries(one.data.projection ?? {});
  if (one.data.projection === null) return <Text size={200}>{t("office.event.noFields")}</Text>;
  if (fields.length === 0) return <Text size={200}>{t("office.event.emptyFields")}</Text>;
  return (
    <ul className={s.fields} aria-label={t("office.event.fieldsAria", { id: one.data.externalEventId })}>
      {fields.map(([k, v]) => (
        <li key={k}>
          <Text size={200} className={o.mono}>
            {k}
          </Text>{" "}
          <Text size={200}>{valueText(v)}</Text>
        </li>
      ))}
    </ul>
  );
}

function EventRow({ e }: { e: IncomingEventView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [open, setOpen] = useState(false);
  return (
    <li className={o.item} aria-label={t("office.event.aria", { type: e.eventType, id: e.externalEventId })}>
      <div className={s.head}>
        <div className={s.grow}>
          <Text weight="semibold">{e.eventType}</Text>{" "}
          <Text size={200} className={o.mono}>
            {e.externalEventId}
          </Text>
        </div>
        <StateBadge tone={EVENT_STATE_TONES[e.state]}>{t(EVENT_STATE_KEYS[e.state])}</StateBadge>
      </div>
      <Text size={200}>
        {t("office.event.line", { received: when(e.receivedAt), size: e.payloadBytes, depth: e.causalDepth })}
        {e.state === "ignored" && e.ignoredReason !== null && ` ${t("office.event.ignoredBecause", { reason: t(IGNORED_KEYS[e.ignoredReason]) })}`}
        {e.state === "evaluated" && ` ${t("office.event.matched", { n: e.matched })}`}
      </Text>
      <Text size={200} className={o.muted}>
        {t("office.event.digest")} <Digest value={e.payloadDigest} />
        {e.correlationId !== null && ` · ${t("office.event.correlation", { id: e.correlationId })}`}
      </Text>
      <div className={o.row}>
        <Button size="small" appearance="subtle" className={o.touch} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t("office.event.hideFields") : t("office.event.fields")}
        </Button>
        {e.state === "evaluated" && e.matched > 0 && <Link href={officeHref("automation", "history", null, { event: e.id })}>{t("office.event.whatCameOfIt")}</Link>}
      </div>
      {open && <EventFields eventId={e.id} />}
    </li>
  );
}

// One state's events, a page at a time: the pages loaded are read again whenever the first is.
function Events({ first, sourceId, state }: { first: IncomingEventPage; sourceId: string; state: IncomingEventState | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: IncomingEventPage) => p.items,
    cursorOf: (p: IncomingEventPage) => p.nextCursor,
    fetchPage: (cursor, signal) => automation.events({ sourceId, state, cursor }, signal),
    idOf: (e: IncomingEventView) => e.id,
  });
  return (
    <>
      {paged.items.length === 0 ? (
        <Text size={200}>{state === null ? t("office.event.none") : t("office.event.noneInState")}</Text>
      ) : (
        <ul className={o.list} aria-label={t("office.event.listAria")}>
          {paged.items.map((e) => (
            <EventRow key={e.id} e={e} />
          ))}
        </ul>
      )}
      <LoadMore paged={paged} label={t("office.event.more")} />
    </>
  );
}

function SourceEvents({ sourceId }: { sourceId: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [state, setState] = useState<IncomingEventState | "">("");
  // Another state is another list: nothing of the one before is shown meanwhile, nor kept for when it comes back.
  const first = useOfficeRead<IncomingEventPage>((signal) => automation.events({ sourceId, state: state === "" ? null : state }, signal), [sourceId, state], ["automation"], null, { keepPrevious: false });
  return (
    <section className={o.stack} aria-label={t("office.event.title")}>
      <div className={o.between}>
        <Text weight="semibold">{t("office.event.title")}</Text>
        <Field label={t("office.event.filter")}>
          <Select value={state} onChange={(_, v) => setState(v.value as IncomingEventState | "")}>
            <option value="">{t("office.event.filterAll")}</option>
            {INCOMING_EVENT_STATES.map((x) => (
              <option key={x} value={x}>
                {t(EVENT_STATE_KEYS[x])}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Text size={200} className={o.muted}>
        {t("office.event.intro")}
      </Text>
      {first.data === null ? (
        first.error !== null ? (
          <ProblemBar problem={{ text: first.error, stale: false }} />
        ) : (
          <Spinner label={t("office.event.reading")} />
        )
      ) : (
        <Events key={state} first={first.data} sourceId={sourceId} state={state === "" ? null : state} />
      )}
    </section>
  );
}

// ---- the pages ------------------------------------------------------------------------------------------------------------

function OneSource({ id }: { id: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const one = useOfficeRead<EventSourceView>((signal) => automation.source(id, signal), [id], ["automation"]);
  const all = <Link href={officeHref("automation", "sources")}>{t("office.source.allLink")}</Link>;
  if (one.data === null)
    return one.error !== null ? (
      <div className={o.stack}>
        <ProblemBar problem={{ text: one.errorCode === "not_found" ? t("office.source.notFound") : one.error, stale: false }} />
        <div>{all}</div>
      </div>
    ) : (
      <Spinner label={t("office.source.reading")} />
    );
  return (
    <div className={o.stack}>
      <div className={o.between}>
        {all}
        <AsOf at={one.loadedAt} refreshError={one.refreshError} />
      </div>
      <ul className={o.list}>
        <SourceCard source={one.data} own onChanged={one.set} onReload={() => void one.reload()} />
      </ul>
      <SourceEvents sourceId={id} />
    </div>
  );
}

function AllSources() {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = useOfficeRead<EventSourceView[]>((signal) => automation.sources(signal), [], ["automation"]);
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<EventSourceWithSecret | null>(null);
  const replace = (src: EventSourceView) => list.set(withRecord(list.data ?? [], src));
  return (
    <>
      <div className={o.between}>
        <AsOf at={list.loadedAt} refreshError={list.refreshError} />
        {!creating && (
          <Button className={o.touch} appearance="primary" icon={<Add16Regular />} onClick={() => setCreating(true)}>
            {t("office.source.new")}
          </Button>
        )}
      </div>
      {creating && (
        <SourceForm
          initial={null}
          onSaved={(next) => {
            replace(next.source);
            setCreating(false);
            if (next.secret !== null) setMade(next);
          }}
          onCancel={() => setCreating(false)}
        />
      )}
      {list.data === null ? (
        list.error !== null ? (
          <ProblemBar problem={{ text: list.error, stale: false }} />
        ) : (
          <Spinner label={t("office.source.readingAll")} />
        )
      ) : list.data.length === 0 ? (
        !creating && <EmptyState icon={<ScheduleIcon size={22} />} tone="teal" title={t("office.source.emptyTitle")} body={t("office.source.emptyBody")} />
      ) : (
        <ul className={o.list} aria-label={t("office.source.listAria")}>
          {list.data.map((src) => (
            <SourceCard key={src.id} source={src} onChanged={replace} onReload={() => void list.reload()} />
          ))}
        </ul>
      )}
      {made !== null && <SecretDialog made={made} onClose={() => setMade(null)} />}
    </>
  );
}

export function SourcesPage({ id }: { id: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <div className={o.page}>
      <Text size={200} className={o.muted}>
        {t("office.source.intro")}
      </Text>
      {id !== null ? <OneSource key={id} id={id} /> : <AllSources />}
    </div>
  );
}
