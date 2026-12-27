// SOFTWARE FACTORY DELIVERY & REVIEW SUMMARY CARD:
// Prominently presents whose move is next and where each step stands (FactoryWay), where its pull request stands
// (FactoryPullRequest), what checked it at its provider (FactoryChecks), and authoritative control-plane Test & Verification
// Evidence (verdict, pass/fail/skip counts, executed commands, exit codes, verified commit/tree SHA, acceptance criteria).
// Rendered both on Mission Overview (FactoryOrderTimeline) and right above hand-in review controls on the Handoffs tab. All of
// it is the server's own summary of what is written down (`order.deliveryReview`).
import { Badge, MessageBar, MessageBarBody, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { CheckmarkCircle16Regular } from "@fluentui/react-icons";
import type { FactoryOrderView } from "@orbit-web/contracts";
import { officeHref } from "../../hooks/useHashRoute";
import type { Resource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { DELIVERY_TARGET_SHORT } from "./factoryApi";
import { FactoryChecks } from "./FactoryChecks";
import { FactoryPullRequest } from "./FactoryPullRequest";
import { FactoryWay } from "./FactoryWay";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  whole: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  // Beside its pull request where nothing else is; under the two where its checks are.
  across: { gridColumnStart: 1, gridColumnEnd: -1 },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "12px",
    "@media (max-width: 780px)": { gridTemplateColumns: "1fr" },
    minWidth: 0,
  },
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
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  titleRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
  },
  chips: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  checkList: {
    listStyleType: "none",
    marginTop: 0,
    marginBottom: 0,
    paddingLeft: 0,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
  },
  checkItem: {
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
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase100,
    overflowWrap: "anywhere",
  },
  cmdLine: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground2,
    paddingTop: "2px",
    paddingRight: "6px",
    paddingBottom: "2px",
    paddingLeft: "6px",
    borderRadius: "4px",
    overflowWrap: "anywhere",
  },
});

// `onChanged`: a person did something about the pull request, and the work order is read again.
export function FactoryDeliveryReviewCard({ order, onChanged, standalone = false }: { order: FactoryOrderView; onChanged: () => Promise<void>; standalone?: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { testEvidence: te, pullRequest, checks } = order.deliveryReview;
  const checked = checks.status !== "not_applicable";

  const panels = (
    <div className={s.grid} role="region" aria-label="Test evidence and pull request review">
      <FactoryPullRequest review={pullRequest} onChanged={onChanged} />
      {checked && <FactoryChecks review={checks} intentId={pullRequest.status === "opened" && pullRequest.may.includes("look") ? pullRequest.intentId : null} onChanged={onChanged} />}

      {/* Test & Verification Evidence */}
      <div className={mergeClasses(s.panel, checked && s.across)} aria-label="Test and verification evidence">
        <div className={s.head}>
          <span className={s.titleRow}>
            <CheckmarkCircle16Regular aria-hidden />
            <Text size={300} weight="semibold">
              Test &amp; Verification Evidence
            </Text>
          </span>
          <Badge
            size="small"
            appearance="tint"
            color={te.verdict === "PASS" ? "success" : te.verdict === "FAIL" ? "danger" : "informative"}
          >
            {te.verdict === "PASS" ? "Verified PASS" : te.verdict === "FAIL" ? "Verification FAIL" : "Pending"}
          </Badge>
        </div>

        {te.verdict !== "PENDING" ? (
          <Text size={200} weight="semibold">
            {te.passedCount} passed · {te.failedCount} failed · {te.skippedCount} skipped
            {te.receiptCount > 0 ? ` (${te.receiptCount} signed receipt${te.receiptCount === 1 ? "" : "s"})` : ""}
          </Text>
        ) : (
          <Text size={200} className={o.muted}>
            No control-plane verification receipt recorded yet.
          </Text>
        )}

        {(te.candidateRef || te.candidateCommit || te.candidateTree || te.suite) && (
          <Text size={100} className={o.muted}>
            {te.candidateRef ? (
              <>
                Branch <span className={s.mono}>{te.candidateRef}</span>
              </>
            ) : null}
            {te.candidateCommit ? (
              <>
                {te.candidateRef ? " · " : ""}Commit <span className={s.mono}>{te.candidateCommit.slice(0, 12)}</span>
              </>
            ) : null}
            {te.candidateTree ? (
              <>
                {te.candidateRef || te.candidateCommit ? " · " : ""}Tree <span className={s.mono}>{te.candidateTree.slice(0, 12)}</span>
              </>
            ) : null}
            {te.suite ? ` · ${te.suite}` : ""}
          </Text>
        )}

        {te.criteriaCovered.length > 0 && (
          <div className={s.chips} aria-label="Verified acceptance criteria">
            {te.criteriaCovered.map((ac) => (
              <Badge key={ac} size="small" appearance="outline" color={te.verdict === "PASS" ? "success" : "warning"}>
                {ac}
              </Badge>
            ))}
          </div>
        )}

        {te.checks.length > 0 && (
          <ul className={s.checkList} aria-label="Executed verification checks">
            {te.checks.slice(0, 8).map((c) => (
              <li key={`${c.name}:${c.outputDigest ?? ""}`} className={s.checkItem}>
                <div className={s.head}>
                  <span className={s.chips}>
                    <Text size={200} weight="semibold">
                      {c.name}
                    </Text>
                    {c.kind && (
                      <Badge size="small" appearance="outline">
                        {c.kind}
                      </Badge>
                    )}
                  </span>
                  <Badge size="small" appearance="tint" color={c.verdict === "PASS" ? "success" : "danger"}>
                    {c.verdict} · {c.passed}/{c.failed}/{c.skipped}
                  </Badge>
                </div>
                {c.command && (
                  <div className={s.cmdLine}>
                    $ {c.command}
                    {c.cwd ? ` (${c.cwd})` : ""}
                  </div>
                )}
                {(c.exitCode !== null || c.durationMs !== null || c.outputDigest !== null) && (
                  <Text size={100} className={o.muted}>
                    {[
                      c.exitCode !== null ? `exit ${c.exitCode}` : null,
                      c.durationMs !== null ? `${c.durationMs}ms` : null,
                      c.outputDigest ? `digest ${c.outputDigest}` : null,
                    ]
                      .filter((x) => x !== null)
                      .join(" · ")}
                  </Text>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  const content = (
    <div className={s.whole}>
      <FactoryWay review={order.deliveryReview} resultAt={standalone ? null : officeHref("mission", order.missionId, "handoffs")} />
      {panels}
    </div>
  );
  if (!standalone) return content;
  return (
    <section className={o.card} aria-label="Software Factory delivery review summary">
      <div className={s.head}>
        <Text as="h2" size={400} weight="semibold" className={o.headingReset}>
          Software Factory Delivery &amp; Review Evidence
        </Text>
        <Badge appearance="outline">{t("factory.order.target", { target: DELIVERY_TARGET_SHORT[order.deliveryTarget] })}</Badge>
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
