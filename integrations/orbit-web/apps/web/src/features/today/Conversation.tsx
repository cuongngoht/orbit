// WHAT SOMEBODY WROTE TO THE PERSON (0.9.0, F9): the conversation as it is at Microsoft Teams now, read as them when its page
// is opened and kept nowhere, with where it begins to wait for them. It is answered in Teams. Here they say that they are
// done with it, up to what they were shown: what was written since is never put away unseen.
//
// Microsoft says when something is written, and nowhere that somebody read it. So when the person comes back to a page of
// Orbit Today, the conversations on it are looked at again.
import { Badge, Button, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Checkmark16Regular } from "@fluentui/react-icons";
import type { TodayConversationView, TodayItemView, TodayMessageView } from "@orbit-web/contracts";
import { useEffect } from "react";
import { useResource, type Resource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { AsOf, useAction, useOfficeStyles, type Problem } from "../office/parts";
import { Section } from "./Section";
import { NotYet } from "./states";
import { useSaid } from "./toasts";
import { today } from "./todayApi";
import { exactly, momentText, type Moment } from "./words";

const useStyles = makeStyles({
  messages: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  message: { display: "flex", flexDirection: "column", gap: "2px", paddingLeft: "12px", borderLeftWidth: "2px", borderLeftStyle: "solid", borderLeftColor: tokens.colorNeutralStroke2, minWidth: 0 },
  waits: { borderLeftColor: tokens.colorBrandStroke1 },
  from: { color: tokens.colorBrandForeground1, marginBottom: "8px" },
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

// ---- the person came to look ---------------------------------------------------------------------------------------------

// However often they come and go, no more than one look in this time: the last of them is still followed by one.
const AGAIN_MS = 60_000;

// While `on`, what waits for the person in conversations is looked at again as the page is opened, and each time they come
// back to it.
export function useVisit(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    let asked = -AGAIN_MS;
    let next: ReturnType<typeof setTimeout> | null = null;
    const look = (): void => {
      next = null;
      if (document.hidden) return;
      asked = performance.now();
      // Not looked at now, they are as they were last read: the page says when that was.
      today.visit().catch(() => undefined);
    };
    const came = (): void => {
      if (document.hidden || next !== null) return;
      next = setTimeout(look, Math.max(0, asked + AGAIN_MS - performance.now()));
    };
    came();
    window.addEventListener("focus", came);
    document.addEventListener("visibilitychange", came);
    return () => {
      if (next !== null) clearTimeout(next);
      window.removeEventListener("focus", came);
      document.removeEventListener("visibilitychange", came);
    };
  }, [on]);
}

// ---- done with it --------------------------------------------------------------------------------------------------------

export interface Done {
  busy: boolean;
  problem: Problem | null;
  say: () => void;
}

// `upTo`: when the last message they were shown was written. Refused, because more was written since or for any other
// reason, the page is read again all the same: what came is there to be seen.
export function useDone(item: TodayItemView, upTo: string | null, onChanged: () => Promise<void>): Done {
  const { t } = useI18n();
  const said = useSaid();
  const { busy, problem, run } = useAction();
  const say = async (): Promise<void> => {
    if (await run(() => today.handled(item.key, upTo))) said(t("today.talk.saidDone", { title: item.title }));
    await onChanged();
  };
  return { busy, problem, say: () => void say() };
}

export function DoneButton({ item, done }: { item: TodayItemView; done: Done }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (item.talk === null || item.done !== null) return null;
  const does = t("today.talk.done");
  return (
    <Button size="small" className={o.touch} icon={<Checkmark16Regular />} disabledFocusable={done.busy} aria-label={t("today.do.aria", { do: does, title: item.title })} onClick={done.say}>
      {does}
    </Button>
  );
}

// ---- what was written ------------------------------------------------------------------------------------------------------

// Read again when what waits there is another than it was; nothing is asked for a thing that is no conversation.
export const useConversation = ({ key, talk }: TodayItemView): Resource<TodayConversationView> => useResource<TodayConversationView>(talk === null ? null : (signal) => today.messages(key, signal), [key, talk?.lastAt ?? null, talk?.messages ?? null], { keepPrevious: true });

function Message({ x, first, m }: { x: TodayMessageView; first: boolean; m: Moment }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const left = [x.cut ? t("today.talk.cut") : null, x.attachments === 0 ? null : t(x.attachments === 1 ? "today.talk.attachment" : "today.talk.attachments", { n: x.attachments })].filter((v) => v !== null);
  return (
    <li>
      {first && (
        <Text as="p" size={200} weight="semibold" className={mergeClasses(o.headingReset, s.from)}>
          {t("today.talk.fromHere")}
        </Text>
      )}
      <div className={mergeClasses(s.message, x.waits && s.waits)}>
        <span className={o.row}>
          <Text size={300} weight="semibold">
            {x.mine ? t("today.talk.you") : (x.by ?? t("today.talk.somebody"))}
          </Text>
          <Text size={200} className={o.muted} title={exactly(x.at, m.timezone)}>
            {momentText(x.at, m, t)}
          </Text>
          {x.mention && !x.mine && (
            <Badge appearance="tint" color="brand" style={{ borderRadius: "9999px", whiteSpace: "nowrap" }}>
              {t("today.talk.namesYou")}
            </Badge>
          )}
        </span>
        {x.text === null ? (
          <Text size={300} italic className={o.muted}>
            {t("today.talk.deleted")}
          </Text>
        ) : (
          x.text !== "" && (
            <Text size={300} className={s.text}>
              {x.text}
            </Text>
          )
        )}
        {left.length > 0 && (
          <Text size={200} className={o.muted}>
            {left.join(" ")}
          </Text>
        )}
      </div>
    </li>
  );
}

export function Conversation({ read: { data, error, refreshError, reload }, m }: { read: Resource<TodayConversationView>; m: Moment }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const waits = data?.messages.findIndex((x) => x.waits) ?? -1;
  return (
    <Section title={t("today.talk.title")} about={t("today.talk.about")} aside={data !== null && <AsOf at={data.asOf} refreshError={refreshError} say={(at) => exactly(at, m.timezone)} />}>
      {data === null ? (
        <NotYet error={error} reading={t("today.talk.reading")} onAgain={() => void reload()} />
      ) : (
        <>
          {data.more && (
            <Text size={200} className={o.muted}>
              {t("today.talk.earlier")}
            </Text>
          )}
          {data.messages.length === 0 && <Text size={300}>{t("today.talk.empty")}</Text>}
          <ol className={s.messages} aria-label={t("today.talk.title")}>
            {data.messages.map((x, i) => (
              <Message key={x.id} x={x} first={i === waits} m={m} />
            ))}
          </ol>
        </>
      )}
    </Section>
  );
}
