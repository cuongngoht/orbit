// THE WAY OF A DELIVERY (0.9.0, ADR 0067 F8): whose move is next, and where each step of it stands. It is the server's own
// answer (`deliveryReview.next`, `.steps`), the one Orbit Today, Needs me and the hand-in go by as well: only the words for
// it are chosen here.
import { Badge, Link, Text, makeStyles, mergeClasses, shorthands, tokens, type BadgeProps } from "@fluentui/react-components";
import { CheckmarkCircle16Filled, Circle16Regular, Clock16Regular, DismissCircle16Filled, Person16Filled } from "@fluentui/react-icons";
import type { FactoryChecksReview, FactoryDeliveryReviewView, FactoryMover, FactoryStepState } from "@orbit-web/contracts";
import type { ReactElement } from "react";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  yours: { ...shorthands.borderColor(tokens.colorBrandStroke1) },
  next: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  steps: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexWrap: "wrap", gap: "6px 18px", minWidth: 0 },
  step: { display: "inline-flex", alignItems: "center", gap: "5px", minWidth: 0 },
  icon: { display: "inline-flex", flexShrink: 0 },
  done: { color: tokens.colorPaletteGreenForeground1 },
  moving: { color: tokens.colorBrandForeground1 },
  quiet: { color: tokens.colorNeutralForeground3 },
});

const BADGE: Readonly<Record<FactoryMover, BadgeProps["color"]>> = { you: "warning", engineer: "brand", orbit: "brand", provider: "brand", nobody: "subtle" };

// Who checks what is there: the checks are GitHub's own, or Azure DevOps's.
export const checkedBy = (c: FactoryChecksReview, t: I18nContextValue["t"]): string => t(`factory.provider.${c.required[0]?.provider ?? "github_actions"}`);

// Over: accepted, or not.
const moveText = ({ next, state }: FactoryDeliveryReviewView, t: I18nContextValue["t"]): string => (next.move === "over" ? t(state === "ACCEPTED" ? "factory.way.accepted" : "factory.way.ended") : t(`factory.way.move.${next.move}`));

// `resultAt`: where its hand-in is decided on (null: here).
export function FactoryWay({ review, resultAt }: { review: FactoryDeliveryReviewView; resultAt: string | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { next, steps, checks } = review;
  const icons: Readonly<Record<Exclude<FactoryStepState, "not_needed">, ReactElement>> = {
    done: <CheckmarkCircle16Filled className={s.done} />,
    under_way: <Clock16Regular className={s.moving} />,
    yours: <Person16Filled className={o.warn} />,
    failed: <DismissCircle16Filled className={o.danger} />,
    not_yet: <Circle16Regular className={s.quiet} />,
  };
  return (
    <section className={mergeClasses(s.root, next.whose === "you" && s.yours)} aria-label={t("factory.way.title")}>
      <div className={s.next}>
        <Badge appearance="tint" color={BADGE[next.whose]}>
          {next.whose === "provider" ? t("factory.way.whose.provider", { provider: checkedBy(checks, t) }) : t(`factory.way.whose.${next.whose}`)}
        </Badge>
        <Text size={300} weight="semibold" className={o.wrap}>
          {moveText(review, t)}
        </Text>
        {resultAt !== null && (next.move === "accept" || next.move === "revise") && <Link href={resultAt}>{t("factory.way.result")}</Link>}
      </div>
      <ol className={s.steps} aria-label={t("factory.way.steps")}>
        {steps.flatMap(({ step, state }) =>
          state === "not_needed"
            ? []
            : [
                <li key={step} className={s.step}>
                  <span className={s.icon} aria-hidden>
                    {icons[state]}
                  </span>
                  <Text size={200}>
                    {t(`factory.way.step.${step}`)}
                    <span className={o.muted}>: {t(`factory.way.state.${state}`)}</span>
                  </Text>
                </li>,
              ],
        )}
      </ol>
    </section>
  );
}
