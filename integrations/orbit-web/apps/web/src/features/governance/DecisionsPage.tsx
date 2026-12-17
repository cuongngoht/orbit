// POLICY DECISIONS: every decision your account's policy made, newest first -- who asked (you, one of your agents,
// nobody verified), for what, under which revision and override, what it answered and why, and where it is held
// (boundary, control, runtime). Each is an audit record: its id opens it in the audit timeline.
import { Button, MessageBar, MessageBarBody, SearchBox, Spinner, Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { DecisionsIcon } from "../../components/SectionIcons";
import type { DecisionList } from "@orbit-web/contracts";
import { useState } from "react";
import type { GovernancePage } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type MessageKey } from "../../i18n";
import { get } from "../../services/api";
import { useAppEvent } from "../../services/events/AppEvents";
import { humanActionDescription, humanActionLabel, humanEnforcement, humanReasonSummary } from "./humanize";
import { Card, EmptyState, Word, hasEmployeeRef, principalOf, resourceOf, short, useGovernanceNames, useParts, when } from "./parts";

const VERDICTS: ReadonlyArray<{ value: string; labelKey: MessageKey }> = [
  { value: "", labelKey: "governance.decisions.verdict.all" },
  { value: "allow", labelKey: "governance.decisions.verdict.allow" },
  { value: "require_approval", labelKey: "governance.decisions.verdict.require_approval" },
  { value: "deny", labelKey: "governance.decisions.verdict.deny" },
];

const useStyles = makeStyles({
  table: { minWidth: "960px" },
  nowrap: { whiteSpace: "nowrap" },
  actionTitle: { fontWeight: tokens.fontWeightSemibold, overflowWrap: "anywhere" },
  techCode: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3, overflowWrap: "anywhere" },
  resourceText: { maxWidth: "260px", overflowWrap: "anywhere", fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  whyCell: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "4px", minWidth: "240px" },
  whyText: { whiteSpace: "normal", overflowWrap: "break-word" },
  recordBtn: { minHeight: "24px", paddingTop: "1px", paddingBottom: "1px" },
  verdictBar: {
    "@media (max-width: 639px)": {
      display: "grid",
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      width: "100%",
    },
  },
});

export function DecisionsPage({ go }: { go: (page: GovernancePage, item?: string | null) => void }) {
  const { t } = useI18n();
  const s = useParts();
  const st = useStyles();
  const { isMobile } = useViewport();
  const [verdict, setVerdict] = useState("");
  const [query, setQuery] = useState("");
  const list = useResource<DecisionList>(() => get(`/api/governance/decisions?limit=200${verdict ? `&verdict=${verdict}` : ""}`), [verdict]);
  useAppEvent("governance.changed", (e) => e.data.area === "audit" && void list.reload());
  const needsNames = (list.data?.decisions ?? []).some((d) => hasEmployeeRef(d.agentId ?? d.principalId) || hasEmployeeRef(d.resource));
  const { employeeNames, departmentNames, settled: namesSettled } = useGovernanceNames(true);
  const q = query.trim().toLowerCase();
  const shown = (list.data?.decisions ?? []).filter((d) => {
    if (q === "") return true;
    const who = principalOf(d.principalType, d.principalId, d.agentId, employeeNames).toLowerCase();
    const resLabel = resourceOf(d.resource, employeeNames, departmentNames).label.toLowerCase();
    const actionLabel = humanActionLabel(d.action).toLowerCase();
    const reasonLabel = humanReasonSummary(d.reasonCodes, d.matchedRules).toLowerCase();
    return (
      d.action.toLowerCase().includes(q) ||
      actionLabel.includes(q) ||
      d.resource.toLowerCase().includes(q) ||
      resLabel.includes(q) ||
      who.includes(q) ||
      reasonLabel.includes(q) ||
      d.reasonCodes.some((r) => r.toLowerCase().includes(q)) ||
      d.matchedRules.some((r) => r.toLowerCase().includes(q))
    );
  });
  return (
    <div className={s.page}>
      <Card
        title={t("governance.decisions.title")}
        description={t("governance.decisions.subtitle")}
        icon={<DecisionsIcon size={18} />}
        tone="brand"
        actions={
          <div className={s.row} style={{ width: isMobile ? "100%" : undefined }}>
            <SearchBox
              size="small"
              style={{ width: isMobile ? "100%" : "220px", minWidth: 0 }}
              placeholder={t("governance.decisions.searchPlaceholder")}
              aria-label={t("governance.decisions.searchAria")}
              value={query}
              onChange={(_, d) => setQuery(d.value)}
            />
            <div className={mergeClasses(s.pillBar, st.verdictBar)} role="group" aria-label={t("governance.decisions.verdictAria")}>
              {VERDICTS.map((v) => (
                <Button
                  key={v.value || "all"}
                  size="small"
                  shape="circular"
                  appearance={verdict === v.value ? "primary" : "subtle"}
                  className={s.filterPill}
                  aria-pressed={verdict === v.value}
                  onClick={() => setVerdict(v.value)}
                >
                  {t(v.labelKey)}
                </Button>
              ))}
            </div>
          </div>
        }
      >
        {list.error ? (
          <MessageBar intent="error">
            <MessageBarBody>{list.error}</MessageBarBody>
          </MessageBar>
        ) : list.data === null || (needsNames && !namesSettled) ? (
          <Spinner />
        ) : list.data.decisions.length === 0 ? (
          <EmptyState icon={<DecisionsIcon size={22} />} tone="brand" title={t("governance.decisions.emptyTitle")} body={t("governance.decisions.emptyBody")} />
        ) : shown.length === 0 ? (
          <Text size={200} className={s.muted}>
            {t("governance.decisions.noMatch", { query: query.trim() })}
          </Text>
        ) : isMobile ? (
          <div className={s.list}>
            {shown.map((d) => {
              const res = resourceOf(d.resource, employeeNames, departmentNames);
              const actionTitle = humanActionLabel(d.action);
              const actionDesc = humanActionDescription(d.action);
              return (
                <div key={d.eventId} className={s.inset}>
                  <div className={s.between}>
                    <Text size={300} className={st.actionTitle} title={actionDesc ?? d.action}>
                      {actionTitle}
                    </Text>
                    <Word value={d.verdict} />
                  </div>
                  <Text size={200} className={res.raw !== null ? undefined : st.resourceText} title={res.raw ?? undefined}>
                    {res.label}
                  </Text>
                  <div className={s.row}>
                    <Text size={200} className={s.muted}>
                      {when(d.at)} · {principalOf(d.principalType, d.principalId, d.agentId, employeeNames)}
                    </Text>
                    <Word value={d.enforcement} label={humanEnforcement(d.enforcement)} />
                  </div>
                  <Text size={200} className={st.whyText}>
                    {humanReasonSummary(d.reasonCodes, d.matchedRules)}
                  </Text>
                  <Text className={st.techCode}>{d.action}</Text>
                  <div>
                    <Button size="small" shape="circular" appearance="outline" className={st.recordBtn} onClick={() => go("audit", d.eventId)}>
                      {t("governance.decisions.recordBtn", { id: short(d.eventId.replace(/^evt-/, ""), 8) })}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={s.tableWrap}>
            <Table size="small" aria-label={t("governance.decisions.title")}>
              <TableHeader>
                <TableRow>
                  <TableHeaderCell className={st.nowrap}>{t("governance.decisions.colWhen")}</TableHeaderCell>
                  <TableHeaderCell className={st.nowrap}>{t("governance.decisions.colWho")}</TableHeaderCell>
                  <TableHeaderCell>{t("governance.decisions.colAction")}</TableHeaderCell>
                  <TableHeaderCell className={st.nowrap}>{t("governance.decisions.colVerdict")}</TableHeaderCell>
                  <TableHeaderCell className={st.nowrap}>{t("governance.decisions.colHeldBy")}</TableHeaderCell>
                  <TableHeaderCell>{t("governance.decisions.colWhy")}</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((d) => {
                  const res = resourceOf(d.resource, employeeNames, departmentNames);
                  const actionTitle = humanActionLabel(d.action);
                  const actionDesc = humanActionDescription(d.action);
                  return (
                    <TableRow key={d.eventId}>
                      <TableCell className={st.nowrap}>{when(d.at)}</TableCell>
                      <TableCell className={st.nowrap}>
                        <Text size={200}>{principalOf(d.principalType, d.principalId, d.agentId, employeeNames)}</Text>
                      </TableCell>
                      <TableCell>
                        <Text size={200} className={st.actionTitle} block title={actionDesc ?? d.action}>
                          {actionTitle}
                        </Text>
                        <Text size={200} className={res.raw !== null ? undefined : st.resourceText} block title={res.raw ?? undefined}>
                          {res.label}
                        </Text>
                        <Text className={st.techCode} block>
                          {d.action}
                        </Text>
                      </TableCell>
                      <TableCell className={st.nowrap}>
                        <Word value={d.verdict} />
                      </TableCell>
                      <TableCell className={st.nowrap}>
                        <Word value={d.enforcement} label={humanEnforcement(d.enforcement)} />
                      </TableCell>
                      <TableCell>
                        <div className={st.whyCell}>
                          <Text size={200} className={st.whyText} title={[...d.reasonCodes, ...d.matchedRules].join(" · ")}>
                            {humanReasonSummary(d.reasonCodes, d.matchedRules)}
                          </Text>
                          <Button size="small" shape="circular" appearance="outline" className={st.recordBtn} onClick={() => go("audit", d.eventId)}>
                            {t("governance.decisions.recordBtn", { id: short(d.eventId.replace(/^evt-/, ""), 8) })}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        <Text size={200} className={s.muted}>
          {t("governance.decisions.heldByNote")}
        </Text>
      </Card>
    </div>
  );
}
