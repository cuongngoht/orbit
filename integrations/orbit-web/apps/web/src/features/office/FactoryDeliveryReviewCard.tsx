// WHAT THE SOFTWARE FACTORY DELIVERS, AND WHAT PROVES IT: whose move is next and where each step stands (FactoryWay), its pull
// request (FactoryPullRequest), what checked it at its provider (FactoryChecks), and what was verified here -- the tests that
// were run on exactly which commit, by which commands, against which criteria. It stands on the mission's own page and right
// above where its result is accepted. All of it is the server's own summary of what is written down (`order.deliveryReview`).
import { Badge, MessageBar, MessageBarBody, Text, makeStyles, mergeClasses, shorthands, tokens, type BadgeProps } from "@fluentui/react-components";
import { CheckmarkCircle16Regular } from "@fluentui/react-icons";
import type { FactoryOrderView, FactoryTestCheckEvidence, FactoryTestEvidenceSummary } from "@orbit-web/contracts";
import { officeHref } from "../../hooks/useHashRoute";
import type { Resource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { FactoryChecks } from "./FactoryChecks";
import { Facts, type Fact } from "./FactoryParts";
import { FactoryPullRequest } from "./FactoryPullRequest";
import { FactoryWay } from "./FactoryWay";
import { short, useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  whole: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  // Beside its pull request where nothing else is; under the two where its checks are.
  across: { gridColumnStart: 1, gridColumnEnd: -1 },
  grid: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "12px", "@media (max-width: 780px)": { gridTemplateColumns: "1fr" }, minWidth: 0 },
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
  title: { display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 },
  chips: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", minWidth: 0 },
  list: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  check: {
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
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, overflowWrap: "anywhere" },
  command: { color: tokens.colorNeutralForeground2, backgroundColor: tokens.colorNeutralBackground2, paddingTop: "2px", paddingRight: "6px", paddingBottom: "2px", paddingLeft: "6px", borderRadius: "4px" },
});

const VERDICT_COLOR: Readonly<Record<FactoryTestEvidenceSummary["verdict"], BadgeProps["color"]>> = { PASS: "success", FAIL: "danger", PENDING: "informative" };

// One command that was run, and how it ended.
function Check({ c }: { c: FactoryTestCheckEvidence }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const ended = [
    c.passed + c.failed + c.skipped > 1 ? t("factory.verified.counts", { passed: c.passed, failed: c.failed, skipped: c.skipped }) : null,
    c.exitCode === null ? null : t("factory.verified.exit", { code: c.exitCode }),
    c.durationMs === null ? null : t("factory.verified.took", { seconds: (c.durationMs / 1000).toFixed(1) }),
    c.outputDigest === null ? null : t("factory.verified.output", { digest: c.outputDigest }),
  ].filter((x) => x !== null);
  return (
    <li className={s.check}>
      <div className={o.between}>
        <span className={s.chips}>
          <Text size={200} weight="semibold">
            {c.name}
          </Text>
          {c.kind !== null && (
            <Badge size="small" appearance="outline">
              {c.kind}
            </Badge>
          )}
        </span>
        <Badge size="small" appearance="tint" color={VERDICT_COLOR[c.verdict]}>
          {t(`factory.verdict.${c.verdict}`)}
        </Badge>
      </div>
      {c.command !== null && (
        <div className={mergeClasses(s.mono, s.command)}>
          $ {c.command}
          {c.cwd === null || c.cwd === "" ? "" : ` (${c.cwd})`}
        </div>
      )}
      {ended.length > 0 && (
        <Text size={200} className={o.muted}>
          {ended.join(", ")}
        </Text>
      )}
    </li>
  );
}

// `made`: the commit of its pull request, where that is another one than what was verified, with the very same tree.
function Verified({ te, across, made }: { te: FactoryTestEvidenceSummary; across: boolean; made: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const mono = (v: string | null): Fact[1] => <span className={s.mono}>{v}</span>;
  const facts: Fact[] = [
    ...(te.candidateRef === null ? [] : [[t("factory.verified.branch"), mono(te.candidateRef)] as const]),
    ...(te.candidateCommit === null ? [] : [[t("factory.verified.commit"), mono(short(te.candidateCommit))] as const]),
    ...(te.candidateTree === null ? [] : [[t("factory.verified.tree"), mono(short(te.candidateTree))] as const]),
    ...(te.suite === null ? [] : [[t("factory.verified.with"), te.suite] as const]),
  ];
  const receipts = te.receiptCount === 0 ? "" : ` (${t(te.receiptCount === 1 ? "factory.verified.receipts.one" : "factory.verified.receipts", { n: te.receiptCount })})`;
  return (
    <div className={mergeClasses(s.panel, across && s.across)} role="group" aria-label={t("factory.verified.title")}>
      <div className={o.between}>
        <span className={s.title}>
          <CheckmarkCircle16Regular aria-hidden />
          <Text size={300} weight="semibold">
            {t("factory.verified.title")}
          </Text>
        </span>
        <Badge size="small" appearance="tint" color={VERDICT_COLOR[te.verdict]}>
          {t(`factory.verdict.${te.verdict}`)}
        </Badge>
      </div>
      {te.verdict === "PENDING" ? (
        <Text size={200} className={o.muted}>
          {t("factory.verified.none")}
        </Text>
      ) : (
        <Text size={200} weight="semibold">
          {t("factory.verified.counts", { passed: te.passedCount, failed: te.failedCount, skipped: te.skippedCount })}
          {receipts}
        </Text>
      )}
      {facts.length > 0 && <Facts facts={facts} />}
      {made !== null && (
        <Text size={200} className={o.muted}>
          {t("factory.verified.made", { commit: short(made) })}
        </Text>
      )}
      {te.criteriaCovered.length > 0 && (
        <div className={s.chips} role="group" aria-label={t("factory.verified.criteria")}>
          {te.criteriaCovered.map((ac) => (
            <Badge key={ac} size="small" appearance="outline" color={te.verdict === "PASS" ? "success" : "warning"}>
              {ac}
            </Badge>
          ))}
        </div>
      )}
      {te.checks.length > 0 && (
        <ul className={s.list} aria-label={t("factory.verified.checks")}>
          {te.checks.map((c) => (
            <Check key={`${c.name}:${c.outputDigest ?? ""}`} c={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

// `onChanged`: a person did something about the pull request, and the work order is read again. `standalone`: it stands alone
// where the result is accepted, and not within what the Factory did.
export function FactoryDeliveryReviewCard({ order, onChanged, standalone = false }: { order: FactoryOrderView; onChanged: () => Promise<void>; standalone?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { testEvidence, pullRequest, checks, repairs } = order.deliveryReview;
  const checked = checks.status !== "not_applicable";
  const made = pullRequest.tree !== null && pullRequest.tree === testEvidence.candidateTree && pullRequest.headCommit !== testEvidence.candidateCommit ? pullRequest.headCommit : null;
  const content = (
    <div className={s.whole}>
      <FactoryWay review={order.deliveryReview} resultAt={standalone ? null : officeHref("mission", order.missionId, "handoffs")} />
      <div className={s.grid} role="region" aria-label={t("factory.review.about")}>
        <FactoryPullRequest review={pullRequest} onChanged={onChanged} />
        {checked && <FactoryChecks review={checks} intentId={pullRequest.status === "opened" && pullRequest.may.includes("look") ? pullRequest.intentId : null} repairs={repairs} onChanged={onChanged} />}
        <Verified te={testEvidence} across={checked} made={made} />
      </div>
    </div>
  );
  if (!standalone) return content;
  return (
    <section className={o.card} aria-labelledby="factory-review-heading">
      <div className={o.between}>
        <Text as="h2" id="factory-review-heading" size={400} weight="semibold" className={o.headingReset}>
          {t("factory.review.title")}
        </Text>
        <Badge appearance="outline">{t("factory.order.target", { target: t(`factory.target.${order.deliveryTarget}`) })}</Badge>
      </div>
      {content}
    </section>
  );
}

// What a read of a mission's work order that failed says: on the page of one that has none, nobody misses it.
export function OrderUnread({ error }: { error: string | null }) {
  const { t } = useI18n();
  if (error === null) return null;
  return (
    <MessageBar intent="warning">
      <MessageBarBody>{t("factory.order.unread", { error })}</MessageBarBody>
    </MessageBar>
  );
}

export function FactoryMissionDeliveryReview({ order }: { order: Resource<FactoryOrderView | null> }) {
  if (order.data === null) return <OrderUnread error={order.error} />;
  return <FactoryDeliveryReviewCard order={order.data} onChanged={order.reload} standalone />;
}
