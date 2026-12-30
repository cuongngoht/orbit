// NEEDS ME: what waits for the owner's decision, each with what it is about and what can be done -- review a result, give
// information, settle a run or a delivery, and work that cannot go on: BLOCKED (retry it, or cancel it) or UNSCHEDULABLE
// (it can never start as configured: the numbers are said, and the ways out -- the employee's resources, the operator's
// authorization, or cancelling it). A decision is pinned to the version it was shown with.
//
// A question says who asked it -- read from its mission -- and, when it came from a part of a team, that its lead moved
// it up: what reaches the person from below is only what is theirs to decide. Its words are the server's, plain text.
//
// ACCEPTED WORK ITS DESK COULD NOT TAKE (0.8.2) opens the employee's desk, where it is published or let go. What was sent
// outside and nobody can tell the fate of (0.9.0) leads to its mission, where what is known of it stands.
//
// NOTICES (0.8.2) are apart from the decisions: a report delivered to the owner is read and marked as read, never
// decided, and never counted among what waits for a decision. A live re-read keeps the pages loaded and the place in the
// list; another tab or category is another read, never shown under this one.
//
// THE TEAM'S REVIEWS (0.8.2): beside the owner's own decisions (all, or the reviews), the hand-ins the team's leads
// review -- none waits for the owner, but each says why its review has not happened yet, and what the owner must decide
// first if anything -- and how much new work is held back for them (PendingReviews.tsx).
import { Badge, Button, Field, Link, MessageBar, MessageBarBody, Spinner, Tab, TabList, Text, Textarea, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { Clock16Regular } from "@fluentui/react-icons";
import { FriendlyErrorText } from "../../components/FriendlyError";
import { ShieldClearIcon } from "../../components/SectionIcons";
import { INBOX_CATEGORIES, INBOX_KIND_TEXT, NOTICE_KINDS, type ApprovalList, type ApprovalView, type Inbox, type InboxCategory, type InboxCounts, type InboxItem, type MissionDetail } from "@orbit-web/contracts";
import { useEffect, useState } from "react";
import { hrefOf, type OfficeGo, type OfficeKeep, type OfficeParams } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { get } from "../../services/api";
import { useAppEvent, useAppStream } from "../../services/events/AppEvents";
import { ApprovalCard } from "../governance/ApprovalCard";
import { office, useOfficeRead } from "./api";
import { usePagedList } from "./pagedList";
import { AsOf, Callout, EmptyState, ProblemBar, humanizeActor, useAction, useOfficeStyles, when } from "./parts";
import { PendingReviewsPanel } from "./PendingReviews";

type Go = OfficeGo;

const isNotice = (item: InboxItem): boolean => NOTICE_KINDS.includes(item.kind);

const OPERATOR_COMMAND = "node dist/cli/governance.js budget set";

const useStyles = makeStyles({
  cardAccent: { borderLeftWidth: "4px" },
  accentDanger: { borderLeftColor: tokens.colorPaletteRedBorder2 },
  accentImportant: { borderLeftColor: tokens.colorBrandStroke1 },
  accentWarning: { borderLeftColor: tokens.colorPaletteDarkOrangeBorder2 },
  accentClosed: { borderLeftColor: tokens.colorNeutralStroke1 },
  cmd: {
    paddingTop: "1px",
    paddingRight: "6px",
    paddingBottom: "1px",
    paddingLeft: "6px",
    borderRadius: "6px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
});

// What an open question's mission says of it: who asked, the lead who moved it up to the person (if one did), and the
// names of the assignments it refers to (an item's `waiting` may name one: `assignment:<id>` or `agent:employee:<id>`).
function useQuestion(item: InboxItem): { askedBy: string | null; movedUpBy: string | null; names: Map<string, string>; assignments: MissionDetail["assignments"] } | null {
  const asks = item.state === "open" && item.kind === "information" && item.assignmentId !== null;
  const needsEmployeeName = Boolean(item.waiting?.startsWith("agent:employee:"));
  const load = asks || needsEmployeeName;
  const mission = useResource<MissionDetail>(load ? () => office.mission(item.missionId) : null, [load, item.missionId]);
  const m = load ? mission.data : null;
  if (m === null) return null;
  const asked = asks ? m.clarifications.filter((c) => c.askerAssignmentId === item.assignmentId) : [];
  const c = asked.find((q) => q.state === "open") ?? asked.at(-1) ?? null;
  // The hop that brought it to the person, and the lead that had it just before.
  const up = c === null ? -1 : c.route.findIndex((h) => h.addressee === "owner");
  const lead = c !== null && up > 0 ? c.route[up - 1] : undefined;
  return {
    askedBy: asks ? (c?.askerName ?? m.assignments.find((a) => a.id === item.assignmentId)?.employeeName ?? null) : null,
    movedUpBy: !asks || lead === undefined ? null : (lead.addresseeName ?? ""),
    names: new Map(m.assignments.map((a) => [a.id, a.employeeName])),
    assignments: m.assignments,
  };
}

const ASSIGNMENT_REF = "assignment:";

function Item({ item, go, onDone }: { item: InboxItem; go: Go; onDone: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const [answer, setAnswer] = useState("");
  const question = useQuestion(item);
  // Who waits, by name: a reference to an assignment or employee is said by name when available.
  const waiting = item.waiting?.startsWith(ASSIGNMENT_REF)
    ? (question?.names.get(item.waiting.slice(ASSIGNMENT_REF.length)) ?? null)
    : item.waiting
      ? humanizeActor(item.waiting, question?.assignments ?? [], t).label
      : null;
  const version = item.pin.assignmentVersion;
  const command = (c: "cancel" | "retry" | "answer", body?: unknown) => {
    if (item.assignmentId === null || version === null) return;
    const assignment = item.assignmentId;
    void act.run(() => office.command(assignment, version, c, body)).then((ok) => ok && onDone());
  };
  // The employee who holds the work, found through the mission (an inbox item names the mission and the assignment).
  const editResources = () =>
    void act.run(async () => {
      const m = await office.mission(item.missionId);
      const a = m.assignments.find((x) => x.id === item.assignmentId) ?? m.assignments.find((x) => x.id === m.assignment.id);
      if (a) go("employee", a.employeeId, "resources");
    });
  // Accepted work its desk could not take is published or let go on the employee's desk (Governance › Employee desks);
  // when the work no longer names its employee, every desk is listed instead, each saying what is kept for it.
  const openDesk = () =>
    void act.run(async () => {
      const m = await office.mission(item.missionId);
      const a = m.assignments.find((x) => x.id === item.assignmentId);
      window.location.hash = hrefOf({ view: { view: "governance", page: "desks", item: a?.employeeId ?? null }, settings: null });
    });
  const open = item.state === "open";
  const notice = isNotice(item);
  const canCommand = item.assignmentId !== null && version !== null;
  const accent = !open || notice ? s.accentClosed : item.kind === "unschedulable" || item.kind === "blocked" ? s.accentDanger : item.kind === "acceptance" ? s.accentImportant : s.accentWarning;
  const acknowledge = () => void act.run(() => office.acknowledge(item.id)).then((ok) => ok && onDone());
  return (
    <li className={mergeClasses(o.card, s.cardAccent, accent)} aria-label={item.title}>
      <div className={o.between}>
        <div className={o.row}>
          <Badge appearance="tint" color={notice ? "informative" : item.kind === "unschedulable" || item.kind === "blocked" ? "danger" : item.kind === "acceptance" ? "important" : "warning"} style={{ borderRadius: "9999px" }}>
            {INBOX_KIND_TEXT[item.kind]}
          </Badge>
          <Text weight="semibold" size={300} className={o.wrap}>
            {item.title}
          </Text>
        </div>
        <Text size={200} className={o.muted}>
          {when(item.createdAt)}
          {item.deadline ? t("office.inbox.decideBy", { at: when(item.deadline) }) : ""}
        </Text>
      </div>
      {question?.askedBy && (
        <Text size={200} className={o.wrap}>
          {t("office.inbox.askedBy", { name: question.askedBy })}
          {question.movedUpBy !== null ? ` · ${question.movedUpBy === "" ? t("office.inbox.movedUpByItsLead") : t("office.inbox.movedUpBy", { lead: question.movedUpBy })}` : ""}
        </Text>
      )}
      <FriendlyErrorText raw={item.reason} />
      {waiting && (
        <Callout tone="info" icon={<Clock16Regular />}>
          {t("office.inbox.waiting", { what: waiting })}
        </Callout>
      )}
      {open && notice && (
        <Text size={200} className={o.muted}>
          {t("office.inbox.noticeNote")}
        </Text>
      )}
      {!open && (
        <div className={o.inset}>
          <Text size={200} className={o.muted}>
            {notice && item.state === "resolved" ? t("office.inbox.stateRead") : item.state === "resolved" ? t("office.inbox.stateResolved") : item.state === "expired" ? t("office.inbox.stateExpired") : t("office.inbox.stateWithdrawn")} {when(item.resolvedAt)}
            {item.resolution && !notice ? `: ${item.resolution}` : ""}
          </Text>
        </div>
      )}
      {open && item.kind === "unschedulable" && (
        <div className={o.inset}>
          <Text size={200}>
            {t("office.inbox.unschedulableAdviceBefore")}
            <code className={mergeClasses(o.mono, s.cmd)}>{OPERATOR_COMMAND}</code>
            {t("office.inbox.unschedulableAdviceAfter")}
          </Text>
        </div>
      )}
      {open && item.kind === "information" && canCommand && (
        <form
          className={mergeClasses(o.form, o.inset)}
          aria-label={t("office.inbox.answerFormAria", { title: item.title })}
          onSubmit={(e) => {
            e.preventDefault();
            command("answer", { answer: answer.trim() });
          }}
        >
          <Field label={t("office.mission.yourAnswer")} required>
            <Textarea value={answer} resize="vertical" onChange={(_, d) => setAnswer(d.value)} />
          </Field>
          <div>
            <Button type="submit" appearance="primary" disabled={act.busy || answer.trim() === ""}>
              {t("office.mission.sendAnswer")}
            </Button>
          </div>
        </form>
      )}
      <div className={o.divider} />
      <div className={o.between}>
        <div className={o.row}>
          {open && item.kind === "acceptance" && (
            <Button className={o.touch} appearance="primary" onClick={() => go("mission", item.missionId, "handoffs")}>
              {t("office.inbox.reviewResult")}
            </Button>
          )}
          {open && item.kind === "unschedulable" && (
            <Button className={o.touch} appearance="primary" disabled={act.busy} onClick={editResources}>
              {t("office.inbox.editResources")}
            </Button>
          )}
          {open && item.kind === "desk_publication" && (
            <Button className={o.touch} appearance="primary" disabled={act.busy} onClick={openDesk}>
              {t("office.inbox.openDesk")}
            </Button>
          )}
          {open && item.kind === "reconciliation" && (
            <Button className={o.touch} appearance="primary" onClick={() => go("mission", item.missionId)}>
              {t("office.inbox.settle")}
            </Button>
          )}
          {open && item.kind === "blocked" && (
            <Button className={o.touch} appearance="primary" disabled={act.busy || !canCommand} onClick={() => command("retry")}>
              {t("office.mission.action.retry")}
            </Button>
          )}
          {open && (item.kind === "unschedulable" || item.kind === "blocked") && (
            <Button className={o.touch} disabled={act.busy || !canCommand} onClick={() => command("cancel")}>
              {t("office.inbox.cancelWork")}
            </Button>
          )}
          {open && notice && (
            <Button className={o.touch} appearance="primary" disabled={act.busy} onClick={acknowledge}>
              {t("office.inbox.markRead")}
            </Button>
          )}
        </div>
        <Link className="orbit-target" as="button" onClick={() => go("mission", item.missionId)}>
          {t("office.assign.openWork")}
        </Link>
      </div>
      <ProblemBar problem={act.problem} onLoadLatest={onDone} />
    </li>
  );
}

function countsOf(data: Inbox): InboxCounts {
  if (data.counts !== undefined) return data.counts;
  const openItems = data.items.filter((i) => i.state === "open");
  const reviews = openItems.filter((i) => i.kind === "acceptance").length;
  const clarifications = openItems.filter((i) => i.kind === "information").length;
  const notices = openItems.filter((i) => NOTICE_KINDS.includes(i.kind)).length;
  const other = Math.max(0, data.open - reviews - clarifications);
  return { total: data.open, reviews, clarifications, other, notices };
}

// Whether an open item belongs to a category: `all` is every decision, notices apart.
function matchesCategory(item: InboxItem, category: InboxCategory): boolean {
  if (category === "notices") return isNotice(item);
  if (isNotice(item)) return false;
  if (category === "reviews") return item.kind === "acceptance";
  if (category === "clarifications") return item.kind === "information";
  if (category === "other") return item.kind !== "acceptance" && item.kind !== "information";
  return true;
}

const categoryOf = (v: string | undefined): InboxCategory => ((INBOX_CATEGORIES as readonly string[]).includes(v ?? "") ? (v as InboxCategory) : "all");

function Items({ first, state, category, go, onDone }: { first: Inbox; state: "open" | "history"; category: InboxCategory; go: Go; onDone: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: Inbox) => p.items,
    cursorOf: (p: Inbox) => p.nextCursor,
    fetchPage: (cursor, signal) => office.inbox(state, cursor, state === "open" ? category : "all", signal),
    idOf: (i: InboxItem) => i.id,
  });
  const items = state === "open" ? paged.items.filter((i) => i.state !== "open" || matchesCategory(i, category)) : paged.items;
  return (
    <>
      {items.length === 0 ? (
        <EmptyState
          icon={<ShieldClearIcon size={22} />}
          tone="success"
          title={state === "open" ? (category === "all" ? t("office.inbox.emptyOpenTitle") : category === "notices" ? t("office.inbox.emptyNoticesTitle") : t("office.inbox.emptyCategoryTitle")) : t("office.inbox.emptyHistoryTitle")}
          body={state === "open" ? (category === "all" ? t("office.inbox.emptyOpenBody") : category === "notices" ? t("office.inbox.emptyNoticesBody") : t("office.inbox.emptyCategoryBody")) : t("office.inbox.emptyHistoryBody")}
        />
      ) : (
        <ul className={o.list} aria-label={state === "open" ? t("office.inbox.listOpenAria") : t("office.inbox.listHistoryAria")}>
          {items.map((i) => (
            <Item key={i.id} item={i} go={go} onDone={onDone} />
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

// Read again as one is asked for, decided or taken back: what is approved here is what waits now.
function PendingApprovalsPanel({ onDecided }: { onDecided: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const { generation } = useAppStream();
  const pending = useResource<ApprovalView[]>((signal) => get<ApprovalList>("/api/governance/approvals?state=pending", signal).then((r) => r.approvals), [], { refreshKey: generation });
  useAppEvent("approval.changed", () => void pending.reload());
  const items = pending.data ?? [];
  if (pending.error !== null)
    return (
      <MessageBar intent="warning">
        <MessageBarBody>{t("office.inbox.approvals.unread", { error: pending.error })}</MessageBarBody>
      </MessageBar>
    );
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="inbox-pending-approvals-heading" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className={o.between}>
        <div className={o.row}>
          <Text as="h2" id="inbox-pending-approvals-heading" size={400} weight="semibold" className={o.headingReset}>
            {t("office.inbox.approvals.title")}
          </Text>
          <Badge appearance="tint" color="warning">
            {items.length}
          </Badge>
        </div>
        <Link href={hrefOf({ view: { view: "governance", page: "approvals", item: null }, settings: null })}>
          {t("office.inbox.approvals.all")}
        </Link>
      </div>
      {items.map((a) => (
        <ApprovalCard
          key={a.id}
          approval={a}
          onChanged={() => {
            void pending.reload();
            onDecided();
          }}
        />
      ))}
    </section>
  );
}

export function InboxPage({ go, keep, params = null }: { go: Go; keep?: OfficeKeep; params?: OfficeParams | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [state, setState] = useState<"open" | "history">("open");
  const [category, setCategory] = useState<InboxCategory>(() => categoryOf(params?.category));
  // The category shown is in the address, written in place: Back from a mission or a reload come back to it.
  useEffect(() => {
    keep?.({ category: category === "all" ? undefined : category });
  }, [category, keep]);
  // Another tab or category is another read: what is shown stays (the tabs and categories with it) until it answers.
  const inbox = useOfficeRead<Inbox>((signal) => office.inbox(state, null, state === "open" ? category : "all", signal), [state, category], ["inbox", "missions"], null, { keepPrevious: true, versionOf: (i) => i.version });
  const counts = inbox.data !== null ? countsOf(inbox.data) : null;
  return (
    <div className={o.page}>
      <div className={o.between}>
        <div className={o.tabStrip}>
          <TabList
            selectedValue={state}
            onTabSelect={(_, d) => {
              const next = d.value as "open" | "history";
              setState(next);
              if (next === "history") setCategory("all");
            }}
            aria-label={t("office.inbox.whichItemsAria")}
          >
            <Tab value="open">
              {t("office.inbox.tabOpen")}
              {inbox.data && state === "open" ? ` (${inbox.data.open})` : ""}
            </Tab>
            <Tab value="history">{t("office.inbox.tabHistory")}</Tab>
          </TabList>
        </div>
        <AsOf at={inbox.data?.asOf ?? null} refreshError={inbox.refreshError} />
      </div>
      {state === "open" && counts !== null && (counts.total > 0 || counts.notices > 0) && (
        <div className={o.row} role="group" aria-label={t("office.inbox.categoryAria")} style={{ gap: "6px", flexWrap: "wrap" }}>
          <Button size="small" appearance={category === "all" ? "primary" : "outline"} aria-pressed={category === "all"} onClick={() => setCategory("all")}>
            {t("office.inbox.catAll", { count: counts.total })}
          </Button>
          <Button size="small" appearance={category === "reviews" ? "primary" : "outline"} aria-pressed={category === "reviews"} onClick={() => setCategory("reviews")}>
            {t("office.inbox.catReviews", { count: counts.reviews })}
          </Button>
          <Button size="small" appearance={category === "clarifications" ? "primary" : "outline"} aria-pressed={category === "clarifications"} onClick={() => setCategory("clarifications")}>
            {t("office.inbox.catClarifications", { count: counts.clarifications })}
          </Button>
          {counts.other > 0 && (
            <Button size="small" appearance={category === "other" ? "primary" : "outline"} aria-pressed={category === "other"} onClick={() => setCategory("other")}>
              {t("office.inbox.catOther", { count: counts.other })}
            </Button>
          )}
          {(counts.notices > 0 || category === "notices") && (
            <Button size="small" appearance={category === "notices" ? "primary" : "outline"} aria-pressed={category === "notices"} onClick={() => setCategory("notices")}>
              {t("office.inbox.catNotices", { count: counts.notices })}
            </Button>
          )}
        </div>
      )}
      {state === "open" && (category === "all" || category === "other") && <PendingApprovalsPanel onDecided={() => void inbox.reload()} />}
      {inbox.data === null || !inbox.current ? (
        inbox.error ? (
          <MessageBar intent="error">
            <MessageBarBody>{inbox.error}</MessageBarBody>
          </MessageBar>
        ) : (
          <Spinner label={t("office.inbox.reading")} />
        )
      ) : (
        <Items key={`${state}:${category}`} first={inbox.data} state={state} category={category} go={go} onDone={() => void inbox.reload()} />
      )}
      {state === "open" && (category === "all" || category === "reviews") && <PendingReviewsPanel limit={5} go={go} />}
    </div>
  );
}
