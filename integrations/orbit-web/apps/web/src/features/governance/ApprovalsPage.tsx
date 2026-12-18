// APPROVALS: the protected actions your account's agents, its external systems (or you) asked for, waiting for you to
// decide them -- you alone, the account's owner -- and what became of the decided ones. A push is carried out by Orbit
// Web the moment it is approved; an external system's request makes its mission the moment it is.
//
// (0.8.2) The list is read by state from the server, a page at a time, with a count of each state: one waiting is never
// pushed out of sight by newer ones (0.8.1 read the newest 200 and filtered them here). A link to one approval reads
// that approval, however old.
import { Button, Link, MessageBar, MessageBarBody, Spinner } from "@fluentui/react-components";
import type { ApprovalFilter, ApprovalList, ApprovalView } from "@orbit-web/contracts";
import { useState } from "react";
import { ApprovalsIcon, ShieldClearIcon } from "../../components/SectionIcons";
import { hrefOf } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { get } from "../../services/api";
import { useAppEvent } from "../../services/events/AppEvents";
import { usePagedList } from "../office/pagedList";
import { ApprovalCard, type ApprovalNames } from "./ApprovalCard";
import { Card, EmptyState, hasEmployeeRef, plural, useGovernanceNames, useParts, useWorkNames } from "./parts";

const PAGE = 50;

const FILTER_LABELS: Record<ApprovalFilter, MessageKey> = {
  pending: "governance.approvals.filter.pending",
  granted: "governance.approvals.filter.granted",
  consumed: "governance.approvals.filter.consumed",
  rejected: "governance.approvals.filter.rejected",
  expired: "governance.approvals.filter.expired",
  all: "governance.approvals.filter.all",
};
// The order the filters are offered in: what waits for you first.
const FILTERS: readonly ApprovalFilter[] = ["pending", "granted", "consumed", "rejected", "expired", "all"];

const listOf = (state: ApprovalFilter, cursor: string | null, signal?: AbortSignal): Promise<ApprovalList> =>
  get(`/api/governance/approvals?state=${state}&limit=${PAGE}${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`, signal);

// The names the cards show ids by, read only when a card names one.
function useNames(approvals: readonly ApprovalView[]): ApprovalNames {
  const employees = approvals.some(
    (a) =>
      a.requestedBy.includes("employee:") ||
      Object.entries(a.params).some(([k, v]) => ["employee", "employeeId", "targetEmployeeId", "fromEmployeeId"].includes(k) && typeof v === "string" && hasEmployeeRef(v)),
  );
  const intake = approvals.some((a) => a.requestedBy.startsWith("external:") || a.action === "enterprise.mission.create");
  const automation = approvals.some((a) => a.requestedBy.startsWith("system:automation:") || a.action === "automation.execute");
  const delivery = approvals.some((a) => a.action === "delivery.send");
  const office = useGovernanceNames(employees || intake || automation);
  const work = useWorkNames({ serviceAccounts: intake, templates: intake || automation, grants: automation, rules: automation, destinations: delivery });
  return {
    employees: office.employeeNames,
    departments: office.departmentNames,
    serviceAccounts: work.serviceAccountNames,
    templates: work.templateNames,
    grants: work.grantNames,
    rules: work.ruleNames,
    destinations: work.destinationNames,
  };
}

function One({ id }: { id: string }) {
  const { t } = useI18n();
  const s = useParts();
  const one = useResource<ApprovalView>(() => get(`/api/governance/approvals/${encodeURIComponent(id)}`), [id], { keepPrevious: false });
  const names = useNames(one.data === null ? [] : [one.data]);
  useAppEvent("approval.changed", () => void one.reload());
  const all = <Link href={hrefOf({ view: { view: "governance", page: "approvals", item: null }, settings: null })}>{t("governance.approvals.allLink")}</Link>;
  if (one.data === null)
    return one.error ? (
      <div className={s.page}>
        <MessageBar intent="error">
          <MessageBarBody>{one.errorCode === "not_found" ? t("governance.approvals.notFound") : one.error}</MessageBarBody>
        </MessageBar>
        {all}
      </div>
    ) : (
      <Spinner label={t("governance.approvals.reading")} />
    );
  return (
    <div className={s.page}>
      <div>{all}</div>
      <ApprovalCard approval={one.data} names={names} onChanged={one.set} />
    </div>
  );
}

function List() {
  const { t } = useI18n();
  const s = useParts();
  const [shown, setShown] = useState<ApprovalFilter>("pending");
  // Another state is another read: nothing of one state is shown as another's while it answers. The choices stay where
  // they are meanwhile, with the counts last read -- the one pressed keeps the keyboard's focus.
  const first = useResource<ApprovalList>((signal) => listOf(shown, null, signal), [shown], { keepPrevious: false });
  const [counts, setCounts] = useState<ApprovalList["counts"]>(undefined);
  const read = first.data?.counts;
  if (read !== undefined && read !== counts) setCounts(read);
  useAppEvent("approval.changed", () => void first.reload());
  const total = counts?.[shown] ?? first.data?.approvals.length;
  const label = total === undefined ? t("governance.approvals.reading") : plural(total, shown === "all" ? t("governance.approvals.countNounAll") : t("governance.approvals.countNounFiltered", { state: shown }));
  return (
    <div className={s.page}>
      <Card
        title={t("governance.approvals.title")}
        icon={<ApprovalsIcon size={18} />}
        tone="warning"
        description={label}
        actions={
          <div className={s.pillBar} role="group" aria-label={t("governance.approvals.showAria")}>
            {FILTERS.map((f) => {
              const count = counts?.[f] ?? 0;
              const text = t(FILTER_LABELS[f]);
              return (
                <Button key={f} size="small" shape="circular" appearance={shown === f ? "primary" : "subtle"} className={s.filterPill} aria-pressed={shown === f} onClick={() => setShown(f)}>
                  {count > 0 ? `${text} (${count})` : text}
                </Button>
              );
            })}
          </div>
        }
      >
        {first.data === null && (first.error ? <MessageBar intent="error"><MessageBarBody>{first.error}</MessageBarBody></MessageBar> : <Spinner label={t("governance.approvals.reading")} />)}
        {first.refreshError !== null && (
          <MessageBar intent="warning">
            <MessageBarBody>{first.refreshError}</MessageBarBody>
          </MessageBar>
        )}
        {first.data !== null && first.data.approvals.length === 0 && <EmptyState icon={<ShieldClearIcon size={22} />} tone="success" title={t("governance.approvals.emptyTitle")} body={t("governance.approvals.emptyBody")} />}
      </Card>
      {first.data !== null && <Shown key={shown} first={first.data} shown={shown} reload={() => void first.reload()} />}
    </div>
  );
}

// One state's approvals, a page at a time.
function Shown({ first, shown, reload }: { first: ApprovalList; shown: ApprovalFilter; reload: () => void }) {
  const { t } = useI18n();
  const paged = usePagedList(first, {
    itemsOf: (l: ApprovalList) => l.approvals,
    cursorOf: (l: ApprovalList) => l.nextCursor ?? null,
    fetchPage: (cursor, signal) => listOf(shown, cursor, signal),
    idOf: (a: ApprovalView) => a.id,
  });
  const approvals = paged.items;
  const names = useNames(approvals);
  return (
    <>
      {approvals.map((a) => (
        <ApprovalCard key={a.id} approval={a} names={names} onChanged={reload} />
      ))}
      {paged.error && (
        <MessageBar intent="error">
          <MessageBarBody>{paged.error}</MessageBarBody>
        </MessageBar>
      )}
      {paged.hasMore && (
        <div>
          <Button disabled={paged.loadingMore} onClick={paged.loadMore}>
            {paged.loadingMore ? t("governance.approvals.loadingMore") : t("governance.approvals.loadMore")}
          </Button>
        </div>
      )}
    </>
  );
}

export function ApprovalsPage({ item }: { item: string | null }) {
  return item !== null ? <One key={item} id={item} /> : <List />;
}
