// DESTINATIONS (0.8.2, Automation › Destinations): where a mission's accepted result is delivered outside the office --
// people of the account, into their Needs me; a webhook Orbit Web signs and posts a summary of the result to; or a mail
// from one of the account's connected mailboxes that may send, to the addresses the destination names. A template names
// the destinations its missions' results go to. Where a destination delivers is kept as revisions that never change: a
// delivery names the revision it was decided for, and one decided for an earlier revision is not sent where the
// destination delivers now (it fails, saying so, and a person may send it again). A webhook's address is kept sealed and
// shown only by its origin; its signing secret is shown once, when Orbit Web makes it -- or a person gives the
// receiver's own, which is never shown back. A destination is turned off (what would go through it fails, saying why) or
// retired for ever, never deleted. One destination has a page of its own (#/office/automation/destinations/<id>) with
// the deliveries made through it, newest first, and a person's word on each.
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
  DELIVERY_LIMITS,
  DELIVERY_STATES,
  DESTINATION_KINDS,
  checkCreateDestination,
  checkUpdateDestination,
  isGivenSecret,
  type DeliveryPage,
  type DeliveryState,
  type DeliveryView,
  type DestinationKind,
  type DestinationSettingsView,
  type DestinationView,
  type DestinationWithSecret,
  type EmailConnectionState,
} from "@orbit-web/contracts";
import { useState } from "react";
import { ScheduleIcon } from "../../components/SectionIcons";
import { officeHref, settingsHref } from "../../hooks/useHashRoute";
import { useStillAhead } from "../../hooks/useStillAhead";
import { useI18n, type MessageKey } from "../../i18n";
import { isStale } from "../../services/api";
import { email } from "../settings/emailApi";
import { PROVIDER_NAME } from "../settings/emailWords";
import { office, useOfficeRead } from "./api";
import { automation } from "./automationApi";
import { Confirm, LoadMore, Revisions, RevisionsToggle, StateBadge, useAnswered, withRecord } from "./AutomationParts";
import { DeliveryCard } from "./DeliveryCard";
import { DELIVERY_STATE_KEYS, DESTINATION_KIND_KEYS, DESTINATION_STATE_KEYS, DESTINATION_STATE_TONES } from "./deliveryWords";
import { usePagedList } from "./pagedList";
import { AsOf, EmptyState, ProblemBar, problemOf, useOfficeStyles, when, type Problem } from "./parts";

type T = ReturnType<typeof useI18n>["t"];

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0 },
  secret: { fontFamily: tokens.fontFamilyMonospace },
  problems: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
});

// Where a destination delivers, in a sentence: a webhook only by its origin, for the rest of its address is sealed.
export function whereText(st: DestinationSettingsView, t: T): string {
  if (st.kind === "inbox") return t("office.destination.to.inbox", { addresses: st.addresses.join(", ") });
  if (st.kind === "webhook") return t(st.private ? "office.destination.to.webhookPrivate" : "office.destination.to.webhook", { origin: st.origin });
  return t("office.destination.to.email", { mailbox: st.mailbox ?? t("office.destination.mailbox.unknown"), recipients: st.recipients.join(", ") });
}

// An email destination's mailbox as it stands now: what goes through it fails until it can send again.
const MAILBOX_STANDING: Record<EmailConnectionState, MessageKey | null> = {
  connected: null,
  reauth_required: "office.destination.mailbox.reauth",
  disconnected: "office.destination.mailbox.disconnected",
};
const mailboxStanding = (st: DestinationSettingsView): MessageKey | null => (st.kind !== "email" ? null : st.connectionState === null ? "office.destination.mailbox.gone" : MAILBOX_STANDING[st.connectionState]);

// The one moment a secret Orbit Web made is on the page. Closing drops it: nothing here can show it again.
function SecretDialog({ made, onClose }: { made: DestinationWithSecret; onClose: () => void }) {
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
          <DialogTitle>{t("office.destination.secret.title", { name: made.destination.name })}</DialogTitle>
          <DialogContent>
            <div className={o.form}>
              <MessageBar intent="warning">
                <MessageBarBody>{t("office.destination.secret.body")}</MessageBarBody>
              </MessageBar>
              <Input className={s.secret} readOnly value={secret} aria-label={t("office.destination.secret.aria")} onFocus={(e) => e.currentTarget.select()} />
              {copy === "unavailable" && (
                <MessageBar intent="info">
                  <MessageBarBody>{t("office.destination.secret.copyUnavailable")}</MessageBarBody>
                </MessageBar>
              )}
              <Text size={200}>{t("office.destination.secret.how")}</Text>
            </div>
          </DialogContent>
          <DialogActions>
            <Button icon={<Copy16Regular />} onClick={copySecret}>
              {copy === "copied" ? t("office.destination.secret.copied") : t("office.destination.secret.copy")}
            </Button>
            <Button appearance="primary" onClick={onClose}>
              {t("office.destination.secret.done")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// A secret a person gives instead of the one Orbit Web would make: the receiver's own (another Orbit Web's event source
// gives its orbwh_ one). Never shown back.
function GivenSecret({ on, value, onOn, onValue }: { on: boolean; value: string; onOn: (on: boolean) => void; onValue: (v: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const L = DELIVERY_LIMITS;
  return (
    <>
      <Checkbox checked={on} label={t("office.destination.given.use")} onChange={(_, v) => onOn(v.checked === true)} />
      {on && (
        <Field
          label={t("office.destination.given.label")}
          hint={t("office.destination.given.hint", { min: L.secretMinLength, max: L.secretMaxLength })}
          validationMessage={value === "" || isGivenSecret(value) ? undefined : t("office.destination.given.invalid", { min: L.secretMinLength, max: L.secretMaxLength })}
        >
          <Input type="password" autoComplete="off" className={s.secret} value={value} onChange={(_, v) => onValue(v.value)} />
        </Field>
      )}
    </>
  );
}

// ---- a destination, as a card says it --------------------------------------------------------------------------------

function DestinationFacts({ d }: { d: DestinationView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  // The secret a newer one replaced signs beside it until then, and not after: a page left open stops saying it does.
  const previousHolds = useStillAhead(d.previousSecretUntil);
  const standing = mailboxStanding(d.settings);
  return (
    <dl className={o.dl}>
      {d.description !== "" && (
        <>
          <dt className={o.dt}>{t("office.destination.facts.description")}</dt>
          <dd className={o.dd}>{d.description}</dd>
        </>
      )}
      <dt className={o.dt}>{t("office.destination.facts.delivers")}</dt>
      <dd className={o.dd}>
        {whereText(d.settings, t)}
        {standing !== null && (
          <>
            {" "}
            <Text weight="semibold">{t(standing)}</Text>
          </>
        )}
      </dd>
      {d.kind === "webhook" && d.secretSetAt !== null && (
        <>
          <dt className={o.dt}>{t("office.destination.facts.secret")}</dt>
          <dd className={o.dd}>
            {t("office.destination.secretSet", { when: when(d.secretSetAt) })}
            {previousHolds && d.previousSecretUntil !== null && ` ${t("office.destination.previousUntil", { when: when(d.previousSecretUntil) })}`}
          </dd>
        </>
      )}
    </dl>
  );
}

function RotateSecret({ d, busy, onRotate, onCancel }: { d: DestinationView; busy: boolean; onRotate: (keepPreviousHours: number, secret: string | null) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [keepHours, setKeepHours] = useState("24");
  const [given, setGiven] = useState(false);
  const [secret, setSecret] = useState("");
  const max = DELIVERY_LIMITS.keepPreviousHoursMax;
  const hours = Number(keepHours);
  const hoursOk = keepHours.trim() !== "" && Number.isInteger(hours) && hours >= 0 && hours <= max;
  const secretOk = !given || isGivenSecret(secret);
  return (
    <section className={o.form} aria-label={t("office.destination.rotateTitle", { name: d.name })}>
      <Text weight="semibold">{t("office.destination.rotateTitle", { name: d.name })}</Text>
      <Text size={200}>{t("office.destination.rotateBody")}</Text>
      <Field label={t("office.destination.keepHours")} hint={t("office.destination.keepHoursHint", { max })} validationMessage={hoursOk ? undefined : t("office.destination.keepHoursInvalid", { max })}>
        <Input inputMode="numeric" value={keepHours} onChange={(_, v) => setKeepHours(v.value)} />
      </Field>
      <GivenSecret on={given} value={secret} onOn={setGiven} onValue={setSecret} />
      <div className={o.row}>
        <Button appearance="primary" className={o.touch} disabled={busy || !hoursOk || !secretOk} onClick={() => onRotate(hours, given ? secret : null)}>
          {t("office.destination.rotateConfirm")}
        </Button>
        <Button className={o.touch} disabled={busy} onClick={onCancel}>
          {t("office.automation.cancel")}
        </Button>
      </div>
    </section>
  );
}

function DestinationCard({ d, onChanged, onReload, own = false }: { d: DestinationView; onChanged: (d: DestinationView) => void; onReload: () => void; own?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [mode, setMode] = useState<"view" | "edit" | "retire" | "rotate">("view");
  const [made, setMade] = useState<DestinationWithSecret | null>(null);
  const [givenKept, setGivenKept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    setGivenKept(false);
    try {
      await work();
      setMode("view");
    } catch (err) {
      setProblem(problemOf(err, t("office.destination.stale")));
      if (isStale(err)) onReload();
    } finally {
      setBusy(false);
    }
  };
  const setState = (state: DestinationView["state"]) => act(async () => onChanged(await automation.updateDestination(d, { state })));
  const rotate = (keepPreviousHours: number, secret: string | null) =>
    act(async () => {
      const next = await automation.rotateDestinationSecret(d.id, secret === null ? { keepPreviousHours } : { keepPreviousHours, secret });
      onChanged(next.destination);
      if (next.secret !== null) setMade(next);
      else setGivenKept(true);
    });
  if (mode === "edit")
    return (
      <DestinationForm
        initial={d}
        onSaved={(saved) => {
          onChanged(saved.destination);
          setMode("view");
        }}
        onCancel={() => setMode("view")}
      />
    );
  const retired = d.state === "retired";
  return (
    <li className={o.item} aria-label={d.name}>
      <div className={s.head}>
        <div className={s.grow}>
          {own ? (
            <Text weight="semibold">{d.name}</Text>
          ) : (
            <Link href={officeHref("automation", "destinations", d.id)}>
              <Text weight="semibold">{d.name}</Text>
            </Link>
          )}{" "}
          <Text size={200} className={o.muted}>
            {t(DESTINATION_KIND_KEYS[d.kind])} · {t("office.automation.revision", { n: d.revision })}
          </Text>
        </div>
        <StateBadge tone={DESTINATION_STATE_TONES[d.state]}>{t(DESTINATION_STATE_KEYS[d.state])}</StateBadge>
        {!retired && (
          <>
            <Button size="small" className={o.touch} icon={<Edit16Regular />} disabled={busy} onClick={() => setMode("edit")}>
              {t("office.automation.edit")}
            </Button>
            {d.state === "enabled" ? (
              <Button size="small" className={o.touch} disabled={busy} onClick={() => void setState("disabled")}>
                {t("office.destination.disable")}
              </Button>
            ) : (
              <Button size="small" className={o.touch} disabled={busy} onClick={() => void setState("enabled")}>
                {t("office.destination.enable")}
              </Button>
            )}
            {d.kind === "webhook" && (
              <Button size="small" className={o.touch} disabled={busy} onClick={() => setMode("rotate")}>
                {t("office.destination.rotate")}
              </Button>
            )}
            <Button size="small" className={o.touch} disabled={busy} onClick={() => setMode("retire")}>
              {t("office.destination.retire")}
            </Button>
          </>
        )}
      </div>
      {mode === "retire" && (
        <Confirm
          title={t("office.destination.retireTitle", { name: d.name })}
          body={t("office.destination.retireBody")}
          confirm={t("office.destination.retireConfirm", { name: d.name })}
          busy={busy}
          onConfirm={() => void setState("retired")}
          onCancel={() => setMode("view")}
        />
      )}
      {mode === "rotate" && <RotateSecret d={d} busy={busy} onRotate={(hours, secret) => void rotate(hours, secret)} onCancel={() => setMode("view")} />}
      {givenKept && (
        <MessageBar intent="success">
          <MessageBarBody>{t("office.destination.given.kept")}</MessageBarBody>
        </MessageBar>
      )}
      <ProblemBar problem={problem} />
      <DestinationFacts d={d} />
      {d.state === "disabled" && (
        <Text size={200} className={o.muted}>
          {t("office.destination.disabledNote")}
        </Text>
      )}
      <RevisionsToggle>
        <Revisions load={(signal) => automation.destinationRevisions(d.id, signal)} recordId={d.id} version={d.version} name={d.name} what={(r) => whereText(r.settings, t)} />
      </RevisionsToggle>
      {made !== null && <SecretDialog made={made} onClose={() => setMade(null)} />}
    </li>
  );
}

// ---- the form (a new destination, or a change of one) ----------------------------------------------------------------

interface DestinationDraft {
  name: string;
  description: string;
  kind: DestinationKind;
  // An inbox's people and an email destination's recipients, one address a line.
  addresses: string;
  recipients: string;
  // A webhook's address: on a change, empty keeps the one it has (it is never shown again).
  url: string;
  internal: boolean;
  connectionId: string;
  // A new webhook's secret, when a person gives the receiver's own.
  given: boolean;
  secret: string;
}

function draftOf(d: DestinationView | null): DestinationDraft {
  const st = d?.settings;
  return {
    name: d?.name ?? "",
    description: d?.description ?? "",
    kind: d?.kind ?? "inbox",
    addresses: st?.kind === "inbox" ? st.addresses.join("\n") : "",
    recipients: st?.kind === "email" ? st.recipients.join("\n") : "",
    url: "",
    internal: st?.kind === "webhook" ? st.private : false,
    connectionId: st?.kind === "email" ? st.connectionId : "",
    given: false,
    secret: "",
  };
}

const listOf = (v: string): string[] => v.split(/[\s,;]+/).filter((x) => x !== "");

// Where the draft says it delivers. On a change a webhook's address left empty is left out: it stays as it is.
function settingsOf(d: DestinationDraft, change: boolean): Record<string, unknown> {
  if (d.kind === "inbox") return { kind: "inbox", addresses: listOf(d.addresses) };
  if (d.kind === "email") return { kind: "email", connectionId: d.connectionId, recipients: listOf(d.recipients) };
  return { kind: "webhook", ...(change && d.url.trim() === "" ? {} : { url: d.url.trim() }), private: d.internal };
}

// The mailboxes an email destination may send from: connected, signed in with leave to send -- and, on a change, the one
// it sends from now, whatever it stands at, so that keeping it is a choice the form can show.
function SenderSelect({ connectionId, current, onChange }: { connectionId: string; current: string | null; onChange: (id: string) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  // Read again whenever the account's mailboxes move: one connected, or allowed to send, meanwhile is offered at once.
  const list = useOfficeRead((signal) => email.connections(signal), [], ["email"]);
  if (list.data === null)
    return (
      <Text size={200} className={o.muted}>
        {list.error === null ? t("office.destination.form.readingMailboxes") : t("office.destination.form.mailboxesUnreadable", { error: list.error })}
      </Text>
    );
  const usable = list.data.filter((c) => (c.state === "connected" && c.canSend) || c.id === current);
  if (usable.length === 0)
    return (
      <Text size={200}>
        {t("office.destination.form.noSenderBefore")}
        <Link href={settingsHref("connectors")}>{t("office.destination.form.settingsConnectors")}</Link>
        {t("office.destination.form.noSenderAfter")}
      </Text>
    );
  return (
    <Field label={t("office.destination.form.mailbox")} required hint={t("office.destination.form.mailboxHint")}>
      <Select value={connectionId} onChange={(_, v) => onChange(v.value)}>
        <option value="">{t("office.destination.form.chooseMailbox")}</option>
        {usable.map((c) => (
          <option key={c.id} value={c.id}>
            {c.state === "connected" && c.canSend
              ? t("office.destination.form.mailboxOption", { mailbox: c.mailbox, provider: t(PROVIDER_NAME[c.provider]) })
              : t("office.destination.form.mailboxCannotSend", { mailbox: c.mailbox, provider: t(PROVIDER_NAME[c.provider]) })}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function WhereFields({ d, base, set }: { d: DestinationDraft; base: DestinationView | null; set: (patch: Partial<DestinationDraft>) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const L = DELIVERY_LIMITS;
  if (d.kind === "inbox")
    return (
      <Field label={t("office.destination.form.addresses")} required hint={t("office.destination.form.addressesHint", { max: L.inboxAddresses })}>
        <Textarea value={d.addresses} resize="vertical" onChange={(_, v) => set({ addresses: v.value })} />
      </Field>
    );
  if (d.kind === "email")
    return (
      <>
        <SenderSelect connectionId={d.connectionId} current={base?.settings.kind === "email" ? base.settings.connectionId : null} onChange={(connectionId) => set({ connectionId })} />
        <Field label={t("office.destination.form.recipients")} required hint={t("office.destination.form.recipientsHint", { max: L.emailRecipients })}>
          <Textarea value={d.recipients} resize="vertical" onChange={(_, v) => set({ recipients: v.value })} />
        </Field>
      </>
    );
  const origin = base?.settings.kind === "webhook" ? base.settings.origin : null;
  return (
    <>
      <Field
        label={t("office.destination.form.url")}
        required={base === null}
        hint={origin === null ? t("office.destination.form.urlHint", { max: L.urlLength }) : t("office.destination.form.urlKeep", { origin })}
      >
        <Input type="url" inputMode="url" autoComplete="off" value={d.url} maxLength={L.urlLength} onChange={(_, v) => set({ url: v.value })} />
      </Field>
      <Checkbox checked={d.internal} label={t("office.destination.form.internal")} onChange={(_, v) => set({ internal: v.checked === true })} />
      <Text size={200} className={o.muted}>
        {t("office.destination.form.internalHint")}
      </Text>
    </>
  );
}

function DestinationForm({ initial, onSaved, onCancel }: { initial: DestinationView | null; onSaved: (made: DestinationWithSecret) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [base, setBase] = useState(initial);
  const [d, setD] = useState<DestinationDraft>(() => draftOf(initial));
  const [problems, setProblems] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<DestinationDraft>) => setD((now) => ({ ...now, ...patch }));
  const L = DELIVERY_LIMITS;
  const save = async () => {
    const given = base === null && d.kind === "webhook" && d.given ? { secret: d.secret } : {};
    const body = base === null ? { name: d.name.trim(), description: d.description.trim(), settings: settingsOf(d, false), ...given } : { name: d.name.trim(), description: d.description.trim(), settings: settingsOf(d, true) };
    // Held to the rules the API holds it to before it is sent.
    const checked = base === null ? checkCreateDestination(body) : checkUpdateDestination(body, base.kind);
    setProblems(checked.ok ? [] : checked.errors);
    if (!checked.ok) return;
    setBusy(true);
    setProblem(null);
    setStale(false);
    try {
      onSaved(base === null ? await automation.createDestination(checked.value as Parameters<typeof automation.createDestination>[0]) : { destination: await automation.updateDestination(base, checked.value), secret: null });
    } catch (err) {
      if (base !== null && isStale(err)) {
        try {
          const now = await automation.destination(base.id);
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
  const title = base === null ? t("office.destination.form.createTitle") : t("office.destination.form.editTitle", { name: base.name });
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
            <MessageBarBody>{t("office.destination.stale")}</MessageBarBody>
          </MessageBar>
        )}
        <div className={o.formGrid}>
          <Field label={t("office.destination.form.name")} required>
            <Input value={d.name} maxLength={L.nameLength} onChange={(_, v) => set({ name: v.value })} />
          </Field>
          <Field label={t("office.destination.form.kind")} hint={base === null ? t("office.destination.form.kindHint") : t("office.destination.form.kindFixed")}>
            <Select value={d.kind} disabled={base !== null} onChange={(_, v) => setD((now) => ({ ...draftOf(null), name: now.name, description: now.description, kind: v.value as DestinationKind }))}>
              {(base === null ? DESTINATION_KINDS : [d.kind]).map((k) => (
                <option key={k} value={k}>
                  {t(DESTINATION_KIND_KEYS[k])}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={t("office.destination.form.description")}>
          <Textarea value={d.description} resize="vertical" maxLength={L.descriptionLength} onChange={(_, v) => set({ description: v.value })} />
        </Field>
        <WhereFields d={d} base={base} set={set} />
        {base === null && d.kind === "webhook" && (
          <>
            <GivenSecret on={d.given} value={d.secret} onOn={(given) => set({ given })} onValue={(secret) => set({ secret })} />
            {!d.given && (
              <Text size={200} className={o.muted}>
                {t("office.destination.form.secretNote")}
              </Text>
            )}
          </>
        )}
        {base !== null && (
          <Text size={200} className={o.muted}>
            {t("office.destination.form.revisionNote")}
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
          <Button type="submit" appearance="primary" className={o.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={busy || d.name.trim() === ""}>
            {base === null ? t("office.destination.form.create") : t("office.automation.save")}
          </Button>
          <Button className={o.touch} disabled={busy} onClick={onCancel}>
            {t("office.automation.cancel")}
          </Button>
        </div>
      </form>
    </section>
  );
}

// ---- the deliveries made through a destination -------------------------------------------------------------------------

// One state's deliveries, a page at a time: the pages loaded are read again whenever the first is, and a person's word on
// one shows its answer until a read of the list has caught up with it.
function Deliveries({ first, destinationId, state, onReload }: { first: DeliveryPage; destinationId: string; state: DeliveryState | null; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: DeliveryPage) => p.items,
    cursorOf: (p: DeliveryPage) => p.nextCursor,
    fetchPage: (cursor, signal) => office.deliveries({ destinationId, state, cursor }, signal),
    idOf: (x: DeliveryView) => x.id,
  });
  const answered = useAnswered<DeliveryView>();
  const items = answered.over(paged.items);
  return (
    <>
      {items.length === 0 ? (
        <Text size={200}>{state === null ? t("office.destination.deliveries.none") : t("office.destination.deliveries.noneInState")}</Text>
      ) : (
        <ul className={o.list} aria-label={t("office.destination.deliveries.listAria")}>
          {items.map((x) => (
            <DeliveryCard key={x.id} d={x} of="destination" onChanged={answered.answer} onReload={onReload} />
          ))}
        </ul>
      )}
      <LoadMore paged={paged} label={t("office.destination.deliveries.more")} />
    </>
  );
}

function DestinationDeliveries({ destinationId }: { destinationId: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [state, setState] = useState<DeliveryState | "">("");
  // Another state is another list: nothing of the one before is shown meanwhile, nor kept for when it comes back.
  const first = useOfficeRead<DeliveryPage>((signal) => office.deliveries({ destinationId, state: state === "" ? null : state }, signal), [destinationId, state], ["automation"], null, { keepPrevious: false });
  return (
    <section className={o.stack} aria-label={t("office.destination.deliveries.title")}>
      <div className={o.between}>
        <Text weight="semibold">{t("office.destination.deliveries.title")}</Text>
        <Field label={t("office.destination.deliveries.filter")}>
          <Select value={state} onChange={(_, v) => setState(v.value as DeliveryState | "")}>
            <option value="">{t("office.destination.deliveries.filterAll")}</option>
            {DELIVERY_STATES.filter((x) => x !== "PENDING").map((x) => (
              <option key={x} value={x}>
                {t(DELIVERY_STATE_KEYS[x])}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Text size={200} className={o.muted}>
        {t("office.destination.deliveries.intro")}
      </Text>
      {first.data === null ? (
        first.error !== null ? (
          <ProblemBar problem={{ text: first.error, stale: false }} />
        ) : (
          <Spinner label={t("office.destination.deliveries.reading")} />
        )
      ) : (
        <Deliveries key={state} first={first.data} destinationId={destinationId} state={state === "" ? null : state} onReload={() => void first.reload()} />
      )}
    </section>
  );
}

// ---- the pages ------------------------------------------------------------------------------------------------------------

function OneDestination({ id }: { id: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const one = useOfficeRead<DestinationView>((signal) => automation.destination(id, signal), [id], ["automation"]);
  const all = <Link href={officeHref("automation", "destinations")}>{t("office.destination.allLink")}</Link>;
  if (one.data === null)
    return one.error !== null ? (
      <div className={o.stack}>
        <ProblemBar problem={{ text: one.errorCode === "not_found" ? t("office.destination.notFound") : one.error, stale: false }} />
        <div>{all}</div>
      </div>
    ) : (
      <Spinner label={t("office.destination.reading")} />
    );
  return (
    <div className={o.stack}>
      <div className={o.between}>
        {all}
        <AsOf at={one.loadedAt} refreshError={one.refreshError} />
      </div>
      <ul className={o.list}>
        <DestinationCard d={one.data} own onChanged={one.set} onReload={() => void one.reload()} />
      </ul>
      <DestinationDeliveries destinationId={id} />
    </div>
  );
}

function AllDestinations() {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = useOfficeRead<DestinationView[]>((signal) => automation.destinations(signal), [], ["automation"]);
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<DestinationWithSecret | null>(null);
  const replace = (x: DestinationView) => list.set(withRecord(list.data ?? [], x));
  return (
    <>
      <div className={o.between}>
        <AsOf at={list.loadedAt} refreshError={list.refreshError} />
        {!creating && (
          <Button className={o.touch} appearance="primary" icon={<Add16Regular />} onClick={() => setCreating(true)}>
            {t("office.destination.new")}
          </Button>
        )}
      </div>
      {creating && (
        <DestinationForm
          initial={null}
          onSaved={(next) => {
            replace(next.destination);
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
          <Spinner label={t("office.destination.readingAll")} />
        )
      ) : list.data.length === 0 ? (
        !creating && <EmptyState icon={<ScheduleIcon size={22} />} tone="teal" title={t("office.destination.emptyTitle")} body={t("office.destination.emptyBody")} />
      ) : (
        <ul className={o.list} aria-label={t("office.destination.listAria")}>
          {list.data.map((x) => (
            <DestinationCard key={x.id} d={x} onChanged={replace} onReload={() => void list.reload()} />
          ))}
        </ul>
      )}
      {made !== null && <SecretDialog made={made} onClose={() => setMade(null)} />}
    </>
  );
}

export function DestinationsPage({ id }: { id: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <div className={o.page}>
      <Text size={200} className={o.muted}>
        {t("office.destination.intro")}
      </Text>
      {id !== null ? <OneDestination key={id} id={id} /> : <AllDestinations />}
    </div>
  );
}
