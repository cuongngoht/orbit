// THE TIME A PERSON SET ASIDE (0.9.0, F4): what for, and when, the next first. Two times that run into each other are both
// kept and both said: which of them moves is the person's to say, from the menu of either.
import { Button, Text, makeStyles } from "@fluentui/react-components";
import type { TodayAgendaEntry } from "@orbit-web/contracts";
import { useId, useState } from "react";
import type { OfficeGo } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { useOfficeStyles } from "../office/parts";
import { OfficeLink } from "./ItemRow";
import { slotText, type Moment } from "./words";

const FIRST = 5;

const useStyles = makeStyles({
  one: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, overflowWrap: "anywhere" },
  time: { display: "block", fontVariantNumeric: "tabular-nums", "::first-letter": { textTransform: "uppercase" } },
});

export function Agenda({ agenda, m, go }: { agenda: readonly TodayAgendaEntry[]; m: Moment; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  const [all, setAll] = useState(false);
  if (agenda.length === 0) return null;
  const titles = new Map(agenda.map((a) => [a.key, `“${a.title}”`]));
  const shown = all ? agenda : agenda.slice(0, FIRST);
  return (
    <section className={o.card} aria-labelledby={id}>
      <div className={o.stack}>
        <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
          {t("today.agenda.title")}
        </Text>
        <Text size={200} className={o.muted}>
          {t("today.agenda.about")}
        </Text>
      </div>
      <ul className={o.list} aria-labelledby={id}>
        {shown.map((a) => (
          <li key={a.key} className={s.one}>
            <Text size={300} weight="semibold" className={s.time}>
              {slotText(a, m, t)}
            </Text>
            <OfficeLink to={["today", a.key]} go={go}>
              {a.label !== null && <span className={o.muted}>{a.label}</span>} {a.title}
            </OfficeLink>
            {a.overlaps.length > 0 && (
              <Text size={200} className={o.warn}>
                {t("today.agenda.overlaps", { others: a.overlaps.flatMap((k) => titles.get(k) ?? []).join(", ") })}
              </Text>
            )}
          </li>
        ))}
      </ul>
      {!all && agenda.length > FIRST && (
        <div>
          <Button size="small" appearance="subtle" className={o.touch} onClick={() => setAll(true)}>
            {t("today.agenda.showAll", { n: agenda.length })}
          </Button>
        </div>
      )}
    </section>
  );
}
