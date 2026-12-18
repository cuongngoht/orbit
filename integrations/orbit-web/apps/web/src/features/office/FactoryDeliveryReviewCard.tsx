// SOFTWARE FACTORY DELIVERY & REVIEW SUMMARY CARD:
// Prominently presents authoritative control-plane Test & Verification Evidence (verdict, pass/fail/skip counts,
// executed commands, exit codes, verified commit/tree SHA, acceptance criteria) alongside the Pull Request for Review
// (clickable PR link, branch head -> base, status/approval/error). Rendered both on Mission Overview (FactoryOrderTimeline)
// and right above hand-in review controls on the Handoffs tab.
import { Badge, Link, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { CheckmarkCircle16Regular, Code16Regular, Open16Regular, Warning16Regular } from "@fluentui/react-icons";
import type {
  FactoryDeliveryReviewView,
  FactoryOrderView,
  FactoryPullRequestReview,
  FactoryTestCheckEvidence,
  FactoryTestEvidenceSummary,
} from "@orbit-web/contracts";
import { useResource } from "../../hooks/useResource";
import { factoryApi } from "./factoryApi";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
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
  prLinkBox: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground1,
    ...shorthands.border("1px", "solid", tokens.colorBrandStroke2),
    minWidth: 0,
  },
  prLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    fontWeight: tokens.fontWeightSemibold,
    overflowWrap: "anywhere",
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

function isPrUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.startsWith("https://") && !trimmed.endsWith(".git") && /\/(pull|pullrequest)\/\d+(?:$|[/?#])/i.test(trimmed);
}

function prNumberOf(url: string): number | null {
  const m = /\/(?:pull|pullrequest)\/(\d+)(?:$|[/?#])/i.exec(url);
  return m && m[1] ? Number(m[1]) : null;
}

function splitOutsideBackticks(text: string): string[] {
  const parts: string[] = [];
  let inTick = false;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`") {
      inTick = !inTick;
      continue;
    }
    if (!inTick && text.startsWith(" | ", i)) {
      parts.push(text.slice(start, i));
      i += 2;
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseChecks(summary: string): FactoryTestCheckEvidence[] {
  const body = summary.replace(/^(?:PASS|FAIL)\s+on\s+[^:]+:\s*/i, "");
  if (body.trim().length === 0) return [];
  const out: FactoryTestCheckEvidence[] = [];
  for (const raw of splitOutsideBackticks(body)) {
    const match = /^(.+?)\s+\(([^)]+)\):\s+(PASS|FAIL)\s+\[(.+)\]$/.exec(raw.trim());
    if (!match) continue;
    const meta = match[4] ?? "";
    const num = (k: string) => {
      const m = new RegExp(`(?:^|,\\s*)${k}=(-?\\d+)(?:$|,)`).exec(meta);
      return m && m[1] !== undefined ? Number(m[1]) : null;
    };
    const strVal = (k: string) => {
      const m = new RegExp(`(?:^|,\\s*)${k}=([^,\`]+)(?:$|,)`).exec(meta);
      return m && m[1] ? m[1].trim() : null;
    };
    const cmd = /(?:^|,\s*)cmd=`([^`]*)`/.exec(meta)?.[1] ?? null;
    out.push({
      name: match[1]?.trim() ?? "",
      kind: match[2]?.trim() ?? null,
      command: cmd,
      cwd: strVal("cwd"),
      verdict: match[3] === "PASS" ? "PASS" : "FAIL",
      exitCode: num("exit"),
      durationMs: num("ms"),
      passed: num("pass") ?? 0,
      failed: num("fail") ?? 0,
      skipped: num("skip") ?? 0,
      outputDigest: strVal("digest"),
    });
  }
  return out;
}

// Uses server-provided `order.deliveryReview` when present, falling back gracefully for older records/fixtures.
export function deliveryReviewOf(order: FactoryOrderView): FactoryDeliveryReviewView {
  if (order.deliveryReview !== undefined) return order.deliveryReview;
  const receipts = order.verificationReceipts ?? [];
  const evidence = order.evidence ?? [];
  const checkpoints = order.checkpoints ?? [];
  const latestCp = checkpoints[0] ?? null;
  const pinnedTree = latestCp?.candidateTree ?? receipts[0]?.candidateTree ?? null;
  const matching = pinnedTree ? receipts.filter((r) => r.candidateTree === pinnedTree) : receipts;
  const passReceipts = matching.filter((r) => r.verdict === "PASS");
  const failReceipts = matching.filter((r) => r.verdict === "FAIL");
  const active = passReceipts.length > 0 ? passReceipts : failReceipts.length > 0 ? failReceipts : matching;
  const primary = active[0] ?? null;
  const verifyEv = evidence.find((e) => e.sourceKind === "control_plane.sandbox_verification");
  const checks: FactoryTestCheckEvidence[] =
    verifyEv !== undefined
      ? parseChecks(verifyEv.summary)
      : (primary?.executedTests ?? []).map((name) => ({
          name,
          kind: null,
          command: null,
          cwd: null,
          verdict: primary?.verdict === "PASS" ? "PASS" : "FAIL",
          exitCode: primary?.verdict === "PASS" ? 0 : null,
          durationMs: null,
          passed: primary?.executedTests.length === 1 ? primary.passedCount : primary?.verdict === "PASS" ? 1 : 0,
          failed: primary?.executedTests.length === 1 ? primary.failedCount : primary?.verdict === "PASS" ? 0 : 1,
          skipped: primary?.executedTests.length === 1 ? primary.skippedCount : 0,
          outputDigest: null,
        }));

  const testEvidence: FactoryTestEvidenceSummary = {
    verdict: passReceipts.length > 0 ? "PASS" : failReceipts.length > 0 ? "FAIL" : "PENDING",
    passedCount: primary?.passedCount ?? 0,
    failedCount: primary?.failedCount ?? 0,
    skippedCount: primary?.skippedCount ?? 0,
    receiptCount: active.length,
    criteriaCovered: [...new Set(active.map((r) => r.criterionKey))].sort(),
    suite: primary ? `${primary.suiteKey}@${primary.suiteVersion}` : null,
    candidateRef: checkpoints.find((c) => c.candidateRef !== null)?.candidateRef ?? null,
    baseCommit: latestCp?.baseCommit ?? primary?.sourceCommit ?? null,
    candidateCommit: checkpoints.find((c) => c.candidateCommit !== null)?.candidateCommit ?? null,
    candidateTree: pinnedTree,
    artifactHash: primary?.artifactHash ?? null,
    verifiedAt: primary?.verifiedAt ?? null,
    checks,
  };

  const prEv = evidence.find((e) => e.sourceKind === "factory.pull_request" && isPrUrl(e.redactedRef));
  const cpUrl = checkpoints.find((c) => isPrUrl(c.externalOpRef));
  const actionUrl = (order.actions as { operationKind?: string; providerTarget?: string; resultSummary?: { remoteRef?: unknown } | null }[]).find(
    (a) => a.operationKind === "pull_request" && isPrUrl(a.resultSummary?.remoteRef),
  );
  const url = prEv ? prEv.redactedRef : cpUrl?.externalOpRef ?? (actionUrl ? String(actionUrl.resultSummary?.remoteRef) : null);

  let pullRequest: FactoryPullRequestReview;
  if (url !== null && isPrUrl(url)) {
    pullRequest = {
      status: "opened",
      url,
      number: prNumberOf(url),
      title: null,
      target: actionUrl?.providerTarget ?? null,
      headBranch: testEvidence.candidateRef,
      baseBranch: null,
      approvalId: null,
      error: null,
    };
  } else if (checkpoints.some((c) => c.stage === "PR_AND_CI" && c.pendingDecisionKey !== null)) {
    const pending = checkpoints.find((c) => c.stage === "PR_AND_CI" && c.pendingDecisionKey !== null)!;
    pullRequest = {
      status: "pending_approval",
      url: null,
      number: null,
      title: null,
      target: null,
      headBranch: pending.candidateRef ?? testEvidence.candidateRef,
      baseBranch: null,
      approvalId: pending.pendingDecisionKey,
      error: null,
    };
  } else if (order.deliveryTarget === "LOCAL_VERIFIED") {
    pullRequest = {
      status: "not_applicable",
      url: null,
      number: null,
      title: null,
      target: null,
      headBranch: testEvidence.candidateRef,
      baseBranch: null,
      approvalId: null,
      error: null,
    };
  } else {
    pullRequest = {
      status: "not_opened",
      url: null,
      number: null,
      title: null,
      target: null,
      headBranch: testEvidence.candidateRef,
      baseBranch: null,
      approvalId: null,
      error: null,
    };
  }

  return {
    orderId: order.id,
    deliveryTarget: order.deliveryTarget,
    stage: order.stage,
    state: order.state,
    testEvidence,
    pullRequest,
  };
}

export function FactoryDeliveryReviewCard({ order, standalone = false }: { order: FactoryOrderView; standalone?: boolean }) {
  const o = useOfficeStyles();
  const s = useStyles();
  const review = deliveryReviewOf(order);
  const { testEvidence: te, pullRequest: pr } = review;

  const content = (
    <div className={s.grid} role="region" aria-label="Test evidence and pull request review">
      {/* Pull Request for Review */}
      <div className={s.panel} aria-label="Pull request for review">
        <div className={s.head}>
          <span className={s.titleRow}>
            <Code16Regular aria-hidden />
            <Text size={300} weight="semibold">
              Pull Request for Review
            </Text>
          </span>
          {pr.status === "opened" && (
            <Badge size="small" appearance="tint" color="success">
              {pr.number !== null ? `PR #${pr.number} · Ready` : "PR Ready"}
            </Badge>
          )}
          {pr.status === "pending_approval" && (
            <Badge size="small" appearance="tint" color="warning">
              Awaiting Approval
            </Badge>
          )}
          {pr.status === "failed" && (
            <Badge size="small" appearance="tint" color="danger">
              PR Failed
            </Badge>
          )}
          {pr.status === "not_applicable" && (
            <Badge size="small" appearance="tint" color="informative">
              Local Verified
            </Badge>
          )}
          {pr.status === "not_opened" && (
            <Badge size="small" appearance="tint" color="warning">
              Not Opened Yet
            </Badge>
          )}
        </div>

        {pr.status === "opened" && pr.url !== null && (
          <div className={s.prLinkBox}>
            {pr.title && (
              <Text size={200} weight="semibold">
                {pr.title}
              </Text>
            )}
            <Link className={s.prLink} href={pr.url} target="_blank" rel="noreferrer">
              Review Pull Request{pr.number !== null ? ` #${pr.number}` : ""} <Open16Regular aria-hidden />
            </Link>
            <Text size={100} className={s.mono}>
              {pr.url}
            </Text>
            {(pr.headBranch || pr.baseBranch || pr.target) && (
              <Text size={100} className={o.muted}>
                {pr.target ? `${pr.target}` : ""}
                {pr.target && pr.headBranch ? " · " : ""}
                {pr.headBranch ? (pr.baseBranch ? `${pr.headBranch} → ${pr.baseBranch}` : pr.headBranch) : ""}
              </Text>
            )}
          </div>
        )}

        {pr.status === "pending_approval" && (
          <>
            <Text size={200}>
              Pull request is prepared and waiting for owner approval{pr.approvalId ? ` (${pr.approvalId})` : ""}.
            </Text>
            {(pr.headBranch || pr.target) && (
              <Text size={100} className={o.muted}>
                {pr.target ?? ""}
                {pr.target && pr.headBranch ? " · " : ""}
                {pr.headBranch ? (pr.baseBranch ? `${pr.headBranch} → ${pr.baseBranch}` : pr.headBranch) : ""}
              </Text>
            )}
            <Link href="#/governance/approvals" inline>
              Open Governance → Approvals to approve PR
            </Link>
          </>
        )}

        {pr.status === "failed" && (
          <Text size={200} className={o.danger}>
            <Warning16Regular aria-hidden /> {pr.error ?? "Pull request creation failed."}
          </Text>
        )}

        {pr.status === "not_applicable" && (
          <Text size={200} className={o.muted}>
            Delivery target is <strong>LOCAL_VERIFIED</strong> — verified locally
            {pr.headBranch ? (
              <>
                {" "}
                on branch <span className={s.mono}>{pr.headBranch}</span>
              </>
            ) : null}
            , no remote pull request created.
          </Text>
        )}

        {pr.status === "not_opened" && (
          <Text size={200} className={o.muted}>
            No pull request has been opened yet for target <strong>{review.deliveryTarget}</strong>.
          </Text>
        )}
      </div>

      {/* Test & Verification Evidence */}
      <div className={s.panel} aria-label="Test and verification evidence">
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
                      <Badge size="extra-small" appearance="outline">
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

  if (!standalone) return content;
  return (
    <section className={o.card} aria-label="Software Factory delivery review summary">
      <div className={s.head}>
        <Text as="h2" size={400} weight="semibold" className={o.headingReset}>
          Software Factory Delivery &amp; Review Evidence
        </Text>
        <Badge appearance="outline">{order.deliveryTarget}</Badge>
      </div>
      {content}
    </section>
  );
}

export function FactoryMissionDeliveryReview({ missionId }: { missionId: string }) {
  const orders = useResource<FactoryOrderView[]>((signal) => factoryApi.listOrdersOptional(signal), [missionId]);
  const order = (orders.data ?? []).find((x) => x.missionId === missionId) ?? null;
  if (order === null) return null;
  return <FactoryDeliveryReviewCard order={order} standalone />;
}
