// THE DRAFT OF A REVIEW, SHOWN TO THE PERSON IT WAS PREPARED FOR (0.9.0, F7): on the pull request's own page of Orbit Today,
// and on the page of the mission that wrote it. It says which version of the change it is about and whether that is still the
// one there is, what it found and where, what ran, what was only read and what nobody could verify.
//
// Whoever wrote it read a stranger's change. So nothing of it is more than text here: no link in it can be followed, no
// picture loads, and nothing of it is laid out as it says. What the person makes of it is their own text, kept beside it and
// copied by them. Nothing here says anything at a provider.
import { Badge, Button, Field, Link, Text, Textarea, makeStyles, tokens } from "@fluentui/react-components";
import { PULL_REVIEW_LIMITS, reviewText, type HeldDraft, type HeldFinding, type PullReviewsView, type PullReviewView } from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { officeHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { isStale } from "../../services/api";
import { Confirm } from "../office/AutomationParts";
import { Callout, ProblemBar, problemOf, useOfficeStyles, type Problem } from "../office/parts";
import { OfficeLink } from "../today/ItemRow";
import { useOpener } from "../today/keyboard";
import { useMoment, useTodayRead } from "../today/reads";
import { Fact, Section } from "../today/Section";
import { NotYet } from "../today/states";
import { useSaid } from "../today/toasts";
import { ago, exactly, PROVIDER_NAME } from "../today/words";
import { reviews } from "./reviewsApi";
import { AREA, GOES_ON, ranText, SEVERITY, STATE } from "./words";

const SHA = 8;

const useStyles = makeStyles({
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", minWidth: 0 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, overflowWrap: "anywhere" },
  line: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    paddingTop: "6px",
    paddingRight: "10px",
    paddingBottom: "6px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground3,
  },
  bullets: { marginTop: "2px", marginBottom: 0, paddingLeft: "18px", overflowWrap: "anywhere" },
  own: { width: "100%" },
  ownField: { "& textarea": { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, minHeight: "260px" } },
});

// ---- what it says --------------------------------------------------------------------------------------------------------------

function Finding({ f }: { f: HeldFinding }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { key, colour } = SEVERITY[f.severity];
  return (
    <li className={o.item}>
      <span className={o.row}>
        <Badge appearance="tint" color={colour} style={{ borderRadius: "9999px", whiteSpace: "nowrap" }}>
          {t(key)}
        </Badge>
        <Text weight="semibold" className={s.text}>
          {f.title}
        </Text>
      </span>
      <Text size={200} className={o.muted}>
        {t(AREA[f.area])} · <span className={s.code}>{`${f.file}:${f.line}`}</span>
        {f.side === "old" && `, ${t("reviews.finding.old")}`}
      </Text>
      {f.code.trim() !== "" && <pre className={s.line}>{f.code}</pre>}
      <dl className={o.dl}>
        <Fact name={t("reviews.finding.evidence")}>
          <span className={s.text}>{f.evidence}</span>
        </Fact>
        <Fact name={t("reviews.finding.effect")}>
          <span className={s.text}>{f.effect}</span>
        </Fact>
        <Fact name={t("reviews.finding.fix")}>
          <span className={s.text}>{f.fix}</span>
        </Fact>
        <Fact name={t("reviews.finding.test")}>
          <span className={s.text}>{f.test}</span>
        </Fact>
      </dl>
    </li>
  );
}

function Lines({ lines }: { lines: readonly string[] }) {
  const s = useStyles();
  return (
    <ul className={s.bullets}>
      {lines.map((x, i) => (
        // As it was handed in: a line's place is who it is.
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}

function Ran({ r }: { r: PullReviewView }) {
  const { t } = useI18n();
  const s = useStyles();
  if (r.ran.length === 0) return t(r.commands ? "reviews.draft.ranNone" : "reviews.draft.ranNever");
  return (
    <ul className={s.bullets}>
      {r.ran.map((c, i) => (
        <li key={`${c.at}:${i}`}>
          <span className={s.code}>{c.command}</span>: {ranText(c, t)}
        </li>
      ))}
    </ul>
  );
}

function Draft({ r, d }: { r: PullReviewView; d: HeldDraft }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const n = d.findings.length;
  return (
    <>
      <Text className={s.text}>{d.summary}</Text>
      <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
        {n === 0 ? t("reviews.draft.findingsNone") : n === 1 ? t("reviews.draft.findingsOne") : t("reviews.draft.findingsMany", { n })}
      </Text>
      {n > 0 && (
        <ul className={o.list}>
          {d.findings.map((f, i) => (
            <Finding key={i} f={f} />
          ))}
        </ul>
      )}
      <dl className={o.dl}>
        <Fact name={t("reviews.draft.ran")}>
          <Ran r={r} />
        </Fact>
        {d.read.length > 0 && (
          <Fact name={t("reviews.draft.read")}>
            <Lines lines={d.read} />
          </Fact>
        )}
        {d.unverified.length > 0 && (
          <Fact name={t("reviews.draft.unverified")}>
            <Lines lines={d.unverified} />
          </Fact>
        )}
      </dl>
    </>
  );
}

// ---- what the person makes of it ---------------------------------------------------------------------------------------------------

function Writing({ r, start, onDone, onCancel }: { r: PullReviewView; start: string; onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [text, setText] = useState(start);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // Their text as it was when they began, or as they were told it is by now.
  const [knew, setKnew] = useState(r.own);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  // What the draft stands on may move while they write -- a new commit, a check: that is no change of their text, and is no
  // reason to refuse it. Only their own text, changed somewhere else, is.
  const keep = async (): Promise<boolean> => {
    let version = r.version;
    for (let i = 0; ; i += 1) {
      try {
        await reviews.saveText({ id: r.id, version }, text);
        return true;
      } catch (err) {
        if (!isStale(err) || i === 3) throw err;
        const now = await reviews.one(r.id);
        if (now.own !== knew) {
          setKnew(now.own);
          return false;
        }
        version = now.version;
      }
    }
  };
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      if (await keep()) return onDone();
      setProblem({ text: t("reviews.own.elsewhere"), stale: false });
    } catch (err) {
      setProblem(problemOf(err));
    }
    setBusy(false);
  };
  return (
    <form
      className={o.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label={t("reviews.own.title")} hint={t("reviews.own.hint", { max: PULL_REVIEW_LIMITS.own.toLocaleString("en-US") })} className={s.ownField}>
        <Textarea ref={field} className={s.own} resize="vertical" value={text} maxLength={PULL_REVIEW_LIMITS.own} onChange={(_, d) => setText(d.value)} />
      </Field>
      <ProblemBar problem={problem} />
      <div className={o.row}>
        <Button type="submit" appearance="primary" className={o.touch} disabled={text.trim() === ""} disabledFocusable={busy}>
          {t("reviews.own.save")}
        </Button>
        <Button className={o.touch} disabledFocusable={busy} onClick={onCancel}>
          {t("reviews.own.cancel")}
        </Button>
      </div>
    </form>
  );
}

function Theirs({ r, d, reload }: { r: PullReviewView; d: HeldDraft; reload: () => Promise<void> }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const said = useSaid();
  const [mode, setMode] = useState<"read" | "write" | "discard">("read");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const write = useOpener(mode === "write");
  const whole = reviewText(d, r.ran);
  const { own } = r;
  const discard = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await reviews.saveText(r, null);
      said(t("reviews.own.discarded"));
    } catch (err) {
      setProblem(problemOf(err));
    }
    setMode("read");
    await reload();
    setBusy(false);
  };
  if (mode === "write")
    return (
      <Writing
        r={r}
        start={own ?? whole}
        onDone={() => {
          said(t("reviews.own.saved"));
          void reload().finally(() => setMode("read"));
        }}
        onCancel={() => setMode("read")}
      />
    );
  return (
    <>
      {own !== null && (
        <>
          <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
            {t("reviews.own.title")}
          </Text>
          <Text className={s.text}>{own}</Text>
        </>
      )}
      {(own === null || open) && <Draft r={r} d={d} />}
      {mode === "discard" && <Confirm title={t("reviews.own.discardTitle")} body={t("reviews.own.discardBody")} confirm={t("reviews.own.discard")} busy={busy} onConfirm={() => void discard()} onCancel={() => setMode("read")} />}
      <ProblemBar problem={problem} onLoadLatest={() => void reload()} />
      <div className={o.row}>
        <CopyButton appearance="primary" className={o.touch} text={own ?? whole} say={t(own === null ? "reviews.own.copy" : "reviews.own.copyOwn")} />
        <Button ref={write} size="small" className={o.touch} disabledFocusable={busy} onClick={() => setMode("write")}>
          {t(own === null ? "reviews.own.write" : "reviews.own.change")}
        </Button>
        {own !== null && (
          <>
            <Button size="small" className={o.touch} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {t(open ? "reviews.own.hideDraft" : "reviews.own.showDraft")}
            </Button>
            <Button size="small" className={o.touch} disabledFocusable={busy} onClick={() => setMode("discard")}>
              {t("reviews.own.discard")}
            </Button>
          </>
        )}
      </div>
    </>
  );
}

// ---- one version ---------------------------------------------------------------------------------------------------------------------

interface VersionProps {
  r: PullReviewView;
  now: string;
  timezone: string;
  reload: () => Promise<void>;
  // On the page of its mission what became of the work is said around it.
  atMission: boolean;
  go: OfficeGo;
}

function Version({ r, now, timezone, reload, atMission, go }: VersionProps) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { key, colour } = STATE[r.state];
  const says = GOES_ON[r.state];
  const { change, mission } = r;
  return (
    <div className={o.stack} style={{ gap: "10px" }}>
      <dl className={o.dl}>
        <Fact name={t("reviews.draft.version")}>
          <span className={o.row}>
            <Badge appearance="tint" color={colour} style={{ borderRadius: "9999px", whiteSpace: "nowrap" }}>
              {t(key)}
            </Badge>
            <span className={s.text}>{t("reviews.draft.versionIs", { head: r.headSha.slice(0, SHA), base: r.baseRef })}</span>
          </span>
        </Fact>
        {change !== null && <Fact name={t("reviews.draft.change")}>{t(change.files === 1 ? "reviews.draft.changeOne" : "reviews.draft.changeMany", { ...change })}</Fact>}
        {r.draftedAt !== null && (
          <Fact name={t("reviews.draft.preparedAt")}>
            {ago(r.draftedAt, now, t)} ({exactly(r.draftedAt, timezone)})
          </Fact>
        )}
        {!atMission && mission !== null && (
          <Fact name={t("reviews.draft.work")}>
            <OfficeLink to={["mission", mission.id]} go={go}>
              {mission.title}
            </OfficeLink>
          </Fact>
        )}
        <Fact name={t("reviews.draft.rule")}>
          <OfficeLink to={["automation", "rules", r.rule.id]} go={go}>
            {r.rule.name}
          </OfficeLink>
        </Fact>
      </dl>
      {r.reason !== null && <Callout tone={r.state === "outdated" ? "warn" : "info"}>{r.reason.message}</Callout>}
      {r.reason === null && says !== undefined && <Text>{t(says)}</Text>}
      {r.draft !== null && <Theirs r={r} d={r.draft} reload={reload} />}
      {!atMission && r.draft !== null && mission?.state === "open" && (
        <Text size={200} className={o.muted}>
          <OfficeLink to={["mission", mission.id, "handoffs"]} go={go}>
            {t("reviews.draft.accept")}
          </OfficeLink>
          . {t("reviews.draft.acceptAbout")}
        </Text>
      )}
    </div>
  );
}

// ---- all of them ------------------------------------------------------------------------------------------------------------------------

function All({ v: { reviews: all, asOf }, ...given }: { v: PullReviewsView } & Omit<VersionProps, "r" | "now">) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [open, setOpen] = useState(false);
  const now = useMoment(asOf, given.reload);
  const [latest, ...earlier] = all;
  if (latest === undefined) return null;
  return (
    <Section title={t("reviews.draft.title")} about={t("reviews.draft.about", { provider: t(PROVIDER_NAME[latest.provider]) })}>
      <Version key={latest.id} r={latest} now={now} {...given} />
      {earlier.length > 0 && (
        <div>
          <Button size="small" appearance="subtle" className={o.touch} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? t("reviews.draft.earlierHide") : t("reviews.draft.earlier", { n: earlier.length })}
          </Button>
        </div>
      )}
      {open && (
        <ul className={o.list}>
          {earlier.map((r) => (
            <li key={r.id} className={o.item}>
              <Version r={r} now={now} {...given} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// `of`: a pull request on Orbit Today, by its key there, or the mission that wrote one. Where there is none, nothing is said.
export function ReviewDrafts({ of, timezone = browserTimeZone(), go }: { of: { item: string } | { mission: string }; timezone?: string; go: OfficeGo }) {
  const { t } = useI18n();
  const [what, id] = "item" in of ? (["item", of.item] as const) : (["mission", of.mission] as const);
  const { data, error, denied, gone, reload } = useTodayRead<PullReviewsView>((signal) => (what === "item" ? reviews.ofItem(id, signal) : reviews.ofMission(id, signal)), [what, id]);
  if (data !== null) return <All v={data} timezone={timezone} reload={reload} atMission={what === "mission"} go={go} />;
  if (error === null || denied || gone) return null;
  return (
    <Section title={t("reviews.draft.title")}>
      <NotYet error={error} reading="" onAgain={() => void reload()} />
    </Section>
  );
}

// Offered where a review waits and nobody prepares one.
export function ReviewOffer() {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <Text size={200} className={o.muted}>
      {t("reviews.offer")} <Link href={officeHref("automation", "rules")}>{t("reviews.offerLink")}</Link>
    </Text>
  );
}
