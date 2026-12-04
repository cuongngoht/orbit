// ONE DELIVERY (0.8.2), as the mission whose result it carries and the destination it goes to both show it: whom it goes
// to, by which destination and at the revision it was decided for, how far it got -- each try recorded before it was
// made -- and what a person may say of it now. A person's word (it reached its receiver some other way, it goes again,
// nothing more is done for it) is given on the version of the delivery they read when they asked it, with the reason it
// is recorded with, and is offered only in the states the API takes it in: a schedule's outside recipient, which nothing
// of Orbit Web sends to, is never offered "send again". A word asked of a delivery that moves before it is given is never
// given on what it became: the question closes and says so, and is asked afresh. Its tries and exactly what it sends are
// read when asked for, and again whenever the delivery moves.
import { Button, Link, Spinner, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { DELIVERY_ATTESTABLE, DELIVERY_CANCELLABLE, DELIVERY_RESENDABLE, WORKFORCE_LIMITS, type DeliveryContent, type DeliveryDetail, type DeliveryOutcome, type DeliveryRoute, type DeliveryView } from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { hrefOf, officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { isStale } from "../../services/api";
import { office } from "./api";
import { Confirm, Digest, StateBadge } from "./AutomationParts";
import { ATTEMPT_STATE_KEYS, DELIVERY_ROUTE_KEYS, DELIVERY_STATE_KEYS, DELIVERY_STATE_TONES, DESTINATION_KIND_KEYS, noteOf } from "./deliveryWords";
import { ProblemBar, problemOf, useOfficeStyles, when, type Problem } from "./parts";

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, minWidth: 0 },
  wrap: { overflowWrap: "anywhere" },
  tries: { marginTop: 0, marginBottom: 0, paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "4px" },
  sent: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    marginTop: 0,
    marginBottom: 0,
    maxHeight: "320px",
    overflowY: "auto",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
  },
});

// What a person may say of a delivery as it stands -- exactly what the API takes.
export function outcomesOf(d: Pick<DeliveryView, "state" | "route">): DeliveryOutcome[] {
  const out: DeliveryOutcome[] = [];
  if (DELIVERY_ATTESTABLE.includes(d.state)) out.push("delivered");
  if (DELIVERY_RESENDABLE.includes(d.state) && d.route !== "external") out.push("resend");
  if (DELIVERY_CANCELLABLE.includes(d.state)) out.push("cancel");
  return out;
}

const OUTCOME_WORDS: Record<DeliveryOutcome, { button: MessageKey; title: MessageKey; body: MessageKey; confirm: MessageKey }> = {
  delivered: { button: "office.delivery.delivered.button", title: "office.delivery.delivered.title", body: "office.delivery.delivered.body", confirm: "office.delivery.delivered.confirm" },
  resend: { button: "office.delivery.resend.button", title: "office.delivery.resend.title", body: "office.delivery.resend.body", confirm: "office.delivery.resend.confirm" },
  cancel: { button: "office.delivery.cancel.button", title: "office.delivery.cancel.title", body: "office.delivery.cancel.body", confirm: "office.delivery.cancel.confirm" },
};

const approvalHref = (approvalId: string): string => hrefOf({ view: { view: "governance", page: "approvals", item: approvalId }, settings: null });

function triesText(d: DeliveryView, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  const tries = d.attempts === 0 ? t("office.delivery.notTried") : t("office.delivery.tries", { n: d.attempts });
  return d.state === "RETRY_WAIT" && d.nextAttemptAt !== null ? `${tries} ${t("office.delivery.nextTry", { when: when(d.nextAttemptAt) })}` : tries;
}

// Where it goes: its destination at the revision it was decided for, or a schedule's own recipient.
function DestinationLine({ d }: { d: DeliveryView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (d.destination === null)
    return (
      <Text size={200} className={o.muted}>
        {t(d.route === "external" ? "office.delivery.scheduleOutside" : "office.delivery.scheduleRecipient")}
      </Text>
    );
  return (
    <Text size={200}>
      {t("office.delivery.by")} <Link href={officeHref("automation", "destinations", d.destination.id)}>{d.destination.name}</Link>{" "}
      <Text size={200} className={o.muted}>
        {t("office.delivery.destinationAt", { kind: t(DESTINATION_KIND_KEYS[d.destination.kind]), n: d.destination.revision })}
      </Text>
    </Text>
  );
}

// Exactly what it sends: a webhook's body, or a mail's subject and text. An inbox's or an outside address's carries the
// result itself; a webhook's or a mail's whose content is not kept says so.
export function SentContent({ content, route }: { content: DeliveryContent | null; route: DeliveryRoute }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  if (content === null) return <Text size={200}>{t(route === "webhook" || route === "email" ? "office.delivery.contentGone" : "office.delivery.contentNone")}</Text>;
  if (content.kind === "webhook")
    return (
      <div className={o.stack}>
        <Text size={200} weight="semibold">
          {t("office.delivery.contentWebhook")}
        </Text>
        <pre className={s.sent} aria-label={t("office.delivery.contentWebhook")}>
          {content.body}
        </pre>
      </div>
    );
  return (
    <div className={o.stack}>
      <Text size={200} weight="semibold">
        {t("office.delivery.contentEmail")}
      </Text>
      <Text size={200} className={s.wrap}>
        {t("office.delivery.subject", { subject: content.subject })}
      </Text>
      <pre className={s.sent} aria-label={t("office.delivery.contentEmail")}>
        {content.text}
      </pre>
    </div>
  );
}

// Its tries, newest first, and exactly what it sends: read when asked for, and again when the delivery moves.
function DeliveryTries({ d }: { d: DeliveryView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const detail = useResource<DeliveryDetail>((signal) => office.delivery(d.id, signal), [d.id, d.version]);
  if (detail.data === null) return detail.error !== null ? <ProblemBar problem={{ text: detail.error, stale: false }} /> : <Spinner size="tiny" label={t("office.delivery.readingTries")} />;
  const { attempts, content } = detail.data;
  return (
    <section className={o.stack} aria-label={t("office.delivery.triesTitle", { recipient: d.recipient })}>
      {attempts.length === 0 ? (
        <Text size={200}>{t("office.delivery.noTries")}</Text>
      ) : (
        <ul className={s.tries}>
          {attempts.map((a) => (
            <li key={a.attempt}>
              <Text size={200}>
                {t("office.delivery.tryLine", { n: a.attempt, state: t(ATTEMPT_STATE_KEYS[a.state]), started: when(a.startedAt) })}
                {a.endedAt !== null && ` ${t("office.delivery.tryEnded", { when: when(a.endedAt) })}`}
                {a.httpStatus !== null && ` ${t("office.delivery.tryStatus", { status: a.httpStatus })}`}
              </Text>
              {a.outcome !== null && (
                <Text size={200} block className={mergeClasses(o.muted, s.wrap)}>
                  {a.outcome}
                </Text>
              )}
            </li>
          ))}
        </ul>
      )}
      <SentContent content={content} route={d.route} />
      <Text size={200} className={o.muted}>
        {t("office.delivery.result")} <Digest value={d.digest} />
        {d.payloadDigest !== null && (
          <>
            {" · "}
            {t("office.delivery.payload")} <Digest value={d.payloadDigest} />
          </>
        )}
      </Text>
    </section>
  );
}

// A word a person is asked to give, on the version of the delivery they read when they asked it.
interface Asking {
  outcome: DeliveryOutcome;
  version: number;
}

const focusLost = (): boolean => document.activeElement === null || document.activeElement === document.body;

// `of`: the page it is shown on -- a mission's names its destination; a destination's names its mission.
export function DeliveryCard({ d, of, onChanged, onReload }: { d: DeliveryView; of: "mission" | "destination"; onChanged: (d: DeliveryView) => void; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const words = useRef(new Map<DeliveryOutcome, HTMLElement>());
  const triesToggle = useRef<HTMLButtonElement>(null);
  const asked = useRef<DeliveryOutcome | null>(null);
  const stop = () => {
    setAsking(null);
    setReason("");
  };
  const ask = (outcome: DeliveryOutcome) => {
    asked.current = outcome;
    setAsking({ outcome, version: d.version });
    setReason("");
    setProblem(null);
  };
  const say = async ({ outcome, version }: Asking) => {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await office.resolveDelivery({ ...d, version }, { outcome, reason: reason.trim() }));
      stop();
    } catch (err) {
      setProblem(problemOf(err, t("office.delivery.stale")));
      if (isStale(err)) {
        stop();
        onReload();
      }
    } finally {
      setBusy(false);
    }
  };
  // What may be said of it as it stands now. A word is asked of the delivery as it was read: once it moved, the question
  // closes -- what was decided on is not what it is now -- and says so until a word is asked afresh. A word being given
  // keeps its question until its answer comes, which says what became of it (its own move is not news to it).
  const outcomes = outcomesOf(d);
  const moved = asking !== null && !busy && asking.version !== d.version;
  const word = asking !== null && !moved && (busy || outcomes.includes(asking.outcome)) ? OUTCOME_WORDS[asking.outcome] : null;
  const note = noteOf(d);
  // When the question closes and took the focus with it, the focus goes back to the word that asked it, or, where that
  // is no longer offered, to the tries -- never away from wherever a person has since put it.
  const questioning = word !== null;
  const wasQuestioning = useRef(false);
  useEffect(() => {
    if (wasQuestioning.current && !questioning && focusLost()) ((asked.current !== null ? words.current.get(asked.current) : undefined) ?? triesToggle.current)?.focus();
    wasQuestioning.current = questioning;
  }, [questioning]);
  return (
    <li className={o.item} aria-label={t("office.delivery.aria", { recipient: d.recipient })}>
      <div className={s.head}>
        <div className={s.grow}>
          <Text weight="semibold" className={s.wrap}>
            {d.recipient}
          </Text>{" "}
          <Text size={200} className={o.muted}>
            {t(DELIVERY_ROUTE_KEYS[d.route])}
          </Text>
        </div>
        <StateBadge tone={DELIVERY_STATE_TONES[d.state]}>{t(DELIVERY_STATE_KEYS[d.state])}</StateBadge>
      </div>
      {of === "destination" ? (
        <Text size={200}>
          {t("office.delivery.resultOf")} <Link href={officeHref("mission", d.missionId)}>{d.missionTitle}</Link> <Text size={200} className={o.muted}>{when(d.createdAt)}</Text>
        </Text>
      ) : (
        <DestinationLine d={d} />
      )}
      <Text size={200} className={o.muted}>
        {triesText(d, t)}
      </Text>
      {d.receipt !== null && (
        <Text size={200} className={s.wrap}>
          {t("office.delivery.receipt", { receipt: d.receipt })}
        </Text>
      )}
      {d.detail !== null && (
        <Text size={200} className={s.wrap}>
          {d.detail}
        </Text>
      )}
      {note !== null && (
        <Text size={200} className={o.muted}>
          {t(note)}
        </Text>
      )}
      <div className={o.row}>
        {word === null &&
          outcomes.map((x) => (
            <Button
              key={x}
              ref={(el) => {
                if (el === null) words.current.delete(x);
                else words.current.set(x, el);
              }}
              size="small"
              className={o.touch}
              disabled={busy}
              onClick={() => ask(x)}
            >
              {t(OUTCOME_WORDS[x].button)}
            </Button>
          ))}
        <Button ref={triesToggle} size="small" appearance="subtle" className={o.touch} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t("office.delivery.hideTries") : t("office.delivery.showTries")}
        </Button>
        {d.approvalId !== null && <Link href={approvalHref(d.approvalId)}>{d.state === "AWAITING_APPROVAL" ? t("office.delivery.approvalWaiting") : t("office.delivery.approvalLast")}</Link>}
      </div>
      {word !== null && asking !== null && (
        <Confirm
          title={t(word.title, { recipient: d.recipient })}
          body={t(word.body, { recipient: d.recipient })}
          confirm={t(word.confirm)}
          busy={busy}
          onConfirm={() => void say(asking)}
          onCancel={stop}
          reason={{ label: "office.delivery.reason", value: reason, maxLength: WORKFORCE_LIMITS.noteLength, onChange: setReason }}
        />
      )}
      {moved && <ProblemBar problem={{ text: t("office.delivery.movedWhileAsking"), stale: true }} />}
      <ProblemBar problem={problem} />
      {open && <DeliveryTries d={d} />}
    </li>
  );
}
