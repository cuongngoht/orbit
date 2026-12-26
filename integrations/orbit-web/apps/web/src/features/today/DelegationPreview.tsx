// EXACTLY WHAT WOULD BE GIVEN (0.9.0, F5), as the server has it: who gets it and why them, when they take it up, the words of
// the work, every field of the thing that goes with it as they will read it, what they may read, and with what it runs. When
// something it stood on changed since it was last shown, that is said by name.
import { MessageBar, MessageBarBody, Text, makeStyles, tokens } from "@fluentui/react-components";
import { RUNTIME_LABELS, type TodayBasisPart, type TodayDelegationPreview, type TodayItemView } from "@orbit-web/contracts";
import type { ReactNode } from "react";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { useOfficeStyles } from "../office/parts";
import { cpuText, sizeText } from "../resources/format";
import { Fact } from "./Section";
import { ago, fitTexts, MISSION_STATE, momentText, originName, type Moment } from "./words";

type T = I18nContextValue["t"];

const useStyles = makeStyles({
  part: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  list: { marginTop: 0, marginBottom: 0, paddingLeft: "18px" },
  // What was written is shown as it was written.
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  name: { fontFamily: tokens.fontFamilyMonospace },
});

const PART: Readonly<Record<TodayBasisPart, MessageKey>> = {
  source: "today.give.part.source",
  shared: "today.give.part.shared",
  receiver: "today.give.part.receiver",
  work: "today.give.part.work",
  access: "today.give.part.access",
  limits: "today.give.part.limits",
  standing: "today.give.part.standing",
};

function receiverText({ receiver: { kind, department, employee } }: TodayDelegationPreview, t: T): string {
  if (kind === "ceo") return t("today.give.toCeo", { name: employee.name });
  if (department === null) return employee.name;
  return t(kind === "department" ? "today.give.toLead" : "today.give.toOne", { name: employee.name, department: department.name });
}

const whyText = ({ fit, template }: TodayDelegationPreview, place: string | null, t: T): string => (fit === null ? t("today.give.whyTemplate", { name: template?.name ?? "" }) : fitTexts(fit, place, t).join(" "));

function startText({ starts: { now, behind, notReady }, receiver: { employee } }: TodayDelegationPreview, t: T): string {
  if (now) return t("today.give.startsNow");
  if (notReady !== null) return t("today.give.startsNot", { name: employee.name, why: notReady });
  return t("today.give.startsBehind", { name: employee.name, title: behind ?? "" });
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <section className={s.part} aria-label={title}>
      <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
        {title}
      </Text>
      {children}
    </section>
  );
}

function Lines({ of }: { of: readonly string[] }) {
  const s = useStyles();
  return (
    <ul className={s.list}>
      {of.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  );
}

// `place`: where the thing is, as the company's access names it (null: a conversation, which is no place of the company's).
export function DelegationPreview({ preview: p, changed, item, place, m }: { preview: TodayDelegationPreview; changed: readonly TodayBasisPart[]; item: TodayItemView; place: string | null; m: Moment }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { work, access, limits, shared, withheld, follows } = p;
  const { name } = p.receiver.employee;
  return (
    <>
      {changed.length > 0 ? (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{t("today.give.changed", { what: changed.map((x) => t(PART[x])).join(", ") })}</MessageBarBody>
        </MessageBar>
      ) : (
        <Text>{t("today.give.checkAbout")}</Text>
      )}
      <Part title={t("today.give.who")}>
        <dl className={o.dl}>
          <Fact name={t("today.give.to")}>{receiverText(p, t)}</Fact>
          <Fact name={t("today.give.why")}>{whyText(p, place, t)}</Fact>
          <Fact name={t("today.give.starts")}>{startText(p, t)}</Fact>
          {follows !== null && <Fact name={t("today.give.follows")}>{t("today.one.linkMission", { title: follows.title, state: t(MISSION_STATE[follows.state]) })}</Fact>}
        </dl>
      </Part>
      <Part title={t("today.give.wanted")}>
        <dl className={o.dl}>
          <Fact name={t("today.give.name")}>{work.title}</Fact>
          <Fact name={t("today.give.goal")}>
            <span className={s.text}>{work.goal}</span>
          </Fact>
          <Fact name={t("today.give.outputsAre")}>{work.deliverables.length === 0 ? t("today.give.nothingNamed") : <Lines of={work.deliverables.map((d) => (d.required ? d.name : t("today.give.optional", { name: d.name })))} />}</Fact>
          <Fact name={t("today.give.criteriaAre")}>{work.acceptanceCriteria.length === 0 ? t("today.give.nothingNamed") : <Lines of={work.acceptanceCriteria} />}</Fact>
          <Fact name={t("today.one.due")}>{work.deadline === null ? t("today.give.noDeadline") : momentText(work.deadline, m, t)}</Fact>
        </dl>
      </Part>
      <Part title={t("today.give.along")}>
        {withheld !== null && <Text className={o.warn}>{withheld.message}</Text>}
        {shared.length > 0 && (
          <>
            <Text size={200} className={o.muted}>
              {t("today.give.sharedAs", { name, ago: ago(p.checkedAt, m.now, t), provider: originName(item.origin, t) })}
            </Text>
            <dl className={o.dl}>
              {shared.map((x) => (
                <SharedField key={x.name} name={x.name} value={String(x.value)} />
              ))}
            </dl>
          </>
        )}
      </Part>
      <Part title={t("today.give.access")}>
        <dl className={o.dl}>
          <Fact name={t("today.give.mayRead")}>{access.place === null ? t("today.give.mayReadTalk") : t(access.reads ? "today.give.mayReadIt" : "today.give.mayNotReadIt", { name, place: access.place })}</Fact>
          {access.copies.length > 0 && <Fact name={t("today.give.copies")}>{access.copies.map((r) => (r.branch === null ? r.fullName : t("today.give.copyAt", { name: r.fullName, branch: r.branch }))).join(", ")}</Fact>}
          {access.notCopied !== null && <Fact name={t("today.give.copies")}>{access.notCopied.message}</Fact>}
        </dl>
      </Part>
      <Part title={t("today.give.limits")}>
        <Text>{[RUNTIME_LABELS[limits.runtime], limits.model, limits.effort].filter((x) => x !== null).join(" · ")}</Text>
        <Text>{t("today.give.limitsAre", { minutes: limits.minutes, cpu: cpuText(limits.cpuMillis), memory: sizeText(limits.memoryMiB) })}</Text>
      </Part>
    </>
  );
}

// One field that goes along, by the name and with the value its reader finds.
function SharedField({ name, value }: { name: string; value: string }) {
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <>
      <dt className={o.dt}>
        <Text size={200} className={s.name}>
          {name}
        </Text>
      </dt>
      <dd className={o.dd}>
        <Text size={300} className={s.text}>
          {value}
        </Text>
      </dd>
    </>
  );
}
