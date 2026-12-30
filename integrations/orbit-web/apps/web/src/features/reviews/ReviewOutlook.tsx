// WHAT A RULE ABOUT REVIEWS WOULD DO, as it is written here, with the reviews that wait for the person now (0.9.0, F7): what
// stands in its way whatever waits, and what would become of each. Asking for it starts nothing and writes nothing.
import { Badge, Button, Link, MessageBar, MessageBarBody, Spinner, Text, makeStyles } from "@fluentui/react-components";
import type { ReviewRulePreview, ReviewRuleView, ReviewRuleWaiting, SaveReviewRule, TriggerRuleView } from "@orbit-web/contracts";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { ProblemBar, useOfficeStyles, when } from "../office/parts";
import { sinceText } from "../today/words";
import { reviews } from "./reviewsApi";
import { OUTLOOK } from "./words";

const useStyles = makeStyles({
  problems: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
  title: { overflowWrap: "anywhere", minWidth: 0 },
});

// A rule as it stands, as it would be written again; null: whom it names is in no department now.
export const asWritten = ({ rule, departmentId, employeeId, limits }: ReviewRuleView): SaveReviewRule | null =>
  departmentId === null || rule.document.review === null ? null : { name: rule.name, departmentId, employeeId, review: rule.document.review, limits };

function Waiting({ x, now }: { x: ReviewRuleWaiting; now: string }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { key, colour } = OUTLOOK[x.outlook];
  return (
    <li className={o.stack} style={{ gap: "2px" }}>
      <span className={o.row}>
        <Badge appearance="tint" color={colour} style={{ borderRadius: "9999px", whiteSpace: "nowrap" }}>
          {t(key)}
        </Badge>
        <Link href={officeHref("today", x.key)} className={s.title}>
          {[x.label, x.title].filter((v) => v !== null).join(" ")}
        </Link>
      </span>
      <Text size={200} className={o.muted} title={when(x.since.at)}>
        {[x.place, sinceText(x.since, "review_requested", now, t), x.why].filter((v) => v !== null).join(" · ")}
      </Text>
    </li>
  );
}

function Said({ v }: { v: ReviewRulePreview }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const now = v.waiting.filter((x) => x.outlook === "prepare").length;
  return (
    <>
      {v.problems.length > 0 && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            {t("reviews.outlook.problems")}
            <ul className={s.problems}>
              {v.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </MessageBarBody>
        </MessageBar>
      )}
      <Text role="status">{v.waiting.length === 0 ? t("reviews.outlook.none") : now === 0 ? t("reviews.outlook.sumNone") : t("reviews.outlook.sum", { n: now, all: v.waiting.length + v.more })}</Text>
      {v.waiting.length > 0 && (
        <ul className={o.list} aria-label={t("reviews.outlook.listAria")}>
          {v.waiting.map((x) => (
            <Waiting key={x.key} x={x} now={v.asOf} />
          ))}
        </ul>
      )}
      {v.more > 0 && (
        <Text size={200} className={o.muted}>
          {t("reviews.outlook.more", { n: v.more })}
        </Text>
      )}
    </>
  );
}

// `body`: the rule as it is written now; the same rule is not asked about twice.
export function ReviewOutlook({ body, ruleId, onClose }: { body: SaveReviewRule; ruleId: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const read = useResource<ReviewRulePreview>(() => reviews.preview(body, ruleId), [JSON.stringify(body), ruleId], { keepPrevious: false });
  return (
    <section className={o.inset} aria-label={t("reviews.outlook.title")} aria-busy={read.loading}>
      <Text weight="semibold">{t("reviews.outlook.title")}</Text>
      <Text size={200} className={o.muted}>
        {t("reviews.outlook.about")}
      </Text>
      {read.data !== null ? <Said v={read.data} /> : read.error !== null ? <ProblemBar problem={{ text: read.error, stale: false }} /> : <Spinner size="tiny" label={t("reviews.outlook.reading")} />}
      <div>
        <Button size="small" className={o.touch} onClick={onClose}>
          {t("reviews.outlook.close")}
        </Button>
      </div>
    </section>
  );
}

// The same of a rule as it stands.
export function TryReviewRule({ rule, onClose }: { rule: TriggerRuleView; onClose: () => void }) {
  const { t } = useI18n();
  const read = useResource<ReviewRuleView>((signal) => reviews.rule(rule.id, signal), [rule.id, rule.version], { keepPrevious: false });
  if (read.data === null) return read.error !== null ? <ProblemBar problem={{ text: read.error, stale: false }} /> : <Spinner size="tiny" label={t("reviews.outlook.reading")} />;
  const body = asWritten(read.data);
  return body === null ? <ProblemBar problem={{ text: t("reviews.rule.moved"), stale: false }} /> : <ReviewOutlook body={body} ruleId={rule.id} onClose={onClose} />;
}
