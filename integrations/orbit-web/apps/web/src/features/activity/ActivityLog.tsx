// WHAT RAN (Settings › Activity, 0.9.0): a line each, the newest first, a page at a time, of one thing or of all of them. Each says
// what it was about, how it ended and why, how long it waited and took, how often it was tried -- and leads to its own place,
// and to everything that was recorded together with it.
import { Badge, Button, Field, Link, Select, Spinner, Text, makeStyles } from "@fluentui/react-components";
import { ACTIVITY_FEATURES, ACTIVITY_RESULTS, type ActivityEntryView, type ActivityFeature, type ActivityLogPage, type ActivityResult } from "@orbit-web/contracts";
import { useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { hrefOf } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { togetherItem } from "../governance/together";
import { useOfficeRead } from "../office/api";
import { usePagedList } from "../office/pagedList";
import { ProblemBar, useOfficeStyles, when } from "../office/parts";
import { ACTIVITY_AREAS, activity, type LogQuery } from "./activityApi";
import { Part } from "./Part";
import { askedText, entryName, FEATURE, howText, openText, placeHref, RESULT } from "./words";

const useStyles = makeStyles({
  filters: { display: "flex", alignItems: "flex-end", gap: "12px", flexWrap: "wrap", minWidth: 0 },
  filter: { minWidth: "180px", maxWidth: "100%" },
  head: { display: "flex", alignItems: "flex-start", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  names: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, overflowWrap: "anywhere", flexGrow: 1, flexBasis: "220px" },
  links: { display: "flex", alignItems: "center", gap: "4px 14px", flexWrap: "wrap", minWidth: 0 },
});

function Entry({ e }: { e: ActivityEntryView }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const name = entryName(e, t);
  const asked = askedText(e, t);
  const how = howText(e, t);
  const { place, correlationId } = e;
  return (
    <li className={o.item} aria-label={name}>
      <div className={s.head}>
        <div className={s.names}>
          <Text weight="semibold">{name}</Text>
          <Text size={200} className={o.muted}>
            {[when(e.askedAt), ...(asked === null ? [] : [asked])].join(" · ")}
          </Text>
          {e.why !== null && <Text size={200}>{e.why}</Text>}
          {how.length > 0 && (
            <Text size={200} className={o.muted}>
              {how.join(" · ")}
            </Text>
          )}
        </div>
        <Badge appearance="tint" color={RESULT[e.result].color}>
          {t(RESULT[e.result].key)}
        </Badge>
      </div>
      {(place !== null || correlationId !== null) && (
        <div className={s.links}>
          {place !== null && (
            <Link href={placeHref(place)} aria-label={t("activity.log.openAria", { open: openText(place, t), name })}>
              {openText(place, t)}
            </Link>
          )}
          {correlationId !== null && (
            <>
              <Link href={hrefOf({ view: { view: "governance", page: "audit", item: togetherItem(correlationId) }, settings: null })} aria-label={t("activity.log.recordsAria", { name })}>
                {t("activity.log.records")}
              </Link>
              <CopyButton text={correlationId} say={t("activity.log.copy")} aria-label={t("activity.log.copyAria", { name })} appearance="subtle" className={o.touch} />
            </>
          )}
        </div>
      )}
    </li>
  );
}

function Entries({ first, q }: { first: ActivityLogPage; q: LogQuery }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = usePagedList<ActivityLogPage, ActivityEntryView>(first, { itemsOf: (p) => p.entries, cursorOf: (p) => p.nextCursor, fetchPage: (cursor, signal) => activity.log(q, cursor, signal), idOf: (e) => e.id });
  if (list.items.length === 0) return <Text className={o.muted}>{t(q.feature === null && q.result === null ? "activity.log.empty" : "activity.log.emptyFiltered")}</Text>;
  return (
    <>
      <ul className={o.list} aria-label={t("activity.log.title")}>
        {list.items.map((e) => (
          <Entry key={e.id} e={e} />
        ))}
      </ul>
      {list.error !== null && <ProblemBar problem={{ text: list.error, stale: false }} />}
      {list.hasMore && (
        <div>
          <Button className={o.touch} disabledFocusable={list.loadingMore} icon={list.loadingMore ? <Spinner size="extra-tiny" /> : undefined} onClick={list.loadMore}>
            {t("activity.log.more")}
          </Button>
        </div>
      )}
    </>
  );
}

const chosen = <V extends string>(words: readonly V[], v: string): V | null => words.find((w) => w === v) ?? null;

export function ActivityLog() {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [feature, setFeature] = useState<ActivityFeature | null>(null);
  const [result, setResult] = useState<ActivityResult | null>(null);
  const q = { feature, result };
  const { data, error, current } = useOfficeRead<ActivityLogPage>((signal) => activity.log(q, null, signal), [feature, result], ACTIVITY_AREAS, null, { keepPrevious: true });
  return (
    <Part title={t("activity.log.title")} about={t("activity.log.about")}>
      <div className={s.filters}>
        <Field label={t("activity.log.feature")} className={s.filter}>
          <Select value={feature ?? ""} className={o.touch} onChange={(_, d) => setFeature(chosen(ACTIVITY_FEATURES, d.value))}>
            <option value="">{t("activity.log.anyFeature")}</option>
            {ACTIVITY_FEATURES.map((f) => (
              <option key={f} value={f}>
                {t(FEATURE[f].name)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("activity.log.result")} className={s.filter}>
          <Select value={result ?? ""} className={o.touch} onChange={(_, d) => setResult(chosen(ACTIVITY_RESULTS, d.value))}>
            <option value="">{t("activity.log.anyResult")}</option>
            {ACTIVITY_RESULTS.map((r) => (
              <option key={r} value={r}>
                {t(RESULT[r].key)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {data === null && error === null && <Spinner size="tiny" label={t("activity.log.loading")} />}
      {error !== null && <ProblemBar problem={{ text: error, stale: false }} />}
      {data !== null && current && <Entries key={`${feature ?? ""}:${result ?? ""}`} first={data} q={q} />}
    </Part>
  );
}
