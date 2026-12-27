// WHAT A TEAMS EVENT SOURCE LISTENS TO, AND HOW IT STANDS (0.9.0, ADR 0067 F9), as Automation says it: the one conversation,
// the account it is read with, how Orbit Web hears that something was written there, and when it last looked. And for a rule on
// one: whose work it may start, which is only theirs who were let read that conversation.
import { Link, MessageBar, MessageBarBody, Text } from "@fluentui/react-components";
import type { MissionTarget, SourceConversationView, TodayHearing } from "@orbit-web/contracts";
import { officeHref } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { useOfficeStyles, when } from "../office/parts";
import { whereText } from "./words";

type T = I18nContextValue["t"];

const HEARS: Readonly<Record<Exclude<TodayHearing["state"], "failing">, MessageKey>> = { told: "teams.source.hears.told", starting: "teams.source.hears.starting", unreachable: "teams.source.hears.unreachable", off: "teams.source.hears.off" };

function hearsText({ state, lastAt, trouble }: TodayHearing, t: T): string {
  if (state === "failing") return t("teams.source.hears.failing", { why: trouble?.message ?? "—" });
  return state === "told" && lastAt !== null ? t("teams.source.hears.toldAt", { when: when(lastAt) }) : t(HEARS[state]);
}

// What keeps it from hearing anything, which only the person can change.
const STANDS: Readonly<Record<SourceConversationView["connectionState"], MessageKey | null>> = { connected: null, reauth_required: "teams.source.reauth", ended: "teams.source.ended" };

export function ListeningFacts({ c }: { c: SourceConversationView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const stands = STANDS[c.connectionState];
  return (
    <>
      <dt className={o.dt}>{t("teams.source.conversation")}</dt>
      <dd className={o.dd}>
        {t("teams.source.of", { where: whereText(c, t), account: c.account })}
        {stands !== null && (
          <>
            {" "}
            <Text weight="semibold">{t(stands)}</Text>
          </>
        )}
      </dd>
      {stands === null && (
        <>
          <dt className={o.dt}>{t("teams.source.hearing")}</dt>
          <dd className={o.dd}>
            {hearsText(c.hearing, t)}. {c.lookedAt === null ? t("teams.source.notLooked") : t("teams.source.lookedAt", { when: when(c.lookedAt) })}
            {c.lastError !== null && ` ${t("teams.source.lastError", { error: c.lastError })}`}
          </dd>
        </>
      )}
    </>
  );
}

export function Listens({ c }: { c: SourceConversationView | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (c === null) return <Text size={200}>{t("teams.source.nothing")}</Text>;
  return (
    <div className={o.stack}>
      <Text size={200}>{t("teams.source.listens", { name: c.name, account: c.account })}</Text>
      <Text size={200} className={o.muted}>
        {t("teams.source.fields")}
      </Text>
    </div>
  );
}

export function TeamsRuleNote({ c, target }: { c: SourceConversationView; target: MissionTarget | null }) {
  const { t } = useI18n();
  if (target?.kind === "ceo")
    return (
      <MessageBar intent="warning" layout="multiline">
        <MessageBarBody>{t("teams.rule.ceo", { name: c.name })}</MessageBarBody>
      </MessageBar>
    );
  return (
    <Text size={200}>
      {t("teams.rule.note", { name: c.name })}
      {target !== null && (
        <>
          {" "}
          <Link href={target.kind === "employee" ? officeHref("employee", target.employeeId, "access") : officeHref("department", target.departmentId, "conversations")}>{t("teams.rule.open")}</Link>
        </>
      )}
    </Text>
  );
}
