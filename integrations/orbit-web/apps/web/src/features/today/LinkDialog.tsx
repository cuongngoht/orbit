// TYING A THING TO A MISSION THAT IS THERE ALREADY (0.9.0, F5): the work on it began somewhere else -- in the office, from a
// schedule, by a rule. The person says that both are about one thing. Nothing of it goes to the mission by that, and the
// mission is not changed.
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Radio, RadioGroup, SearchBox, Tab, TabList, Text, makeStyles } from "@fluentui/react-components";
import { ASSIGNMENT_STATE_TEXT, type MissionList, type MissionSummary, type TodayItemView } from "@orbit-web/contracts";
import { useState } from "react";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { office } from "../office/api";
import { usePagedList } from "../office/pagedList";
import { ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { NotYet } from "./states";
import { today } from "./todayApi";

type Which = "open" | "closed";

const useStyles = makeStyles({
  content: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  list: { display: "flex", flexDirection: "column", maxHeight: "min(360px, 45dvh)", overflowY: "auto", minWidth: 0 },
  about: { display: "block", overflowWrap: "anywhere" },
});

// A mission that came to nothing has nothing to say about the thing.
const canBe = (x: MissionSummary): boolean => x.state === "open" || x.state === "completed";
const says = (x: MissionSummary, words: string): boolean => [x.title, x.assignment.employeeName].join(" ").toLowerCase().includes(words.trim().toLowerCase());

interface Choice {
  which: Which;
  words: string;
  linked: readonly string[];
  chosen: string;
  onChoose: (x: MissionSummary) => void;
}

function Choices({ first, which, words, linked, chosen, onChoose }: Choice & { first: MissionList }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const list = usePagedList<MissionList, MissionSummary>(first, {
    itemsOf: (x) => x.missions,
    cursorOf: (x) => x.nextCursor,
    fetchPage: (cursor, signal) => office.missions(which, cursor, signal),
    idOf: (x) => x.id,
  });
  const shown = list.items.filter((x) => canBe(x) && !linked.includes(x.id) && says(x, words));
  return (
    <>
      {shown.length === 0 ? (
        <Text>{t(words.trim() === "" ? "today.link.none" : "today.link.noMatch")}</Text>
      ) : (
        <RadioGroup className={s.list} value={chosen} onChange={(_, d) => onChoose(shown.find((x) => x.id === d.value) as MissionSummary)} aria-label={t("today.link.missions")}>
          {shown.map((x) => (
            <Radio
              key={x.id}
              value={x.id}
              label={
                <span className={s.about}>
                  {x.title}{" "}
                  <Text size={200} className={o.muted}>
                    {x.assignment.employeeName} · {ASSIGNMENT_STATE_TEXT[x.assignment.state]}
                  </Text>
                </span>
              }
            />
          ))}
        </RadioGroup>
      )}
      {list.hasMore && (
        <span>
          <Button size="small" className={o.touch} disabledFocusable={list.loadingMore} onClick={list.loadMore}>
            {t("today.group.more")}
          </Button>
        </span>
      )}
      {list.error !== null && <Text className={o.danger}>{list.error}</Text>}
    </>
  );
}

function Missions(c: Choice) {
  const { t } = useI18n();
  const { data, error, reload } = useResource<MissionList>((signal) => office.missions(c.which, null, signal), [c.which]);
  if (data === null) return <NotYet error={error} reading={t("today.link.reading")} onAgain={() => void reload()} />;
  return <Choices {...c} first={data} />;
}

export function LinkDialog({ item, linked, onClose, onDone }: { item: TodayItemView; linked: readonly string[]; onClose: () => void; onDone: (word: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const { busy, problem, run } = useAction();
  const [which, setWhich] = useState<Which>("open");
  const [words, setWords] = useState("");
  const [chosen, setChosen] = useState<MissionSummary | null>(null);
  const link = async (): Promise<void> => {
    if (chosen !== null && (await run(() => today.link(item.key, chosen.id)))) onDone(t("today.work.saidLinked", { title: chosen.title }));
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface className="orbit-touch">
        <DialogBody>
          <DialogTitle>{t("today.link.title")}</DialogTitle>
          <DialogContent className={s.content}>
            <Text>{t("today.link.about", { title: item.title })}</Text>
            <TabList
              size="small"
              selectedValue={which}
              onTabSelect={(_, d) => {
                setWhich(d.value as Which);
                setChosen(null);
              }}
            >
              <Tab value="open">{t("today.link.open")}</Tab>
              <Tab value="closed">{t("today.link.closed")}</Tab>
            </TabList>
            <SearchBox value={words} aria-label={t("today.link.search")} placeholder={t("today.link.search")} onChange={(_, d) => setWords(d.value)} />
            <Missions key={which} which={which} words={words} linked={linked} chosen={chosen?.id ?? ""} onChoose={setChosen} />
            <ProblemBar problem={problem} />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabledFocusable={busy || chosen === null} onClick={() => void link()}>
              {t("today.work.link")}
            </Button>
            <Button disabledFocusable={busy} onClick={onClose}>
              {t("today.plan.cancel")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
