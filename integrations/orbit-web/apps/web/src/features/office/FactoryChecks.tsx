// WHAT CHECKED A DELIVERY AT ITS PROVIDER (0.9.0, ADR 0067 F8): each workflow or pipeline the project requires, with its last
// run on exactly the commit that was verified, what that run tested, and why one does not count that looks as if it did.
//
// Orbit Web reads them by itself for as long as something is to come. A person has them read now with one press, which
// writes nothing out there.
import { Badge, Button, Link, Text, makeStyles, mergeClasses, shorthands, tokens, type BadgeProps } from "@fluentui/react-components";
import { ClipboardCheckmark16Regular, Open16Regular } from "@fluentui/react-icons";
import type { FactoryChecksReview, FactoryCheckState, FactoryChecksStatus, FactoryCheckView, FactoryRepairsView } from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref, settingsHref } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { factoryApi } from "./factoryApi";
import { placeOf } from "./FactoryPullRequest";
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
  title: { display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 },
  list: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    paddingTop: "6px",
    paddingRight: "8px",
    paddingBottom: "6px",
    paddingLeft: "8px",
    borderRadius: "6px",
    backgroundColor: tokens.colorNeutralBackground1,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke3),
    minWidth: 0,
  },
  link: { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: tokens.fontSizeBase200, overflowWrap: "anywhere" },
  ways: { display: "flex", flexWrap: "wrap", gap: "4px 16px" },
});

const STATUS: Readonly<Record<FactoryChecksStatus, BadgeProps["color"]>> = {
  not_applicable: "informative",
  not_opened: "informative",
  not_configured: "danger",
  changed: "danger",
  closed: "danger",
  waiting: "brand",
  failed: "danger",
  unproven: "warning",
  passed: "success",
};
const STATE: Readonly<Record<FactoryCheckState, BadgeProps["color"]>> = { unread: "informative", missing: "informative", running: "brand", held: "warning", passed: "success", failed: "danger", unproven: "warning", other_version: "warning" };

// Its last run: which, at which try, and how far it is or how it ended, in its provider's own word.
function runText(c: FactoryCheckView, t: I18nContextValue["t"]): string | null {
  if (c.runNumber === null) return null;
  const which = (c.attempt ?? 1) > 1 ? t("factory.checks.runTry", { n: c.runNumber, attempt: c.attempt ?? 1 }) : t("factory.checks.run", { n: c.runNumber });
  return [which, c.said, c.at === null ? null : when(c.at)].filter((x) => x !== null).join(" · ");
}

// Of the checks that failed, what whoever mends the work is told: which, on what, where its run is, and what went wrong in it.
export const whatFailed = (c: FactoryChecksReview, t: I18nContextValue["t"]): string =>
  c.required
    .filter((x) => x.state === "failed")
    .flatMap((x) => [t("factory.revise.check", { name: x.name, commit: short(c.commit ?? ""), run: runText({ ...x, at: null }, t) ?? "", url: x.url ?? "" }), ...(x.failed === null ? [] : [t("factory.checks.failed", { said: x.failed })])])
    .join("\n");

function Check({ check: c }: { check: FactoryCheckView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const run = runText(c, t);
  const place = placeOf(c.url);
  return (
    <li className={s.item} aria-label={c.name}>
      <div className={s.head}>
        <Text size={200} weight="semibold" className={o.wrap}>
          {c.name}
        </Text>
        <Badge size="small" appearance="tint" color={STATE[c.state]}>
          {t(`factory.checks.state.${c.state}`)}
        </Badge>
      </div>
      {run !== null && <Text size={200}>{run}</Text>}
      {c.tested !== null && (
        <Text size={200} className={o.muted}>
          {t(`factory.checks.tested.${c.tested}`)}
        </Text>
      )}
      {c.why !== null && (
        <Text size={200} className={mergeClasses(o.wrap, c.state === "failed" ? o.muted : o.warn)}>
          {c.why}
        </Text>
      )}
      {c.failed !== null && (
        <Text size={200} className={o.wrap}>
          {t("factory.checks.failed", { said: c.failed })}
        </Text>
      )}
      {place !== null && (
        <div>
          <Link className={s.link} href={place.url} target="_blank" rel="noopener noreferrer">
            {t(`factory.checks.open.${place.at}`, { name: c.name })}
            <Open16Regular aria-hidden />
          </Link>
        </div>
      )}
    </li>
  );
}

// How often it was mended for them, and that it is no further before its owner has a word. (That nothing was to be mended yet
// is not worth a line.)
function Mended({ repairs: { made, most, over } }: { repairs: FactoryRepairsView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (made === 0 && over === null) return null;
  return (
    <>
      <Text size={200} className={o.muted}>
        {t("factory.checks.mended", { made, most })}
      </Text>
      {over !== null && (
        <Text size={200} className={mergeClasses(o.wrap, o.warn)}>
          {t("factory.checks.mendedOver", { why: over })}
        </Text>
      )}
    </>
  );
}

// `intentId`: of the pull request they are on (null: it cannot be asked about now). `repairs`: how often the work was mended for
// them (null: it was not to be). `onChanged`: what was read may have changed where the work stands, and it is read again.
export function FactoryChecks({ review: c, intentId, repairs, onChanged }: { review: FactoryChecksReview; intentId: string | null; repairs: FactoryRepairsView | null; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { busy, problem, run } = useAction();
  const [said, setSaid] = useState<string | null>(null);
  const look = async (): Promise<void> => {
    if (intentId === null) return;
    setSaid(null);
    await run(async () => {
      setSaid((await factoryApi.look(intentId)).said);
      await onChanged();
    });
  };
  return (
    <section className={s.panel} aria-label={t("factory.checks.title")}>
      <div className={s.head}>
        <span className={s.title}>
          <ClipboardCheckmark16Regular aria-hidden />
          <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
            {t("factory.checks.title")}
          </Text>
        </span>
        <Badge size="small" appearance="tint" color={STATUS[c.status]}>
          {t(`factory.checks.status.${c.status}`)}
        </Badge>
      </div>
      <Text size={200}>{t(`factory.checks.say.${c.status}`)}</Text>
      {c.why !== null && (
        <Text size={200} className={mergeClasses(o.wrap, o.danger)}>
          {c.why}
        </Text>
      )}
      {c.status === "not_configured" && (
        <div>
          <Link href={officeHref("company", "integrations")}>{t("factory.checks.name")}</Link>
        </div>
      )}
      {c.commit !== null && (
        <Text size={200} className={o.muted}>
          {t("factory.checks.commit", { commit: short(c.commit) })}
        </Text>
      )}
      {c.required.length > 0 && (
        <ul className={s.list} aria-label={t("factory.checks.required")}>
          {c.required.map((x) => (
            <Check key={x.workflowId} check={x} />
          ))}
        </ul>
      )}
      {repairs !== null && <Mended repairs={repairs} />}
      {c.problem !== null && (
        <Text size={200} className={mergeClasses(o.wrap, c.problem.passes ? o.warn : o.danger)}>
          {t("factory.checks.problem", { why: c.problem.why })}
        </Text>
      )}
      {c.problem?.passes === false && (
        <>
          <Text size={200}>{t("factory.checks.access")}</Text>
          <div className={s.ways}>
            <Link href={settingsHref("connectors")}>{t("factory.checks.connectors")}</Link>
            <Link href={officeHref("company", "repositories")}>{t("factory.checks.repositories")}</Link>
          </div>
        </>
      )}
      {(c.readAt !== null || c.nextAt !== null) && (
        <Text size={200} className={o.muted}>
          {[c.readAt === null ? null : t("factory.checks.readAt", { at: when(c.readAt) }), c.nextAt === null ? null : t("factory.checks.nextAt", { at: when(c.nextAt) })].filter((x) => x !== null).join(" ")}
        </Text>
      )}
      <div role="status">{said !== null && <Text size={200}>{said}</Text>}</div>
      <ProblemBar problem={problem} />
      {intentId !== null && (
        <div>
          <Button size="small" appearance="secondary" className={o.touch} disabledFocusable={busy} onClick={() => void look()}>
            {t("factory.checks.look")}
          </Button>
        </div>
      )}
    </section>
  );
}
