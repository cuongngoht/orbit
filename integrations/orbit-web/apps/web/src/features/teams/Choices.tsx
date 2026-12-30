// WHAT OF A TEAMS ACCOUNT CAN BE CHOSEN (0.9.0, ADR 0067 F9): the channels its person watches with it, and its chats as
// Microsoft lists them now, the last one written in first, a page at a time. Several of them for somebody who may read them
// (a grant), or one for an event source to listen to. Nothing is read of what is written there to show this, and choosing
// changes nothing before it is saved.
import { Button, Checkbox, Field, Link, MessageBar, MessageBarBody, SearchBox, Select, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import type { TeamsChatChoice, TeamsChoicesPage, TeamsConversation, TodayConnectionsView } from "@orbit-web/contracts";
import { useState } from "react";
import { settingsHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { usePagedList, type PagedList } from "../office/pagedList";
import { when } from "../office/parts";
import { today } from "../today/todayApi";
import { teams } from "./teamsApi";
import { typeText } from "./words";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  list: { display: "flex", flexDirection: "column", gap: "4px", maxHeight: "300px", overflowY: "auto", minWidth: 0, paddingTop: "6px", paddingRight: "8px", paddingBottom: "6px", paddingLeft: "8px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), backgroundColor: "var(--orbit-card-bg)" },
  group: { display: "flex", flexDirection: "column", minWidth: 0 },
  label: { display: "flex", flexDirection: "column", overflowWrap: "anywhere" },
  fields: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "10px", alignItems: "start", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

// Beyond this many, a name is easier found than read.
const FIND_FROM = 8;

const useChoices = (connectionId: string) => useResource<TeamsChoicesPage>((signal) => teams.conversations(connectionId, null, signal), [connectionId], { keepPrevious: false });

const useChats = (connectionId: string, first: TeamsChoicesPage): PagedList<TeamsChatChoice> =>
  usePagedList(first, {
    itemsOf: (p: TeamsChoicesPage) => p.chats,
    cursorOf: (p: TeamsChoicesPage) => p.nextCursor,
    fetchPage: (cursor, signal) => teams.conversations(connectionId, cursor, signal),
    idOf: (c: TeamsChatChoice) => c.key,
  });

// When somebody last wrote there tells two chats of one name apart.
function useAbout(): (c: TeamsConversation | TeamsChatChoice) => string {
  const { t } = useI18n();
  return (c) => (!("lastAt" in c) ? typeText(c, t) : `${typeText(c, t)} · ${c.lastAt === null ? t("teams.choices.unwritten") : t("teams.choices.lastAt", { when: when(c.lastAt) })}`);
}

function More({ chats }: { chats: PagedList<TeamsChatChoice> }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <>
      {chats.error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{chats.error}</MessageBarBody>
        </MessageBar>
      )}
      {chats.hasMore && (
        <div>
          <Button size="small" className={s.touch} disabledFocusable={chats.loadingMore} onClick={chats.loadMore}>
            {t(chats.loadingMore ? "teams.choices.moreReading" : "teams.choices.more")}
          </Button>
        </div>
      )}
    </>
  );
}

// ---- several of them ---------------------------------------------------------------------------------------------------------

interface ChecklistProps {
  connectionId: string;
  account: string;
  chosen: ReadonlySet<string>;
  // As many are chosen as may be.
  full: boolean;
  onToggle: (c: TeamsConversation, on: boolean) => void;
}

function Listed({ first, connectionId, account, chosen, full, onToggle }: ChecklistProps & { first: TeamsChoicesPage }) {
  const { t } = useI18n();
  const s = useStyles();
  const about = useAbout();
  const chats = useChats(connectionId, first);
  const [name, setName] = useState("");
  if (chats.items.length + first.channels.length === 0 && !chats.hasMore)
    return (
      <Text size={200} className={s.muted}>
        {t("teams.choices.none")}
      </Text>
    );
  const wanted = name.trim().toLowerCase();
  const named = (list: readonly TeamsConversation[]): TeamsConversation[] => list.filter((c) => c.name.toLowerCase().includes(wanted));
  const groups = [
    { title: t("teams.choices.channels"), list: named(first.channels) },
    { title: t("teams.choices.chats"), list: named(chats.items) },
  ].filter((g) => g.list.length > 0);
  return (
    <>
      {chats.items.length + first.channels.length > FIND_FROM && <SearchBox size="small" placeholder={t("teams.choices.filter")} aria-label={t("teams.choices.filter")} value={name} onChange={(_, d) => setName(d.value)} />}
      <div className={s.list} role="group" aria-label={t("teams.choices.aria", { account })}>
        {groups.map((g) => (
          <div key={g.title} className={s.group} role="group" aria-label={g.title}>
            <Text size={200} weight="semibold">
              {g.title}
            </Text>
            {g.list.map((c) => (
              <Checkbox
                key={c.key}
                checked={chosen.has(c.key)}
                disabled={full && !chosen.has(c.key)}
                label={
                  <span className={s.label}>
                    {c.name}
                    <Text size={200} className={s.muted}>
                      {about(c)}
                    </Text>
                  </span>
                }
                onChange={(_, d) => onToggle({ key: c.key, type: c.type, name: c.name }, d.checked === true)}
              />
            ))}
          </div>
        ))}
        {groups.length === 0 && (
          <Text size={200} className={s.muted}>
            {t(chats.hasMore ? "teams.choices.noMatchYet" : "teams.choices.noMatch")}
          </Text>
        )}
      </div>
      <More chats={chats} />
      {first.channels.length === 0 && (
        <Text size={200} className={s.muted}>
          {t("teams.choices.channelsHint")}
          <Link href={settingsHref("connections")}>{t("teams.connections")}</Link>.
        </Text>
      )}
    </>
  );
}

export function ConversationChecklist(p: ChecklistProps) {
  const { t } = useI18n();
  const s = useStyles();
  const first = useChoices(p.connectionId);
  return (
    <div className={s.root}>
      {first.data !== null ? (
        <Listed {...p} first={first.data} />
      ) : first.error !== null ? (
        <MessageBar intent="error" layout="multiline">
          <MessageBarBody>{first.error}</MessageBarBody>
        </MessageBar>
      ) : (
        <Spinner size="tiny" label={t("teams.choices.reading")} style={{ justifyContent: "flex-start" }} />
      )}
    </div>
  );
}

// ---- one of them ---------------------------------------------------------------------------------------------------------------

function OneOf({ connectionId, chosen, onChange }: { connectionId: string; chosen: string; onChange: (key: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const about = useAbout();
  const read = useChoices(connectionId);
  const first = read.data;
  const error = first === null ? read.error : null;
  const chats = useChats(connectionId, first ?? { connectionId, chats: [], channels: [], nextCursor: null });
  const placeholder = first !== null ? "teams.choices.chooseConversation" : error !== null ? "teams.choices.noConversation" : "teams.choices.reading";
  const option = (c: TeamsConversation): string => `${c.name} (${about(c)})`;
  return (
    <div className={s.root}>
      <Field label={t("teams.choices.conversation")} required hint={t("teams.choices.fixedHint")} validationMessage={error ?? undefined}>
        <Select value={chosen} disabled={first === null} onChange={(_, d) => onChange(d.value)}>
          <option value="">{t(placeholder)}</option>
          {(first?.channels.length ?? 0) > 0 && (
            <optgroup label={t("teams.choices.channels")}>
              {first?.channels.map((c) => (
                <option key={c.key} value={c.key}>
                  {option(c)}
                </option>
              ))}
            </optgroup>
          )}
          {chats.items.length > 0 && (
            <optgroup label={t("teams.choices.chats")}>
              {chats.items.map((c) => (
                <option key={c.key} value={c.key}>
                  {option(c)}
                </option>
              ))}
            </optgroup>
          )}
        </Select>
      </Field>
      <More chats={chats} />
    </div>
  );
}

export function ConversationPicker({ connectionId, chosen, onChange }: { connectionId: string; chosen: string; onChange: (connectionId: string, key: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const list = useResource<TodayConnectionsView>((signal) => today.connections(signal), []);
  if (list.data === null)
    return (
      <Text size={200} className={s.muted}>
        {list.error ?? t("teams.choices.accountsReading")}
      </Text>
    );
  const usable = list.data.teams.map((a) => a.connection).filter((c) => c.state === "connected");
  if (usable.length === 0)
    return (
      <Text size={200}>
        {t("teams.choices.noAccount")}
        <Link href={settingsHref("connections")}>{t("teams.connections")}</Link>.
      </Text>
    );
  return (
    <div className={s.fields}>
      <Field label={t("teams.choices.account")} required>
        <Select value={connectionId} onChange={(_, d) => onChange(d.value, "")}>
          <option value="">{t("teams.choices.chooseAccount")}</option>
          {usable.map((c) => (
            <option key={c.id} value={c.id}>
              {c.login}
            </option>
          ))}
        </Select>
      </Field>
      {connectionId !== "" && <OneOf key={connectionId} connectionId={connectionId} chosen={chosen} onChange={(key) => onChange(connectionId, key)} />}
    </div>
  );
}
