// WHERE A WORK ORDER'S PULL REQUEST STANDS, AND WHAT A PERSON MAY DO ABOUT IT (0.9.0, ADR 0067 F8): the one place it is dealt
// with. Governance is where it is approved; every other page leads here.
//
// What is said here is the server's own standing of it, never read out of a sentence. Two of the acts write nothing outside:
// looking there now, and leaving it. Going on with it may, so what it would do is said first, and done once they say so again.
import { Badge, Button, Field, Input, Link, Text, makeStyles, mergeClasses, shorthands, tokens, type BadgeProps } from "@fluentui/react-components";
import { BranchFork16Regular, Open16Regular } from "@fluentui/react-icons";
import type { FactoryPullRequestAct, FactoryPullRequestAnswer, FactoryPullRequestReview } from "@orbit-web/contracts";
import { useRef, useState } from "react";
import { hrefOf } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { AskAgain } from "../today/AskAgain";
import { useGoesOn } from "../today/keyboard";
import { factoryApi } from "./factoryApi";
import { ProblemBar, short, useAction, useOfficeStyles, when } from "./parts";

const useStyles = makeStyles({
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  title: { display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0, outlineStyle: "none" },
  link: { display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: tokens.fontWeightSemibold, overflowWrap: "anywhere" },
  facts: { display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "3px 12px", marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, fontSize: tokens.fontSizeBase200 },
  fact: { marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, overflowWrap: "anywhere", minWidth: 0 },
  // A commit is read as one word: its line breaks beside it, never within it.
  commits: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  acts: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
});

type Word = Exclude<FactoryPullRequestReview["status"], "opened"> | "opened" | "merged" | "closed";
const COLOR: Readonly<Record<Word, BadgeProps["color"]>> = {
  not_applicable: "informative",
  not_opened: "informative",
  pending_approval: "warning",
  opening: "brand",
  opened: "success",
  merged: "success",
  closed: "subtle",
  unknown: "warning",
  needs_you: "danger",
  outdated: "subtle",
  failed: "danger",
};

// One that is out there is called by what became of it there.
const wordOf = (pr: FactoryPullRequestReview): Word => (pr.status === "opened" && pr.state !== null && pr.state !== "open" ? pr.state : pr.status);

const sayOf = (pr: FactoryPullRequestReview): MessageKey => {
  const word = wordOf(pr);
  return word === "opening" ? (pr.branchOut ? "factory.pr.say.pullNext" : "factory.pr.say.branchNext") : `factory.pr.say.${word}`;
};

// An address is a link only at the provider's own.
const HOSTS: Readonly<Record<string, "github" | "azure">> = { "github.com": "github", "dev.azure.com": "azure" };
export function placeOf(url: string | null): { url: string; at: "github" | "azure" } | null {
  if (url === null || !URL.canParse(url)) return null;
  const { protocol, host } = new URL(url);
  const at = HOSTS[host];
  return protocol === "https:" && at !== undefined ? { url, at } : null;
}

// As its provider writes it: #12 on GitHub, !45 in Azure DevOps.
const labelOf = (number: number | null, url: string): string => (number === null ? "" : `${placeOf(url)?.at === "azure" ? "!" : "#"}${number}`);

function PullLink({ url, number, plain = false }: { url: string; number: number | null; plain?: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  const place = placeOf(url);
  const label = labelOf(number, url);
  if (place === null) return <Text size={200}>{label === "" ? url : label}</Text>;
  return (
    <Link className={plain ? undefined : s.link} inline={plain} href={place.url} target="_blank" rel="noopener noreferrer">
      {plain ? label : t(`factory.pr.open.${place.at}`, { label })}
      {!plain && <Open16Regular aria-hidden />}
    </Link>
  );
}

// What is asked before it is done, and what is done at once.
type Asked = "again" | "stop" | "cancel";
const isAsked = (act: FactoryPullRequestAct): act is Asked => act === "again" || act === "stop" || act === "cancel";

function act(what: FactoryPullRequestAct, pr: FactoryPullRequestReview, why: string): Promise<FactoryPullRequestAnswer> {
  const [proposal, intent] = [pr.proposalId ?? "", pr.intentId ?? ""];
  if (what === "look") return factoryApi.look(intent);
  if (what === "cancel") return factoryApi.callOff(proposal, why);
  return what === "propose" ? factoryApi.proposeAgain(proposal) : factoryApi.decide(intent, what);
}

// One that is open is read together with what checks it, and that is asked for there (FactoryChecks).
const offered = (pr: FactoryPullRequestReview): readonly FactoryPullRequestAct[] => (pr.status === "opened" ? pr.may.filter((what) => what !== "look") : pr.may);

const earlierText = (state: FactoryPullRequestReview["earlier"][number]["state"], t: I18nContextValue["t"]): string => t(state === "open" ? "factory.pr.state.opened" : `factory.pr.state.${state}`).toLowerCase();

export function FactoryPullRequest({ review: pr, onChanged }: { review: FactoryPullRequestReview; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { busy, problem, setProblem, run } = useAction();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [why, setWhy] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  // What was pressed may be gone with what it did: the keyboard goes on from the panel's title.
  const title = useRef<HTMLSpanElement>(null);
  const goesOn = useGoesOn(() => title.current);
  const word = wordOf(pr);
  const may = offered(pr);
  const go = async (what: FactoryPullRequestAct): Promise<void> => {
    setSaid(null);
    const done = await run(async () => {
      const answer = await act(what, pr, why.trim());
      setSaid(answer.said);
      await onChanged();
    });
    if (!done) return;
    setAsked(null);
    setWhy("");
    goesOn();
  };
  return (
    <section className={s.panel} aria-label={t("factory.pr.title")}>
      <div className={s.head}>
        <span ref={title} tabIndex={-1} className={s.title}>
          <BranchFork16Regular aria-hidden />
          <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
            {t("factory.pr.title")}
          </Text>
        </span>
        <Badge size="small" appearance="tint" color={COLOR[word]}>
          {t(`factory.pr.state.${word}`)}
        </Badge>
      </div>
      {pr.title !== null && (
        <div className={s.acts}>
          <Text size={200} weight="semibold" className={o.wrap}>
            {pr.title}
          </Text>
          {pr.draft && (
            <Badge size="small" appearance="outline">
              {t("factory.pr.draft")}
            </Badge>
          )}
        </div>
      )}
      <Text size={200}>{t(sayOf(pr))}</Text>
      {pr.reason !== null && (
        <Text size={200} className={mergeClasses(o.wrap, word === "needs_you" || word === "failed" ? o.danger : o.muted)}>
          {pr.reason}
        </Text>
      )}
      {pr.url !== null && (
        <div>
          <PullLink url={pr.url} number={pr.number} />
        </div>
      )}
      {pr.status === "pending_approval" && pr.approvalId !== null && (
        <div>
          <Link href={hrefOf({ view: { view: "governance", page: "approvals", item: pr.approvalId }, settings: null })}>{t("factory.pr.approval")}</Link>
        </div>
      )}
      {pr.target !== null && (
        <dl className={s.facts}>
          <dt className={o.muted}>{t("factory.pr.where")}</dt>
          <dd className={s.fact}>
            {pr.target}
            {pr.headBranch !== null && pr.baseBranch !== null && ` · ${t("factory.pr.branches", { head: pr.headBranch, base: pr.baseBranch })}`}
          </dd>
          {pr.headCommit !== null && (
            <>
              <dt className={o.muted}>{t("factory.pr.commit")}</dt>
              <dd className={mergeClasses(s.fact, s.commits)}>{t("factory.pr.commitOn", { commit: short(pr.headCommit), tree: short(pr.tree ?? ""), base: short(pr.baseCommit) })}</dd>
            </>
          )}
          {pr.earlier.length > 0 && (
            <>
              <dt className={o.muted}>{t("factory.pr.earlier")}</dt>
              <dd className={s.fact}>
                {pr.earlier.map((e, i) => (
                  <span key={e.url}>
                    {i > 0 && ", "}
                    <PullLink url={e.url} number={e.number} plain /> ({earlierText(e.state, t)})
                  </span>
                ))}
              </dd>
            </>
          )}
        </dl>
      )}
      {pr.automatic && (
        <Text size={200} className={o.muted}>
          {t("factory.pr.automatic")}
        </Text>
      )}
      {pr.nextAt !== null && (
        <Text size={200} className={o.muted}>
          {t("factory.pr.nextAt", { at: when(pr.nextAt) })}
        </Text>
      )}
      <div role="status">{said !== null && <Text size={200}>{said}</Text>}</div>
      {asked === null && <ProblemBar problem={problem} />}
      {may.length > 0 && (
        <div className={s.acts}>
          {may.map((what) => (
            <Button
              key={what}
              size="small"
              className={o.touch}
              appearance={what === "propose" || what === "look" ? "secondary" : "outline"}
              disabledFocusable={busy}
              onClick={() => {
                setProblem(null);
                if (isAsked(what)) setAsked(what);
                else void go(what);
              }}
            >
              {t(`factory.pr.act.${what}`)}
            </Button>
          ))}
        </div>
      )}
      {asked !== null && (
        <AskAgain
          title={t(`factory.pr.ask.${asked}.title`)}
          what={t(`factory.pr.ask.${asked}.what`, { target: pr.target ?? "", branch: pr.headBranch ?? "" })}
          go={t(`factory.pr.ask.${asked}.go`)}
          keep={t("factory.pr.notNow")}
          busy={busy}
          problem={problem}
          onGo={() => void go(asked)}
          onKeep={() => {
            setProblem(null);
            setAsked(null);
          }}
        >
          {asked === "cancel" && (
            <Field label={t("factory.pr.ask.cancel.why")}>
              <Input value={why} maxLength={500} onChange={(_, d) => setWhy(d.value)} />
            </Field>
          )}
        </AskAgain>
      )}
    </section>
  );
}
