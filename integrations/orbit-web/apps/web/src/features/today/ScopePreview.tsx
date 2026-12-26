// A LOOK AT ONE REPOSITORY OR PROJECT BEFORE IT IS WATCHED (0.9.0): what of the person's is there now, as Today would find
// it. It is read at the provider when it is opened, and nothing of it is kept.
import { Link, MessageBar, MessageBarBody, Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import type { TodayPreviewItem, TodayScopePreview, TodayScopeRef } from "@orbit-web/contracts";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { placeOf } from "./SourceList";
import { today } from "./todayApi";
import { day, REASON } from "./words";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0, paddingLeft: "32px", paddingBottom: "10px" },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "6px" },
  item: { display: "flex", flexDirection: "column", minWidth: 0, overflowWrap: "anywhere" },
  muted: { color: tokens.colorNeutralForeground3 },
  waiting: { justifyContent: "flex-start" },
});

function Found({ item }: { item: TodayPreviewItem }) {
  const { t } = useI18n();
  const s = useStyles();
  const due = item.dueAt === null ? null : t(item.dueFrom === null ? "today.item.due" : "today.item.dueFrom", { day: day(item.dueAt), from: item.dueFrom ?? "" });
  return (
    <li className={s.item}>
      <Link href={item.url} target="_blank" rel="noopener noreferrer">
        {item.label} {item.title}
      </Link>
      <Text size={200} className={s.muted}>
        {[t(REASON[item.reason]), item.state, item.author === null ? null : t("today.item.by", { author: item.author }), due].filter((x) => x !== null).join(" · ")}
      </Text>
    </li>
  );
}

export function ScopePreview({ connectionId, scope }: { connectionId: string; scope: TodayScopeRef }) {
  const { t } = useI18n();
  const s = useStyles();
  const seen = useResource<TodayScopePreview>((signal) => today.preview(connectionId, scope, signal), [connectionId, scope.scopeKey], { keepPrevious: false });
  const said = (text: string) => (
    <Text size={200} className={s.muted} role="status">
      {text}
    </Text>
  );
  return (
    <div className={s.root}>
      {seen.error !== null && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{seen.error}</MessageBarBody>
        </MessageBar>
      )}
      {seen.data === null && seen.error === null && <Spinner className={s.waiting} size="extra-tiny" label={t("today.picker.looking")} />}
      {seen.data !== null && seen.data.items.length === 0 && said(t(seen.data.more ? "today.picker.previewNoneYet" : "today.picker.previewNone"))}
      {seen.data !== null && seen.data.items.length > 0 && (
        <>
          <ul className={s.list} aria-label={t("today.picker.previewList", { source: placeOf(scope) })}>
            {seen.data.items.map((i) => (
              <Found key={i.url} item={i} />
            ))}
          </ul>
          {seen.data.more && said(t("today.picker.previewMore"))}
        </>
      )}
    </div>
  );
}
