// THE OWNER'S DAY WITH THEIR CEO, ON ORBIT TODAY (0.9.0, F6): the plan it wrote, or why there is none -- never silence where
// the owner expects one. Until they said what their CEO is given, that is offered, once, and can be refused here; nothing is
// given before. The list of what waits needs none of it: whatever happens here, that stands.
import { Button, Link, Menu, MenuItemLink, MenuList, MenuPopover, MenuTrigger, Spinner, Text, makeStyles, mergeClasses } from "@fluentui/react-components";
import { Chat16Regular } from "@fluentui/react-icons";
import type { CeoDayBlock, CeoDayView } from "@orbit-web/contracts";
import { useId, useRef, type ReactNode, type RefObject } from "react";
import { hrefOf, officeHref, settingsHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { askHref, DAY_QUESTIONS, QUESTION_TEXT } from "../executive/questions";
import { ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { ceoDay } from "./ceoApi";
import { PlanBrief, PlanOver } from "./CeoPlan";
import { settingsOf } from "./day";
import { useGoesOn } from "./keyboard";
import { useTodayRead } from "./reads";
import { useSaid } from "./toasts";
import { momentText, type Moment } from "./words";

type T = I18nContextValue["t"];

const useStyles = makeStyles({
  card: { ":focus-visible": { outlineStyle: "none" } },
});

// Where what is in the way is put right. (Nothing puts right a day that is over, or one with nothing in it.)
const WHERE: Readonly<Partial<Record<CeoDayBlock, { key: MessageKey; href: () => string }>>> = {
  off: { key: "today.ceo.openSettings", href: () => settingsHref("ceo") },
  runtime_not_allowed: { key: "today.ceo.openSettings", href: () => settingsHref("ceo") },
  budget_used: { key: "today.ceo.openSettings", href: () => settingsHref("ceo") },
  briefing_off: { key: "today.ceo.openDay", href: () => settingsHref("today") },
  no_briefing: { key: "today.ceo.openDay", href: () => settingsHref("today") },
  no_company: { key: "today.page.createCompany", href: () => officeHref("overview") },
  no_ceo: { key: "today.ceo.openOffice", href: () => officeHref("overview") },
  ceo_unavailable: { key: "today.ceo.openOffice", href: () => officeHref("overview") },
  runtime_unsupported: { key: "today.ceo.openOffice", href: () => officeHref("overview") },
  policy: { key: "today.page.deniedOpen", href: () => hrefOf({ view: { view: "governance", page: "policy", item: null }, settings: null }) },
};

function Card({ title, box, children }: { title: string; box?: RefObject<HTMLElement | null>; children: ReactNode }) {
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  return (
    <section ref={box} tabIndex={-1} className={mergeClasses(o.card, s.card)} aria-labelledby={id}>
      <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
        {title}
      </Text>
      {children}
    </section>
  );
}

// What it could be given, before the owner said anything of it.
function Offer({ name, onChanged }: { name: string; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const said = useSaid();
  const act = useAction();
  // Kept as it is suggested: nothing is given, and it is not offered again.
  const refuse = () =>
    void act.run(async () => {
      const now = await ceoDay.settings();
      await ceoDay.save({ ...settingsOf(now), readsToday: false, plansDay: false, receiver: null }, now.version);
      said(t("today.ceo.saidRefused", { name }));
      await onChanged();
    });
  return (
    <Card title={t("today.ceo.offer", { name })}>
      <Text size={300}>{t("today.ceo.offerWhat", { name })}</Text>
      <div className={o.row}>
        <Button as="a" appearance="primary" className={o.touch} href={settingsHref("ceo")}>
          {t("today.ceo.offerChoose", { name })}
        </Button>
        <Button appearance="subtle" className={o.touch} disabledFocusable={act.busy} onClick={refuse}>
          {t("today.ceo.offerRefuse")}
        </Button>
      </div>
      <ProblemBar problem={act.problem} onLoadLatest={() => void onChanged()} />
    </Card>
  );
}

// The questions an owner has of their day, each begun in CEO Chat.
function AskMenu({ name }: { name: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button size="small" appearance="subtle" className={o.touch} icon={<Chat16Regular />}>
          {t("today.ceo.ask", { name })}
        </Button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {DAY_QUESTIONS.map((q) => (
            <MenuItemLink key={q} href={askHref(q)}>
              {t(QUESTION_TEXT[q])}
            </MenuItemLink>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

// One is on its way, or the last did not come.
function Newest({ d: { preparing: now, failed }, name }: { d: CeoDayView; name: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (now === null) return failed === null ? null : <Text className={o.warn}>{t("today.ceo.failed", { why: failed.message })}</Text>;
  return (
    <div role="status" className={o.stack}>
      <Spinner size="tiny" labelPosition="after" label={t(now.running ? "today.ceo.writing" : "today.ceo.waits", { name })} style={{ justifyContent: "flex-start" }} />
      {now.waiting !== null && (
        <Text size={200} className={o.muted}>
          {now.waiting}
        </Text>
      )}
    </div>
  );
}

// What is in the way of another one, and when the next comes by itself: with nothing on its way and none to take.
function NextOne({ d: { plan, blocked, next }, name, m }: { d: CeoDayView; name: string; m: Moment }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const where = blocked === null ? undefined : WHERE[blocked.code];
  return (
    <>
      {blocked !== null && (
        <Text size={plan === null ? 300 : 200} className={plan === null ? undefined : o.muted}>
          {blocked.message} {where !== undefined && <Link href={where.href()}>{t(where.key)}</Link>}
        </Text>
      )}
      {next !== null && (
        <Text size={200} className={o.muted}>
          {t("today.ceo.next", { name, when: momentText(next.at, m, t) })}
        </Text>
      )}
    </>
  );
}

const titleOf = ({ plan, day }: CeoDayView, name: string, t: T): string => (plan !== null && plan.period === day ? t("today.ceo.planOf", { name: plan.author.name }) : t("today.ceo.title", { name }));

function Shown({ d, name, m, go, onChanged }: { d: CeoDayView; name: string; m: Moment; go: OfficeGo; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const act = useAction();
  const box = useRef<HTMLElement>(null);
  const goesOn = useGoesOn(() => box.current);
  const { plan, runs, readsToday } = d;
  const again = async (): Promise<void> => {
    await onChanged();
    goesOn();
  };
  // Refused, what is in the way is on the page once it is read again.
  const prepare = () => void act.run(ceoDay.prepare).then(again);
  const can = d.blocked === null && d.preparing === null;
  return (
    <Card title={titleOf(d, name, t)} box={box}>
      <Newest d={d} name={name} />
      {plan?.open === true && <PlanBrief plan={plan} m={m} go={go} onChanged={again} />}
      {plan?.open === false && <PlanOver plan={plan} m={m} go={go} />}
      {plan?.open !== true && d.preparing === null && <NextOne d={d} name={name} m={m} />}
      {(can || readsToday) && (
        <div className={o.row}>
          {can && (
            <Button size="small" appearance={plan === null ? "primary" : "subtle"} className={o.touch} disabledFocusable={act.busy} onClick={prepare}>
              {t(plan === null && d.failed === null ? "today.ceo.prepare" : "today.ceo.again")}
            </Button>
          )}
          {readsToday && <AskMenu name={name} />}
          {can && runs.used > 0 && (
            <Text size={200} className={o.muted}>
              {t("today.ceo.runs", { used: runs.used, allowed: runs.allowed })}
            </Text>
          )}
        </div>
      )}
      <ProblemBar problem={act.problem} onLoadLatest={() => void onChanged()} />
    </Card>
  );
}

// What the board shows changed with it: a time set aside is on the list too.
export function CeoDayCard({ m, go, onChanged }: { m: Moment; go: OfficeGo; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const read = useTodayRead<CeoDayView>((signal) => ceoDay.day(signal), []);
  const d = read.data;
  const again = async (): Promise<void> => {
    await Promise.all([read.reload(), onChanged()]);
  };
  // Of a page that may not be read, the page itself says so.
  if (d === null)
    return read.error === null || read.denied || read.gone ? null : (
      <Card title={t("today.ceo.title", { name: t("today.ceo.yourCeo") })}>
        <Text>{read.error}</Text>
        <span>
          <Button size="small" className={o.touch} onClick={() => void read.reload()}>
            {t("today.page.tryAgain")}
          </Button>
        </span>
      </Card>
    );
  const name = d.ceo?.name ?? t("today.ceo.yourCeo");
  if (!d.chosen) return d.ceo === null ? null : <Offer name={name} onChanged={again} />;
  // They said that it is given nothing: only a plan it wrote before that is still theirs to look at.
  if (d.blocked?.code === "off" && d.plan === null) return null;
  return <Shown d={d} name={name} m={m} go={go} onChanged={again} />;
}
