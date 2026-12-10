// THE WORK of the office: its missions, open or closed, each with who holds it and where it stands -- a queued one is
// marked as queued, behind its employee's current work, and one whose attempt waits to start says why in admission's
// words (new work held so that reviews start first links to those reviews). "Load more" reads the next page; a live
// re-read keeps the pages loaded (read again after the new first page) and the place in the list. Its third section
// (0.8.2) is every hand-in that waits for a review (PendingReviews.tsx). Each section is its own address
// (#/office/work[/closed|/reviews]).
import { Button, Link, MessageBar, MessageBarBody, Spinner, Tab, TabList, Text, mergeClasses } from "@fluentui/react-components";
import { ChevronRight16Regular, Clock16Regular, Warning16Regular } from "@fluentui/react-icons";
import { WorkMissionIcon } from "../../components/SectionIcons";
import { ASSIGNMENT_STATE_TEXT, type MissionList, type MissionSummary } from "@orbit-web/contracts";
import { useState } from "react";
import { isWorkSection, type OfficeGo, type WorkSection } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { office, useOfficeRead } from "./api";
import { usePagedList } from "./pagedList";
import { AsOf, Callout, EmployeeAvatar, EmptyState, StateBadge, useOfficeStyles, when } from "./parts";
import { PendingReviewsPanel } from "./PendingReviews";
import { QueuedBehindCallout } from "./QueuedBehindCallout";

type Go = OfficeGo;

function Row({ m, go }: { m: MissionSummary; go: Go }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const a = m.assignment;
  return (
    <li className={mergeClasses(o.card, o.cardInteractive)}>
      <div className={o.between}>
        <div className={o.row}>
          <StateBadge text={a.state === "QUEUED" ? t("office.work.rowTitle") : ASSIGNMENT_STATE_TEXT[a.state]} state={a.state} />
          <Link className="orbit-target" as="button" style={{ fontWeight: 600 }} onClick={() => go("mission", m.id)}>
            {m.title}
          </Link>
        </div>
        <div className={o.row}>
          <Text size={200} className={o.muted}>
            {t("office.work.updated", { at: when(m.updatedAt) })}
          </Text>
          <Button size="small" appearance={a.state === "AWAITING_ACCEPTANCE" || a.state === "REVIEWING" ? "primary" : "subtle"} icon={<ChevronRight16Regular />} iconPosition="after" onClick={() => go("mission", m.id)}>
            {a.state === "AWAITING_ACCEPTANCE" || a.state === "REVIEWING" ? t("office.work.reviewAction") : t("office.work.openAction")}
          </Button>
        </div>
      </div>
      <div className={o.row}>
        <EmployeeAvatar name={a.employeeName} size="sm" />
        <Text size={200} className={o.muted}>
          {a.state === "QUEUED" ? t("office.work.queuedFor", { name: a.employeeName }) : t("office.work.heldBy", { name: a.employeeName })}
          {m.deadline ? t("office.work.due", { at: when(m.deadline) }) : ""}
          {m.nextAction ? t("office.work.next", { next: m.nextAction }) : ""}
        </Text>
      </div>
      {a.state === "QUEUED" && m.queuedBehind && <QueuedBehindCallout employeeName={a.employeeName} queuedBehind={m.queuedBehind} go={go} />}
      {a.state === "ASSIGNED" && m.admission?.waitingCode === "reserved_for_reviews" && (
        <Callout tone="info" icon={<Clock16Regular />}>
          {t("office.work.heldForReviews")}{" "}
          <Link as="button" onClick={() => go("work", "reviews")}>
            {t("office.work.seeReviews")}
          </Link>
        </Callout>
      )}
      {a.reason && (
        <Callout tone="warn" icon={<Warning16Regular />}>
          {a.reason}
        </Callout>
      )}
    </li>
  );
}

function Missions({ first, state, go }: { first: MissionList; state: "open" | "closed"; go: Go }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const paged = usePagedList(first, {
    itemsOf: (l: MissionList) => l.missions,
    cursorOf: (l: MissionList) => l.nextCursor,
    fetchPage: (cursor, signal) => office.missions(state, cursor, signal),
    idOf: (m: MissionSummary) => m.id,
  });
  const missions = paged.items;
  return (
    <>
      {missions.length === 0 ? (
        <EmptyState
          icon={<WorkMissionIcon size={22} />}
          tone="teal"
          title={state === "open" ? t("office.work.emptyOpen") : t("office.work.emptyClosed")}
          action={
            state === "open" ? (
              <Button appearance="primary" onClick={() => go("workforce")}>
                {t("office.work.goToOverview")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className={o.list} aria-label={state === "open" ? t("office.work.openListAria") : t("office.work.closedListAria")}>
          {missions.map((m) => (
            <Row key={m.id} m={m} go={go} />
          ))}
        </ul>
      )}
      {paged.error && (
        <MessageBar intent="error">
          <MessageBarBody>{paged.error}</MessageBarBody>
        </MessageBar>
      )}
      {paged.hasMore && (
        <div>
          <Button disabled={paged.loadingMore} onClick={paged.loadMore}>
            {paged.loadingMore ? t("office.overview.loading") : t("office.overview.loadMore")}
          </Button>
        </div>
      )}
    </>
  );
}

function MissionLists({ state, go }: { state: "open" | "closed"; go: Go }) {
  const { t } = useI18n();
  // The other tab is another read: what is shown stays until it answers, and is never shown as the other's.
  const list = useOfficeRead<MissionList>((signal) => office.missions(state, null, signal), [state], ["missions"], null, { keepPrevious: true, versionOf: (l) => l.version });
  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <AsOf at={list.data?.asOf ?? null} refreshError={list.refreshError} />
      </div>
      {list.data === null || !list.current ? (
        list.error ? (
          <MessageBar intent="error">
            <MessageBarBody>{list.error}</MessageBarBody>
          </MessageBar>
        ) : (
          <Spinner label={t("office.work.reading")} />
        )
      ) : (
        <Missions key={state} first={list.data} state={state} go={go} />
      )}
    </>
  );
}

// `section` is the address's (#/office/work[/<section>]); a tab chosen here is shown at once and written to the address,
// and an address that changes (Back, a link) shows its section.
export function WorkPage({ go, section = null }: { go: Go; section?: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const wanted: WorkSection = isWorkSection(section) ? section : "open";
  const [shown, setShown] = useState<{ from: WorkSection; section: WorkSection }>({ from: wanted, section: wanted });
  if (shown.from !== wanted) setShown({ from: wanted, section: wanted });
  const choose = (next: WorkSection) => {
    setShown({ from: wanted, section: next });
    go("work", next === "open" ? null : next);
  };
  return (
    <div className={o.page}>
      <div className={o.between}>
        <div className={o.tabStrip}>
          <TabList selectedValue={shown.section} onTabSelect={(_, d) => choose(d.value as WorkSection)} aria-label={t("office.work.whichWorkAria")}>
            <Tab value="open">{t("office.work.tabOpen")}</Tab>
            <Tab value="closed">{t("office.work.tabClosed")}</Tab>
            <Tab value="reviews">{t("office.work.tabReviews")}</Tab>
          </TabList>
        </div>
      </div>
      {shown.section === "reviews" ? <PendingReviewsPanel go={go} /> : <MissionLists state={shown.section} go={go} />}
    </div>
  );
}
