// OBJECTIVES VIEW (#/objectives[/<id>], 0.8.2, P8): top-level view for company and department OKRs, key results,
// evaluations, and governed work proposals.
import { Badge, Button, ProgressBar, Select, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { Add16Regular, ArrowLeft20Regular, Navigation20Regular, Target20Regular } from "@fluentui/react-icons";
import {
  OBJECTIVE_SCOPES,
  OBJECTIVE_STATES,
  OBJECTIVE_STATE_TEXT,
  OBJECTIVE_STATUS_TEXT,
  type Department,
  type EmployeeCard,
  type ObjectiveListResponse,
  type ObjectiveScope,
  type ObjectiveState,
} from "@orbit-web/contracts";
import { useState } from "react";
import { IconBadge } from "../../components/SectionIcons";
import { useViewport } from "../../hooks/useViewport";
import { useI18n } from "../../i18n";
import { office, useOfficeRead } from "../office/api";
import { AsOf, Callout, useOfficeStyles } from "../office/parts";
import { objectivesApi, useObjectivesRead } from "./api";
import { ObjectiveDetailPanel, statusColor } from "./ObjectiveDetailPanel";
import { ObjectiveFormDialog } from "./ObjectiveDialogs";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, minWidth: 0, backgroundColor: tokens.colorNeutralBackground1 },
  top: {
    backgroundColor: "var(--orbit-header-bg)",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke2),
    paddingTop: "max(10px, env(safe-area-inset-top))",
    paddingBottom: "10px",
    paddingLeft: "20px",
    paddingRight: "20px",
    flexShrink: 0,
  },
  topInner: { maxWidth: "1160px", width: "100%", marginLeft: "auto", marginRight: "auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", minWidth: 0 },
  left: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flexGrow: 1 },
  content: {
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: "auto",
    paddingTop: "16px",
    paddingBottom: "max(32px, env(safe-area-inset-bottom))",
    paddingLeft: "20px",
    paddingRight: "20px",
  },
  inner: { maxWidth: "1160px", width: "100%", marginLeft: "auto", marginRight: "auto", display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  counts: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "10px" },
  tile: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
  },
  tileVal: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: "tabular-nums" },
  filters: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" },
  list: { display: "flex", flexDirection: "column", gap: "10px" },
  cardBtn: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    textAlign: "left",
    cursor: "pointer",
    width: "100%",
    paddingTop: "14px",
    paddingRight: "16px",
    paddingBottom: "14px",
    paddingLeft: "16px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: "var(--orbit-card-bg)",
    color: tokens.colorNeutralForeground1,
    ":hover": { ...shorthands.borderColor(tokens.colorBrandStroke1) },
  },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" },
  badges: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  touch: { minWidth: "44px", minHeight: "44px", flexShrink: 0 },
});

export function ObjectivesView({
  item,
  go,
  goMission,
  onOpenNav,
}: {
  item: string | null;
  go: (objectiveId: string | null) => void;
  goMission: (missionId: string) => void;
  onOpenNav?: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { isMobile } = useViewport();
  const [stateFilter, setStateFilter] = useState<string>("");
  const [scopeFilter, setScopeFilter] = useState<string>("");
  const [creating, setCreating] = useState(false);

  const list = useObjectivesRead<ObjectiveListResponse>(
    (sig) =>
      objectivesApi.list(
        {
          ...(stateFilter ? { state: stateFilter as ObjectiveState } : {}),
          ...(scopeFilter ? { scope: scopeFilter as ObjectiveScope } : {}),
        },
        sig,
      ),
    [stateFilter, scopeFilter],
  );

  // Departments and employees for create/edit/proposal forms (safe if office not set up yet).
  const officeData = useOfficeRead<{ departments: Department[]; employees: EmployeeCard[] }>(
    async (sig) => {
      try {
        const roster = await office.roster({ department: null, q: "", status: null }, sig);
        return { departments: roster.departments, employees: roster.employees };
      } catch {
        return { departments: [], employees: [] };
      }
    },
    [],
    ["roster"],
  );
  const departments = officeData.data?.departments ?? [];
  const employees = officeData.data?.employees ?? [];

  return (
    <div className={`${s.root} orbit-touch`}>
      <header className={s.top}>
        <div className={s.topInner}>
          <div className={s.left}>
            {onOpenNav && (
              <Button className={s.touch} appearance="subtle" icon={<Navigation20Regular />} aria-label={t("objectives.openNav")} onClick={onOpenNav} />
            )}
            {item !== null ? (
              <Button className={s.touch} appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => go(null)}>
                {t("objectives.back")}
              </Button>
            ) : (
              !isMobile && <IconBadge icon={<Target20Regular />} tone="teal" size="md" />
            )}
            <Text as="h1" weight="semibold" size={isMobile ? 400 : 500}>
              {t("objectives.title")}
            </Text>
          </div>
          {item === null && (
            <Button size="small" appearance="primary" icon={<Add16Regular />} onClick={() => setCreating(true)}>
              {t("objectives.newObjective")}
            </Button>
          )}
        </div>
      </header>

      <div className={s.content}>
        <div className={s.inner}>
          {item !== null ? (
            <ObjectiveDetailPanel objectiveId={item} departments={departments} employees={employees} goMission={goMission} />
          ) : (
            <>
              <Text size={200} className={o.muted}>{t("objectives.subtitle")}</Text>

              {list.data && (
                <div className={s.counts}>
                  <div className={s.tile}>
                    <Text size={200} className={o.muted}>{t("objectives.countTotal")}</Text>
                    <Text className={s.tileVal}>{list.data.counts.total}</Text>
                  </div>
                  <div className={s.tile}>
                    <Text size={200} className={o.muted}>{t("objectives.countActive")}</Text>
                    <Text className={s.tileVal}>{list.data.counts.active}</Text>
                  </div>
                  <div className={s.tile}>
                    <Text size={200} className={o.muted}>{t("objectives.countAchieved")}</Text>
                    <Text className={s.tileVal}>{list.data.counts.achieved}</Text>
                  </div>
                  <div className={s.tile}>
                    <Text size={200} className={o.muted}>{t("objectives.countDraft")}</Text>
                    <Text className={s.tileVal}>{list.data.counts.draft}</Text>
                  </div>
                </div>
              )}

              <div className={s.filters}>
                <Select aria-label={t("objectives.filterState")} value={stateFilter} onChange={(_, d) => setStateFilter(d.value)}>
                  <option value="">{t("objectives.allStates")}</option>
                  {OBJECTIVE_STATES.map((st) => (
                    <option key={st} value={st}>
                      {OBJECTIVE_STATE_TEXT[st]}
                    </option>
                  ))}
                </Select>
                <Select aria-label={t("objectives.filterScope")} value={scopeFilter} onChange={(_, d) => setScopeFilter(d.value)}>
                  <option value="">{t("objectives.allScopes")}</option>
                  {OBJECTIVE_SCOPES.map((sc) => (
                    <option key={sc} value={sc}>
                      {sc === "company" ? t("objectives.scopeCompany") : t("objectives.scopeDepartment")}
                    </option>
                  ))}
                </Select>
                {list.data && <AsOf at={list.data.asOf} refreshError={list.refreshError} />}
              </div>

              {list.loading && list.data === null ? (
                <Spinner label={t("objectives.loading")} />
              ) : list.error && list.data === null ? (
                <Callout tone="danger">{list.error}</Callout>
              ) : list.data && list.data.items.length === 0 ? (
                <section className={o.card}>
                  <Text weight="semibold" block>{t("objectives.emptyTitle")}</Text>
                  <Text size={200} className={o.muted}>{t("objectives.emptyBody")}</Text>
                </section>
              ) : (
                <div className={s.list}>
                  {list.data?.items.map((obj) => (
                    <button key={obj.id} type="button" className={s.cardBtn} onClick={() => go(obj.id)}>
                      <div className={s.row}>
                        <Text weight="semibold" size={400}>{obj.title}</Text>
                        <div className={s.badges}>
                          <Badge appearance="tint" color="informative">{OBJECTIVE_STATE_TEXT[obj.state]}</Badge>
                          <Badge appearance="tint" color={statusColor(obj.lastStatus)}>
                            {obj.lastStatus ? OBJECTIVE_STATUS_TEXT[obj.lastStatus] : OBJECTIVE_STATUS_TEXT.not_measured}
                          </Badge>
                          <Badge appearance="tint" color="subtle">
                            {obj.scope === "department" && obj.departmentName ? obj.departmentName : t("objectives.scopeCompany")}
                          </Badge>
                        </div>
                      </div>
                      {obj.description && <Text size={200} className={o.muted}>{obj.description}</Text>}
                      <ProgressBar value={obj.progressPct === null ? 0 : obj.progressPct / 100} />
                      <div className={s.row}>
                        <Text size={200} className={o.muted}>
                          {t("objectives.metaCounts", { krs: obj.keyResultCount, proposals: obj.pendingProposalCount, missions: obj.linkedMissionCount })}
                        </Text>
                        <Text size={200} weight="semibold">
                          {obj.progressPct === null ? t("objectives.unmeasured") : `${Math.round(obj.progressPct)}%`}
                        </Text>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {creating && (
        <ObjectiveFormDialog
          editing={null}
          departments={departments}
          employees={employees}
          onClose={() => setCreating(false)}
          onSaved={(created) => {
            setCreating(false);
            list.reload();
            go(created.objective.id);
          }}
        />
      )}
    </div>
  );
}
