// PENDING REVIEWS (0.8.2): every hand-in that waits for a decision across the office, as GET /api/reviews/pending reads
// it -- who decides it (the person, or the lead that gave the part), which revision, how long it has waited (the server's
// time of the read against the hand-in's, never this browser's clock), and where its review stands in the backend's own
// words: under way, held for resources (admission's reason), or waiting for a person (a paused or blocked lead, a lead
// that cannot work, a review that can never start as configured). Beside each, what a person must decide first (its
// open Needs me items), and the new work admission holds back so that these reviews start first: why that work stays
// queued. Nothing here decides or starts anything; every link opens the place where a person acts.
import { Badge, Button, Link, MessageBar, MessageBarBody, Spinner, Text, mergeClasses } from "@fluentui/react-components";
import { Clock16Regular, ErrorCircle16Regular, Info16Regular, Warning16Regular } from "@fluentui/react-icons";
import { INBOX_KIND_TEXT, type HeldNewWork, type InboxCategory, type InboxKind, type PendingReview, type PendingReviews, type ReviewStatusCode } from "@orbit-web/contracts";
import type { ReactElement } from "react";
import { ShieldClearIcon } from "../../components/SectionIcons";
import type { OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { office, useOfficeRead } from "./api";
import { durationText } from "./EmployeePerformanceTab";
import { AsOf, Callout, EmptyState, RUN_STATE_KEYS, useOfficeStyles, when } from "./parts";

type Tone = "info" | "warn" | "danger";

// How loud each standing is: what waits for a person is a warning, what nothing will move without one is danger, the rest
// goes on by itself.
const TONE: Record<ReviewStatusCode, Tone> = {
  owner_review: "warn",
  lead_unavailable: "danger",
  lead_ended: "danger",
  lead_paused: "warn",
  lead_blocked: "warn",
  unschedulable: "danger",
  reviewing: "info",
  lead_working: "info",
  waiting_for_resources: "info",
  requested: "info",
  lead_busy: "info",
  not_requested: "info",
};

const BADGE: Record<Tone, "warning" | "danger" | "informative"> = { info: "informative", warn: "warning", danger: "danger" };

const ICON: Record<Tone, ReactElement> = { info: <Info16Regular />, warn: <Warning16Regular />, danger: <ErrorCircle16Regular /> };

export const REVIEW_STATUS_KEYS: Record<ReviewStatusCode, MessageKey> = {
  owner_review: "office.reviews.status.owner_review",
  lead_unavailable: "office.reviews.status.lead_unavailable",
  lead_ended: "office.reviews.status.lead_ended",
  lead_paused: "office.reviews.status.lead_paused",
  lead_blocked: "office.reviews.status.lead_blocked",
  unschedulable: "office.reviews.status.unschedulable",
  reviewing: "office.reviews.status.reviewing",
  lead_working: "office.reviews.status.lead_working",
  waiting_for_resources: "office.reviews.status.waiting_for_resources",
  requested: "office.reviews.status.requested",
  lead_busy: "office.reviews.status.lead_busy",
  not_requested: "office.reviews.status.not_requested",
};

// Where a Needs me item of a kind is listed.
const categoryOf = (kind: InboxKind): InboxCategory => (kind === "acceptance" ? "reviews" : kind === "information" ? "clarifications" : "other");

// How long from `since` to the read, both the server's.
const waited = (since: string, asOf: string): string => durationText(Math.max(0, Date.parse(asOf) - Date.parse(since)));

export const isTeamReview = (r: PendingReview): boolean => r.reviewer.kind === "employee";

function ReviewItem({ review, asOf, go, compact }: { review: PendingReview; asOf: string; go: OfficeGo; compact: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const tone = TONE[review.status.code];
  const r = review.reviewer;
  const run = review.run;
  return (
    <li className={mergeClasses(o.card)} aria-label={review.title}>
      <div className={o.between}>
        <div className={o.row}>
          <Badge appearance="tint" color={BADGE[tone]} style={{ borderRadius: "9999px", flexShrink: 0 }}>
            {t(REVIEW_STATUS_KEYS[review.status.code])}
          </Badge>
          <Link className="orbit-target" as="button" style={{ fontWeight: 600 }} onClick={() => go("mission", review.missionId, "handoffs")}>
            {review.title}
          </Link>
        </div>
        <Text size={200} className={o.muted}>
          <Clock16Regular style={{ verticalAlign: "text-bottom", marginRight: "4px" }} aria-hidden />
          {t("office.reviews.waitingFor", { duration: waited(review.waitingSince, asOf) })}
        </Text>
      </div>
      <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
        {review.title !== review.missionTitle ? `${t("office.reviews.inMission", { mission: review.missionTitle })} · ` : ""}
        {review.handoff !== null ? t("office.reviews.handedInRevision", { name: review.producer.name, revision: review.handoff.revision }) : t("office.reviews.handedIn", { name: review.producer.name })}
        {" · "}
        {r.kind === "owner" ? (
          t("office.reviews.reviewerYou")
        ) : (
          <>
            {t("office.reviews.reviewer")}{" "}
            <Link as="button" onClick={() => go("employee", r.employeeId)}>
              {r.name}
            </Link>
          </>
        )}
      </Text>
      <Callout tone={tone} icon={ICON[tone]}>
        {review.status.text}
      </Callout>
      {!compact && run !== null && (
        <Text size={200} className={o.muted}>
          {run.waitingSince !== null && run.state !== "starting" && run.state !== "running" && run.state !== "unknown"
            ? t("office.reviews.runSince", { state: t(RUN_STATE_KEYS[run.state]), at: when(run.waitingSince) })
            : t("office.reviews.run", { state: t(RUN_STATE_KEYS[run.state]) })}
          {run.stopping ? t("office.reviews.runStopping") : ""}
        </Text>
      )}
      {review.needsPerson.length > 0 && (
        <div className={o.row} style={{ gap: "6px", flexWrap: "wrap" }}>
          <Text size={200} weight="semibold">
            {t("office.reviews.needsYouFirst")}
          </Text>
          {review.needsPerson.map((n) => (
            <Button key={n.itemId} size="small" appearance="outline" onClick={() => go("inbox", null, null, { category: categoryOf(n.kind) })}>
              {n.title === INBOX_KIND_TEXT[n.kind] ? n.title : `${INBOX_KIND_TEXT[n.kind]}: ${n.title}`}
            </Button>
          ))}
        </div>
      )}
      {r.kind === "owner" && (
        <div>
          <Button size="small" appearance="primary" onClick={() => go("mission", review.missionId, "handoffs")}>
            {t("office.reviews.reviewIt")}
          </Button>
        </div>
      )}
    </li>
  );
}

function HeldItem({ w, asOf, go }: { w: HeldNewWork; asOf: string; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <li className={o.card} aria-label={w.title}>
      <div className={o.between}>
        <Link className="orbit-target" as="button" style={{ fontWeight: 600 }} onClick={() => go("mission", w.missionId)}>
          {w.title}
        </Link>
        <Text size={200} className={o.muted}>
          {t("office.reviews.heldFor", { name: w.employeeName, duration: waited(w.since, asOf) })}
        </Text>
      </div>
      {w.title !== w.missionTitle && (
        <Text size={200} className={o.muted}>
          {t("office.reviews.inMission", { mission: w.missionTitle })}
        </Text>
      )}
      <Callout tone="info" icon={<Clock16Regular />}>
        {w.reason}
      </Callout>
    </li>
  );
}

// The whole list (Work › Reviews): every pending review, oldest first, and the new work held back for them.
function Full({ data, go }: { data: PendingReviews; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (data.total === 0 && data.heldTotal === 0) return <EmptyState icon={<ShieldClearIcon size={22} />} tone="success" title={t("office.reviews.emptyTitle")} body={t("office.reviews.emptyBody")} />;
  return (
    <>
      <Text weight="semibold" size={400}>
        {data.total === 1 ? t("office.reviews.totalOne") : t("office.reviews.total", { count: data.total })}
      </Text>
      {data.total > data.reviews.length && (
        <Text size={200} className={o.muted}>
          {t("office.reviews.shownOldest", { shown: data.reviews.length, total: data.total })}
        </Text>
      )}
      {data.reviews.length > 0 && (
        <ul className={o.list} aria-label={t("office.reviews.listAria")}>
          {data.reviews.map((r) => (
            <ReviewItem key={r.assignmentId} review={r} asOf={data.asOf} go={go} compact={false} />
          ))}
        </ul>
      )}
      {data.heldTotal > 0 && (
        <section className={o.stack} aria-label={t("office.reviews.heldListAria")}>
          <Text weight="semibold" size={400}>
            {t("office.reviews.heldTitle", { count: data.heldTotal })}
          </Text>
          <Text size={200} className={o.muted}>
            {t("office.reviews.heldSub")}
          </Text>
          {data.heldTotal > data.heldNewWork.length && (
            <Text size={200} className={o.muted}>
              {t("office.reviews.heldShownOldest", { shown: data.heldNewWork.length, total: data.heldTotal })}
            </Text>
          )}
          <ul className={o.list}>
            {data.heldNewWork.map((w) => (
              <HeldItem key={w.runId} w={w} asOf={data.asOf} go={go} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// A short part of it beside the person's own decisions (Needs me, the review lounge): the reviews the TEAM decides -- the
// person's own are already there, as decisions -- the first `limit` of them, and how much new work waits for them. Says
// nothing at all when nothing waits.
function Team({ data, limit, go }: { data: PendingReviews; limit: number; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const team = data.reviews.filter(isTeamReview);
  if (team.length === 0 && data.heldTotal === 0) return null;
  const shown = team.slice(0, limit);
  return (
    <section className={o.stack} aria-label={t("office.reviews.teamTitle", { count: team.length })}>
      <div className={o.between}>
        <Text weight="semibold" size={300}>
          {t("office.reviews.teamTitle", { count: team.length })}
        </Text>
        <Link as="button" onClick={() => go("work", "reviews")}>
          {t("office.reviews.seeAll")}
        </Link>
      </div>
      {shown.length > 0 && (
        <>
          <Text size={200} className={o.muted}>
            {t("office.reviews.teamSub")}
          </Text>
          <ul className={o.list} aria-label={t("office.reviews.listAria")}>
            {shown.map((r) => (
              <ReviewItem key={r.assignmentId} review={r} asOf={data.asOf} go={go} compact />
            ))}
          </ul>
        </>
      )}
      {team.length > shown.length && (
        <Text size={200} className={o.muted}>
          {t("office.reviews.moreTeam", { count: team.length - shown.length })}
        </Text>
      )}
      {data.heldTotal > 0 && (
        <Callout tone="info" icon={<Clock16Regular />}>
          {data.heldTotal === 1 ? t("office.reviews.heldCalloutOne") : t("office.reviews.heldCallout", { count: data.heldTotal })}
        </Callout>
      )}
    </section>
  );
}

// `limit` set: the team's part of it, beside the person's decisions; unset: the whole list, with its own "as of".
export function PendingReviewsPanel({ go, limit = null }: { go: OfficeGo; limit?: number | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const read = useOfficeRead<PendingReviews>((signal) => office.pendingReviews(signal), [], ["missions", "inbox", "roster"], null, { versionOf: (p) => p.version });
  if (read.data === null) {
    if (limit !== null) return null;
    return read.error ? (
      <MessageBar intent="error">
        <MessageBarBody>{read.error}</MessageBarBody>
      </MessageBar>
    ) : (
      <Spinner label={t("office.reviews.reading")} />
    );
  }
  if (limit !== null) return <Team data={read.data} limit={limit} go={go} />;
  return (
    <div className={o.stack}>
      <div className={o.between}>
        <span />
        <AsOf at={read.data.asOf} refreshError={read.refreshError} />
      </div>
      <Full data={read.data} go={go} />
    </div>
  );
}
