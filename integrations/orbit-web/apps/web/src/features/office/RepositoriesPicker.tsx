// REPOSITORIES FOR A MISSION (0.8.2): the company's registered repositories the work may bring, as the API offers them for
// its target (GET /api/missions/target) -- its receiver may read them, or a department the work may be passed to -- which
// is exactly what giving the work is then held to. Each one checked is brought into every attempt as its employee's own
// managed copy, kept across its missions and cloned into its work tree; Orbit Web fetches the upstream with the
// connector's sign-in, which never reaches the employee. A repository the company did not register, or one nobody the work could go to may read, is not
// offered: Company settings registers it, and a department's access (or an employee's own) lets it be read.
import { Checkbox, Input, Link, Spinner, Text } from "@fluentui/react-components";
import { ACCESS_CONNECTOR_LABELS, MAX_MISSION_REPOSITORIES, type MissionRepositoryOffer, type MissionRepositoryRequest, type RepositoryCatalogEntry, type SourcesStatus } from "@orbit-web/contracts";
import { useState, type RefObject } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { get } from "../../services/api";
import { useOfficeStyles } from "./parts";
import type { OfferedRepository } from "./repositoryMentions";

export interface MissionRepositoriesState {
  // What the target's preview offers (empty while it is read).
  offered: OfferedRepository[];
  // The company's live registered repositories, and the connectors' state: read only to say why a repository the brief
  // mentions is not offered.
  catalog: RepositoryCatalogEntry[] | null;
  sources: SourcesStatus | null;
  loadingBase: boolean;
  failedBase: boolean;
  reading: boolean;
}

// What the picker and the brief's check share: the preview's offers, and -- when the brief mentions a repository -- the
// catalog and the connectors, to tell "not registered" from "nobody it could go to may read it".
export function useMissionRepositories(offers: readonly MissionRepositoryOffer[] | null, previewing: boolean, previewFailed: boolean, diagnose: boolean): MissionRepositoriesState {
  const catalog = useResource<{ repositories: RepositoryCatalogEntry[] }>(diagnose ? () => get("/api/company/repositories") : null, [diagnose]);
  const sources = useResource<SourcesStatus>(diagnose ? () => get("/api/sources") : null, [diagnose]);
  return {
    offered: (offers ?? []).map((r) => ({ source: r.source, id: r.id, fullName: r.fullName, readableBy: r.readableBy })),
    catalog: catalog.data === null ? null : catalog.data.repositories.filter((r) => r.archivedAt === null),
    sources: sources.data,
    loadingBase: previewing,
    failedBase: previewFailed,
    reading: diagnose && ((catalog.data === null && catalog.error === null) || (sources.data === null && sources.error === null)),
  };
}

export function RepositoriesPicker({
  employeeId,
  employeeName,
  delegating = false,
  value,
  onChange,
  state,
  sectionRef,
}: {
  employeeId: string;
  employeeName: string;
  delegating?: boolean;
  value: MissionRepositoryRequest[];
  onChange: (v: MissionRepositoryRequest[]) => void;
  state: MissionRepositoriesState;
  sectionRef?: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [filter, setFilter] = useState("");
  const name = employeeName || t("office.repos.thisEmployee");
  const chosen = (r: OfferedRepository) => value.some((v) => v.source === r.source && v.id === r.id);
  const toggle = (r: OfferedRepository, on: boolean) => onChange(on ? [...value, { source: r.source, id: r.id, branch: null }] : value.filter((v) => !(v.source === r.source && v.id === r.id)));
  const shown = state.offered.filter((r) => r.fullName.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <div ref={sectionRef} tabIndex={-1} role="group" aria-label={t("office.repos.groupAria")} className={o.stack}>
      <Text weight="semibold" size={300}>
        {t("office.repos.title")}
      </Text>
      <Text size={200} className={o.muted}>
        {t(delegating ? "office.repos.delegatingHint" : "office.repos.hint", { max: MAX_MISSION_REPOSITORIES, name })}
      </Text>
      {state.loadingBase ? (
        <Spinner size="tiny" label={t("office.repos.readingAllowed")} />
      ) : state.failedBase ? null : state.offered.length === 0 ? (
        <Text size={200} className={o.muted}>
          {t(delegating ? "office.repos.noneOfferedDelegating" : "office.repos.noneOffered", { name })}{" "}
          <Link href={officeHref("company", "repositories")} inline>
            {t("office.repos.companyLink")}
          </Link>
          {!delegating && employeeId !== "" && (
            <>
              {" · "}
              <Link href={officeHref("employee", employeeId, "access")} inline>
                {t("office.repos.accessLink")}
              </Link>
            </>
          )}
        </Text>
      ) : (
        <>
          {state.offered.length > 8 && <Input size="small" placeholder={t("office.repos.filterPlaceholder")} value={filter} onChange={(_, d) => setFilter(d.value)} aria-label={t("office.repos.filterPlaceholder")} />}
          {shown.map((r) => (
            <Checkbox
              key={`${r.source}:${r.id}`}
              label={r.readableBy === "department" ? t("office.repos.offeredThroughDepartment", { repo: r.fullName, connector: ACCESS_CONNECTOR_LABELS[r.source] }) : `${r.fullName} (${ACCESS_CONNECTOR_LABELS[r.source]})`}
              checked={chosen(r)}
              disabled={!chosen(r) && value.length >= MAX_MISSION_REPOSITORIES}
              onChange={(_, d) => toggle(r, d.checked === true)}
            />
          ))}
          {delegating && value.length > 0 && (
            <Text size={200} className={o.muted}>
              {t("office.repos.delegatingAttachedNote", { name })}
            </Text>
          )}
        </>
      )}
    </div>
  );
}
