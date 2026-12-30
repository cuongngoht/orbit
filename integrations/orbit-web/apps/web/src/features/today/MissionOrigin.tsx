// WHERE A MISSION CAME FROM (0.9.0, F5), on the mission's own page: the things of Orbit Today it was given or tied to, as far
// as their person may see them now, and what of them went along. A mission that came from none of them says nothing here, and
// neither does one whose person may not read Orbit Today: the mission is theirs to read all the same.
import { Link, Text, makeStyles, tokens } from "@fluentui/react-components";
import type { TodayMissionSource, TodayMissionSources } from "@orbit-web/contracts";
import { Fragment, useState } from "react";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import type { OfficeGo } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { useOfficeStyles } from "../office/parts";
import { OfficeLink, OriginMark } from "./ItemRow";
import { useTodayRead } from "./reads";
import { Section } from "./Section";
import { today } from "./todayApi";
import { ago, exactly } from "./words";

const useStyles = makeStyles({
  one: { display: "flex", alignItems: "flex-start", gap: "10px", minWidth: 0 },
  name: { fontFamily: tokens.fontFamilyMonospace },
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

function One({ x, now, go }: { x: TodayMissionSource; now: string; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <li className={s.one}>
      <OriginMark item={x} />
      <span className={o.stack} style={{ gap: "2px" }}>
        <OfficeLink to={["today", x.key]} go={go} className={o.wrap}>
          {x.label !== null && `${x.label} `}
          {x.title}
        </OfficeLink>
        <Text size={200} className={o.muted} title={exactly(x.linkedAt, browserTimeZone())}>
          {[x.place, t(`today.from.purpose.${x.purpose}`, { ago: ago(x.linkedAt, now, t) })].filter((y) => y !== null).join(" · ")}
          {x.over && `. ${t("today.from.over")}`}
        </Text>
      </span>
    </li>
  );
}

export function MissionOrigin({ missionId, go }: { missionId: string; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [open, setOpen] = useState(false);
  const { data } = useTodayRead<TodayMissionSources>((signal) => today.missionSources(missionId, signal), [missionId]);
  if (data === null || (data.items.length === 0 && data.hidden === 0)) return null;
  const { items, hidden, shared, asOf } = data;
  return (
    <Section title={t("today.from.title")}>
      {items.length > 0 && (
        <ul className={o.list}>
          {items.map((x) => (
            <One key={x.key} x={x} now={asOf} go={go} />
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <Text size={200} className={o.muted}>
          {t(hidden === 1 ? "today.from.hiddenOne" : "today.from.hidden", { n: hidden })}
        </Text>
      )}
      {shared !== null && (
        <span>
          <Link as="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {t("today.from.shared")}
          </Link>
        </span>
      )}
      {shared !== null && open && (
        <dl className={o.dl}>
          {shared.map((f) => (
            <Fragment key={f.name}>
              <dt className={o.dt}>
                <Text size={200} className={s.name}>
                  {f.name}
                </Text>
              </dt>
              <dd className={o.dd}>
                <Text className={s.text}>{String(f.value)}</Text>
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </Section>
  );
}
