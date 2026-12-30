// WHAT ORBIT MADE OF A THING, AND WHAT IT COULD (0.9.0, F5). First who has it and how far they are: the missions it was given
// to or tied to, what they handed in, the company's record of that, and the software requirement drafted from it. Then the
// missions that only name it. What else could be made of it comes last -- so nothing is asked for twice because nobody saw
// that it is under way.
//
// What is made of it is made where it always is, and this page says which thing it came from. A result that was accepted, the
// company's record of it and the thing itself, at its provider, are three facts: each is said as what it is. And what
// happens to the thing later changes no mission: it is shown, and whether the work goes on as it is is asked.
import { Badge, Button, Link, Text, makeStyles, mergeClasses } from "@fluentui/react-components";
import { ASSIGNMENT_STATE_TEXT, type FactoryRequirementView, type RecordPublicationState, type RequirementState, type TodayDelegationChoices, type TodayItemDetail, type TodayItemView, type TodayLinkedMission, type TodayLinkedRequirement, type TodayLinkView, type TodayMessageView, type TodayNamedMission } from "@orbit-web/contracts";
import { useRef, useState, type RefObject } from "react";
import { hrefOf, officeHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { FactoryTransferDialog } from "../executive/FactoryTransferDialog";
import { factoryApi } from "../office/factoryApi";
import { Callout, ProblemBar, StateBadge, useAction, useOfficeStyles } from "../office/parts";
import { ReviewOffer } from "../reviews/ReviewDrafts";
import { DelegateDialog } from "./DelegateDialog";
import { OfficeLink } from "./ItemRow";
import { useGoesOn, useOpener } from "./keyboard";
import { LinkDialog } from "./LinkDialog";
import { Fact, Section } from "./Section";
import { useSaid } from "./toasts";
import { today } from "./todayApi";
import { ago, eventText, exactly, momentText, originName, waitsText, type Moment } from "./words";

const useStyles = makeStyles({
  list: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  changes: { marginTop: "4px", marginBottom: "8px", paddingLeft: "18px" },
  said: { display: "-webkit-box", WebkitLineClamp: "4", WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" },
  title: { overflowWrap: "anywhere", minWidth: 0 },
});

// ---- who has it ----------------------------------------------------------------------------------------------------------------

function Holder({ holder, go }: { holder: TodayNamedMission["holder"]; go: OfficeGo }) {
  return (
    <>
      {holder.employeeId === null ? holder.name : <OfficeLink to={["employee", holder.employeeId]} go={go}>{holder.name}</OfficeLink>}
      {holder.department !== null && `, ${holder.department}`}
    </>
  );
}

const RECORD: Readonly<Record<RecordPublicationState, MessageKey>> = { pending: "today.work.record.pending", published: "today.work.record.published", failed: "today.work.record.failed" };
const recordHref = (item: string): string => hrefOf({ view: { view: "desk", page: "records", item }, settings: null });

function Mission({ mission: x, item: i, m, go }: { mission: TodayLinkedMission; item: TodayItemView; m: Moment; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { result, record } = x;
  return (
    <>
      <Text weight="semibold" className={s.title}>
        <OfficeLink to={["mission", x.id]} go={go}>
          {x.title}
        </OfficeLink>
      </Text>
      <dl className={o.dl}>
        <Fact name={t("today.work.holder")}>
          <Holder holder={x.holder} go={go} />
        </Fact>
        <Fact name={t("today.work.stage")}>
          <span className={o.row}>
            <StateBadge text={ASSIGNMENT_STATE_TEXT[x.stage]} state={x.stage} />
            {waitsText(x.waitingOn, t)}
          </span>
        </Fact>
        {x.deadline !== null && <Fact name={t("today.work.due")}>{momentText(x.deadline, m, t)}</Fact>}
        <Fact name={t("today.work.result")}>
          {result === null ? (
            t("today.work.noResult")
          ) : (
            <>
              <span className={s.said}>{result.summary}</span>
              <Text size={200} className={o.muted}>
                {t("today.work.handedIn", { ago: ago(result.handedInAt, m.now, t) })}, {result.acceptedAt === null ? t("today.work.notAccepted") : t("today.work.accepted", { ago: ago(result.acceptedAt, m.now, t) })}
              </Text>
            </>
          )}
        </Fact>
        {record !== null && (
          <Fact name={t("today.work.record")}>
            {t(RECORD[record.publication], { ago: record.publishedAt === null ? "" : ago(record.publishedAt, m.now, t) })}
            {record.publication === "published" && (
              <>
                {": "}
                <Link href={recordHref(record.id)}>{record.title}</Link>
              </>
            )}
          </Fact>
        )}
      </dl>
      {x.state === "completed" && i.done === null && <Text size={200}>{t(i.talk === null ? "today.work.still" : "today.work.stillTalk", { provider: originName(i.origin, t) })}</Text>}
    </>
  );
}

const REQUIREMENT: Readonly<Record<RequirementState, MessageKey>> = {
  draft: "today.work.requirement.draft",
  accepted: "today.work.requirement.accepted",
  superseded: "today.work.requirement.superseded",
  rejected: "today.work.requirement.rejected",
};

function Requirement({ requirement: r, ordered }: { requirement: TodayLinkedRequirement; ordered: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <>
      <Text className={s.said}>{r.objective}</Text>
      <Text size={200}>{t(ordered ? "today.work.requirement.ordered" : REQUIREMENT[r.state], { n: r.revisionNo })}</Text>
    </>
  );
}

// ---- one that was made of it, or tied to it ----------------------------------------------------------------------------------------

// Whether what was made of it goes on, as the server has it too: this only decides what is offered.
const canGoOn = (l: TodayLinkView): boolean => l.mission === null && !l.followed && (l.requirement?.state === "draft" || l.requirement?.state === "accepted");
const isAtWork = (l: TodayLinkView): boolean => !l.followed && (l.mission?.state === "open" || canGoOn(l));

interface Acts {
  busy: boolean;
  // Null: nothing that is shown can be said to be known.
  goesOn: ((l: TodayLinkView) => void) | null;
  unlink: (l: TodayLinkView) => void;
  resume: (requirementId: string) => void;
}

// What became of it since the person linked it, or last said that the work goes on as it is.
function Since({ link: l, item: i, acts, go }: { link: TodayLinkView; item: TodayItemView; acts: Acts; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  if (!l.asks)
    return l.changes.length === 0 ? null : (
      <Text size={200} className={o.muted}>
        {t("today.work.since", { changes: l.changes.map((e) => eventText(e, t)).join("; ") })}
      </Text>
    );
  return (
    <Callout tone="warn">
      <Text size={300} weight="semibold">
        {t(i.talk === null ? "today.work.changed" : "today.work.wroteSince")}
      </Text>
      <ul className={s.changes}>
        {l.changes.map((e) => (
          <li key={e.seq}>{eventText(e, t)}</li>
        ))}
      </ul>
      <span className={o.row}>
        {acts.goesOn !== null && (
          <Button size="small" className={o.touch} disabledFocusable={acts.busy} onClick={() => acts.goesOn?.(l)}>
            {t("today.work.goesOn")}
          </Button>
        )}
        {l.mission !== null && (
          <OfficeLink to={["mission", l.mission.id]} go={go}>
            {t("today.do.mission")}
          </OfficeLink>
        )}
      </span>
    </Callout>
  );
}

// `resumed`: the button a requirement is gone on with, which gets the keyboard back.
function Made({ link: l, item: i, before, m, acts, resumed, go }: { link: TodayLinkView; item: TodayItemView; before: boolean; m: Moment; acts: Acts; resumed: RefObject<HTMLButtonElement | null>; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const title = l.mission?.title ?? l.requirement?.objective ?? "";
  return (
    <li className={o.item}>
      <div className={o.between}>
        <span className={o.row}>
          <Badge appearance="tint" color="informative" style={{ borderRadius: "9999px", whiteSpace: "nowrap" }}>
            {t(`today.work.purpose.${l.purpose}`)}
          </Badge>
          <Text size={200} className={o.muted} title={exactly(l.linkedAt, m.timezone)}>
            {t(before ? "today.work.before" : "today.work.at", { ago: ago(l.linkedAt, m.now, t) })}
          </Text>
        </span>
        {l.purpose !== "delegation" && l.orderId === null && !l.followed && (
          <Button size="small" appearance="subtle" className={o.touch} disabledFocusable={acts.busy} aria-label={t("today.work.unlinkAria", { title })} onClick={() => acts.unlink(l)}>
            {t("today.work.unlink")}
          </Button>
        )}
      </div>
      {l.requirement !== null && <Requirement requirement={l.requirement} ordered={l.orderId !== null} />}
      {l.mission !== null && <Mission mission={l.mission} item={i} m={m} go={go} />}
      {l.followed ? (
        <Text size={200} className={o.muted}>
          {t("today.work.followed")}
        </Text>
      ) : (
        <Since link={l} item={i} acts={acts} go={go} />
      )}
      {canGoOn(l) && l.requirement !== null && (
        <span>
          <Button ref={resumed} size="small" className={o.touch} disabledFocusable={acts.busy} onClick={() => acts.resume((l.requirement as TodayLinkedRequirement).id)}>
            {t("today.work.resume")}
          </Button>
        </span>
      )}
    </li>
  );
}

// ---- the missions that only name it ---------------------------------------------------------------------------------------------------

function Named({ named, busy, onLink, go }: { named: readonly TodayNamedMission[]; busy: boolean; onLink: (x: TodayNamedMission) => void; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <div className={o.stack}>
      <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
        {t("today.work.named")}
      </Text>
      <Text size={200} className={o.muted}>
        {t("today.work.namedAbout")}
      </Text>
      <ul className={s.list} aria-label={t("today.work.named")}>
        {named.map((x) => (
          <li key={x.id} className={mergeClasses(o.item, o.between)} style={{ flexDirection: "row" }}>
            <span className={o.stack}>
              <OfficeLink to={["mission", x.id]} go={go}>
                {x.title}
              </OfficeLink>
              <Text size={200}>
                <Holder holder={x.holder} go={go} /> · {ASSIGNMENT_STATE_TEXT[x.stage]}
              </Text>
            </span>
            <Button size="small" className={o.touch} disabledFocusable={busy} aria-label={t("today.work.linkAria", { title: x.title })} onClick={() => onLink(x)}>
              {t("today.work.link")}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---- what could be made of it ------------------------------------------------------------------------------------------------------------

type Asked = { what: "give"; choices: TodayDelegationChoices } | { what: "link" } | { what: "requirement"; objective: string; drafted: FactoryRequirementView | null };

const askHref = (key: string): string => hrefOf({ view: { view: "ceo", conversationId: null, about: key }, settings: null });

export interface WorkInOrbitProps {
  d: TodayItemDetail;
  m: Moment;
  // How far the person was shown what became of it: the last change; of a conversation, when its last message was written.
  upTo: number | string | null;
  // Of a conversation: what was written there.
  messages: readonly TodayMessageView[];
  reload: () => Promise<void>;
  go: OfficeGo;
}

export function WorkInOrbit({ d, m, upTo, messages, reload, go }: WorkInOrbitProps) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const said = useSaid();
  const { busy, problem, run } = useAction();
  const [asked, setAsked] = useState<Asked | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const goesOn = useGoesOn(() => box.current?.querySelector<HTMLElement>("a, button"));
  const [give, link, draft] = [useOpener(asked?.what === "give"), useOpener(asked?.what === "link"), useOpener(asked?.what === "requirement")];
  const { item: i, links } = d;
  const round = Math.max(1, ...d.rounds.map((r) => r.number));
  const now = links.filter((l) => l.round === round);
  const theirs = i.done === null;
  const named = theirs ? d.named : [];
  if (links.length === 0 && !theirs) return null;

  // Refused, because it changed meanwhile or for any other reason, the page is read again all the same.
  const act = async (work: () => Promise<unknown>, word: string): Promise<void> => {
    if (await run(work)) said(word);
    await reload();
    goesOn();
  };
  const done = async (word: string | null): Promise<void> => {
    setAsked(null);
    if (word !== null) said(word);
    await reload();
    goesOn();
  };
  const choose = (then: (c: TodayDelegationChoices) => Asked): void => void run(async () => setAsked(then(await today.delegation(i.key))));
  const what = [i.place, i.label].filter((x) => x !== null).join(" ");
  const acts: Acts = {
    busy,
    goesOn: upTo === null ? null : (l) => void act(() => today.goesOn(l, upTo), t("today.work.saidGoesOn")),
    unlink: (l) => void act(() => today.unlink(l), t("today.work.saidUnlinked")),
    resume: (id) => void run(async () => setAsked({ what: "requirement", objective: "", drafted: await factoryApi.requirement(id) })),
  };
  const given = now.some((l) => l.purpose === "delegation" && isAtWork(l));
  const drafted = now.some((l) => l.purpose === "requirement" && isAtWork(l));
  return (
    <Section title={t("today.work.title")} about={t("today.work.about", { provider: originName(i.origin, t) })}>
      <div ref={box} className={o.stack} style={{ gap: "14px" }}>
        {links.length === 0 && named.length === 0 && <Text>{t("today.work.none")}</Text>}
        {links.length > 0 && (
          <ul className={s.list} aria-label={t("today.work.list")}>
            {links.map((l) => (
              <Made key={l.id} link={l} item={i} before={l.round !== round} m={m} acts={acts} resumed={draft} go={go} />
            ))}
          </ul>
        )}
        {named.length > 0 && <Named named={named} busy={busy} onLink={(x) => void act(() => today.link(i.key, x.id), t("today.work.saidLinked", { title: x.title }))} go={go} />}
        {theirs && !d.company && (
          <Text>
            {t("today.work.noCompany")} <Link href={officeHref("overview")}>{t("today.page.createCompany")}</Link>
          </Text>
        )}
        {theirs && d.company && (
          <div className={o.row} role="group" aria-label={t("today.work.actions")}>
            {!given && (
              <Button ref={give} appearance={now.some(isAtWork) ? "secondary" : "primary"} className={o.touch} disabledFocusable={busy} onClick={() => choose((choices) => ({ what: "give", choices }))}>
                {t("today.work.give")}
              </Button>
            )}
            <Button ref={link} className={o.touch} disabledFocusable={busy} onClick={() => setAsked({ what: "link" })}>
              {t("today.work.linkOne")}
            </Button>
            <Button as="a" className={o.touch} href={askHref(i.key)}>
              {t("today.work.askCeo")}
            </Button>
            {!drafted && (
              <Button
                ref={draft}
                className={o.touch}
                disabledFocusable={busy}
                // The place and the number of a thing are named to the Factory only where it may read them.
                onClick={() => choose((c) => ({ what: "requirement", objective: c.factory.reads && what !== "" ? t("today.work.objective", { what }) : "", drafted: null }))}
              >
                {t("today.work.draft")}
              </Button>
            )}
          </div>
        )}
        {theirs && d.company && i.kind === "pull_request" && i.prepared === null && <ReviewOffer />}
        <ProblemBar problem={problem} />
      </div>
      {asked?.what === "give" && <DelegateDialog item={i} choices={asked.choices} messages={messages} m={m} go={go} onClose={() => setAsked(null)} onDone={(word) => void done(word)} />}
      {asked?.what === "link" && <LinkDialog item={i} linked={now.flatMap((l) => (l.mission === null ? [] : [l.mission.id]))} onClose={() => setAsked(null)} onDone={(word) => void done(word)} />}
      {asked?.what === "requirement" && (
        <FactoryTransferDialog
          open
          initialObjective={asked.objective}
          drafted={asked.drafted}
          draftWith={(body, key) => today.draftRequirement(i.key, body, key).then((x) => x.requirement)}
          onClose={() => void done(null)}
        />
      )}
    </Section>
  );
}
