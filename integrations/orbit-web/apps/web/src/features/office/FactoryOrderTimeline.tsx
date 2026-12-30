// WHAT THE SOFTWARE FACTORY DID FOR ONE WORK ORDER (ADR 0065 §19.4): how far its work is, what was found on the way and by whom,
// what an independent verification says, and what was done outside Orbit Web. All of it is read off what was written down --
// checkpoints, evidence, signed receipts, attempts -- and nothing is guessed: no percentage, and no stage called done that the
// work never went through.
//
// It is read again as the mission moves (0.9.0): what is done outside Orbit Web goes on by itself. What stands in its way is
// said once, by the part that deals with it.
import { Badge, Button, MessageBar, MessageBarBody, Select, Text, makeStyles, mergeClasses, shorthands, tokens, type BadgeProps } from "@fluentui/react-components";
import { ArrowSwap16Regular } from "@fluentui/react-icons";
import { FACTORY_STAGES, RUNTIME_KINDS, RUNTIME_LABELS, isRuntimeKind, type EvidenceClassification, type FactoryEffectView, type FactoryEvidenceRecordView, type FactoryOrderView, type FactoryStage, type FactoryVerificationReceiptView, type RuntimeKind } from "@orbit-web/contracts";
import { useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useOpener } from "../today/keyboard";
import { factoryApi, useMissionOrder } from "./factoryApi";
import { FactoryDeliveryReviewCard, OrderUnread } from "./FactoryDeliveryReviewCard";
import { FactoryEffects, isLeftOpen } from "./FactoryEffects";
import { Facts, type Fact } from "./FactoryParts";
import { evidenceKind, orderState, recorderOf } from "./factoryWords";
import { ProblemBar, short, useAction, useOfficeStyles, when } from "./parts";

const useStyles = makeStyles({
  stages: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 190px), 1fr))", gap: "8px", minWidth: 0 },
  stage: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke3),
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  // (A table wider than its page is scrolled, by the keyboard too.)
  scrolls: { width: "100%", overflowX: "auto", minWidth: 0 },
  table: { width: "100%", minWidth: "640px", borderCollapse: "collapse", fontSize: tokens.fontSizeBase200 },
  cell: { textAlign: "left", verticalAlign: "top", paddingTop: "6px", paddingRight: "10px", paddingBottom: "6px", paddingLeft: 0, ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke3) },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  next: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
});

// ---- how far it is -------------------------------------------------------------------------------------------------------------

export type StageState = "done" | "under_way" | "waits" | "failed" | "ended" | "left_out" | "not_needed" | "not_yet";
const STAGE_COLOR: Readonly<Record<StageState, BadgeProps["color"]>> = { done: "success", under_way: "brand", waits: "warning", failed: "danger", ended: "subtle", left_out: "subtle", not_needed: "subtle", not_yet: "informative" };

const nowAt = (order: FactoryOrderView): StageState => {
  if (order.state === "FAILED") return "failed";
  if (order.state === "CANCELLED") return "ended";
  if (order.state === "DELIVERED" || order.state === "ACCEPTED") return "done";
  return order.state === "BLOCKED" || (order.checkpoints[0]?.waitingReason ?? null) !== null ? "waits" : "under_way";
};

// Each stage of an order, by what was written down of it. A repair is a stage of its own only where one was made.
export function stagesOf(order: FactoryOrderView): { stage: FactoryStage; state: StageState }[] {
  const leftOut = new Set(order.excludedStages.map((e) => e.stage));
  const written = new Set(order.checkpoints.map((c) => c.stage));
  const at = FACTORY_STAGES.indexOf(order.stage);
  const passed = (stage: FactoryStage): StageState => (stage === "BOUNDED_REPAIR" && !written.has(stage) ? "not_needed" : "done");
  return FACTORY_STAGES.map((stage, i) => {
    if (leftOut.has(stage)) return { stage, state: "left_out" };
    if (stage === order.stage) return { stage, state: nowAt(order) };
    return { stage, state: i < at || written.has(stage) ? passed(stage) : "not_yet" };
  });
}

function Stages({ order }: { order: FactoryOrderView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const last = order.checkpoints[0]?.completedStep ?? null;
  return (
    <ul className={s.stages} aria-label={t("factory.order.stages")}>
      {stagesOf(order).map((x) => (
        <li key={x.stage} className={s.stage}>
          <div className={o.between}>
            <Text size={200} weight="semibold">
              {t(`factory.stage.${x.stage}`)}
            </Text>
            <Badge size="small" appearance="tint" color={STAGE_COLOR[x.state]}>
              {t(`factory.stage.state.${x.state}`)}
            </Badge>
          </div>
          {x.state === "under_way" && last !== null && (
            <Text size={200} className={o.muted}>
              {t("factory.stage.last", { step: last })}
            </Text>
          )}
        </li>
      ))}
    </ul>
  );
}

// ---- what was found ------------------------------------------------------------------------------------------------------------

function Table({ title, columns, children }: { title: string; columns: readonly string[]; children: ReactNode }) {
  const s = useStyles();
  return (
    <div className={s.scrolls} role="region" aria-label={title} tabIndex={0}>
      <table className={s.table} aria-label={title}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" className={s.cell}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const SURE_COLOR: Readonly<Record<EvidenceClassification, BadgeProps["color"]>> = { VERIFIED: "success", OBSERVED: "brand", INFERRED: "informative", UNKNOWN: "subtle", BLOCKED: "danger" };
const FIRST = 12;

function Evidence({ evidence }: { evidence: readonly FactoryEvidenceRecordView[] }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [all, setAll] = useState(false);
  const title = t("factory.evidence.title");
  return (
    <div className={o.stack}>
      <div className={o.between}>
        <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
          {title}
        </Text>
        {evidence.length > FIRST && (
          <Button size="small" appearance="subtle" className={o.touch} aria-expanded={all} onClick={() => setAll(!all)}>
            {t(all ? "factory.evidence.fewer" : "factory.evidence.all", { n: all ? FIRST : evidence.length })}
          </Button>
        )}
      </div>
      <Table title={title} columns={[t("factory.evidence.sure"), t("factory.evidence.what"), t("factory.evidence.says"), t("factory.evidence.recordedBy"), t("factory.evidence.revision"), t("factory.evidence.seen")]}>
        {evidence.slice(0, all ? evidence.length : FIRST).map((e) => (
          <tr key={e.id}>
            <td className={s.cell}>
              <Badge size="small" appearance="tint" color={SURE_COLOR[e.classification]}>
                {t(`factory.evidence.class.${e.classification}`)}
              </Badge>
            </td>
            <td className={s.cell}>{evidenceKind(e.sourceKind, t)}</td>
            <td className={s.cell}>{e.summary}</td>
            <td className={s.cell}>{recorderOf(e.recordedBy, t)}</td>
            <td className={mergeClasses(s.cell, s.mono)}>{short(e.revision)}</td>
            <td className={s.cell}>{when(e.observedAt)}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function Receipts({ receipts }: { receipts: readonly FactoryVerificationReceiptView[] }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const title = t("factory.receipts.title");
  return (
    <div className={o.stack}>
      <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
        {title}
      </Text>
      <Table title={title} columns={[t("factory.receipts.criterion"), t("factory.receipts.with"), t("factory.receipts.tree"), t("factory.receipts.tests"), t("factory.receipts.result")]}>
        {receipts.map((r) => (
          <tr key={r.id}>
            <td className={s.cell}>{r.criterionKey}</td>
            <td className={s.cell}>
              {r.suiteKey}@{r.suiteVersion}
            </td>
            <td className={mergeClasses(s.cell, s.mono)}>{short(r.candidateTree)}</td>
            <td className={s.cell}>{t("factory.verified.counts", { passed: r.passedCount, failed: r.failedCount, skipped: r.skippedCount })}</td>
            <td className={s.cell}>
              <Badge size="small" appearance="tint" color={r.verdict === "PASS" ? "success" : "danger"}>
                {t(`factory.verdict.${r.verdict}`)}
              </Badge>
            </td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

// ---- the AI its next attempt runs on -------------------------------------------------------------------------------------------

function NextAi({ now, busy, onUse, onClose }: { now: RuntimeKind | null; busy: boolean; onUse: (r: RuntimeKind) => void; onClose: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [next, setNext] = useState<RuntimeKind>(RUNTIME_KINDS.find((r) => r !== now) ?? RUNTIME_KINDS[0]);
  return (
    <div className={s.next}>
      <Text id="factory-next-ai" size={200} weight="semibold">
        {t("factory.order.ai.next")}
      </Text>
      <Select value={next} aria-labelledby="factory-next-ai" onChange={(_, d) => setNext(d.value as RuntimeKind)}>
        {RUNTIME_KINDS.map((r) => (
          <option key={r} value={r}>
            {RUNTIME_LABELS[r]}
          </option>
        ))}
      </Select>
      <Button size="small" appearance="primary" className={o.touch} disabledFocusable={busy} onClick={() => onUse(next)}>
        {t("factory.order.ai.use")}
      </Button>
      <Button size="small" appearance="subtle" className={o.touch} disabledFocusable={busy} onClick={onClose}>
        {t("factory.bindings.form.cancel")}
      </Button>
    </div>
  );
}

// ---- all of it -----------------------------------------------------------------------------------------------------------------

// What nothing else on the page says of an order that stands still (null: something does, or it goes on). What its pull request
// waits for is said in its own panel, and whose move it is above that.
function useStandsStill(order: FactoryOrderView): string | null {
  const { t } = useI18n();
  const open = order.actions.filter(isLeftOpen).length;
  if (open > 0) return t(open === 1 ? "factory.effects.attention.one" : "factory.effects.attention.many", { count: open });
  if (order.state === "FAILED") return t("factory.order.failed");
  if (order.state !== "BLOCKED") return null;
  const last = order.checkpoints[0] ?? null;
  const why = last?.waitingReason ?? null;
  const { pullRequest } = order.deliveryReview;
  const saidOfPull = (why !== null && why === pullRequest.reason) || ((last?.pendingDecisionKey ?? null) !== null && last?.pendingDecisionKey === pullRequest.approvalId);
  if (saidOfPull) return null;
  return why === null ? t("factory.order.waits") : t("factory.order.waits.why", { why });
}

// No attempt comes after these.
const OVER: readonly string[] = ["ACCEPTED", "CANCELLED", "FAILED", "DELIVERED"];

function Order({ order, reload }: { order: FactoryOrderView; reload: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { busy, problem, run } = useAction();
  const [looking, setLooking] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const another = useOpener(choosing);
  const still = useStandsStill(order);
  const last = order.checkpoints[0] ?? null;
  const ai = last?.currentRuntime ?? null;
  const evidence = order.evidence ?? [];
  const receipts = order.verificationReceipts ?? [];

  const act = async (work: () => Promise<string>): Promise<boolean> => {
    setSaid(null);
    return run(async () => {
      setSaid(await work());
      await reload();
    });
  };
  const lookAgain = async (e: FactoryEffectView & { intentId: string }): Promise<void> => {
    setLooking(e.intentId);
    await act(async () => t(`factory.effects.said.${(await factoryApi.reconcileIntent(e.intentId)).action}`));
    setLooking(null);
  };
  const use = async (next: RuntimeKind): Promise<void> => {
    const went = await act(async () => {
      await factoryApi.selectRuntime(order.id, { mode: "FIXED", preferredRuntime: next });
      return t("factory.order.ai.said", { ai: RUNTIME_LABELS[next] });
    });
    if (went) setChoosing(false);
  };

  const facts: Fact[] = [
    ...(ai === null ? [] : [[t("factory.order.ai"), isRuntimeKind(ai) ? RUNTIME_LABELS[ai] : ai] as const]),
    ...(last?.candidateTree ? [[t("factory.receipts.tree"), <span key="tree" className={s.mono}>{short(last.candidateTree)}</span>] as const] : []),
    [t("factory.order.requirement"), <span key="requirement" className={s.mono}>{short(order.requirementDigest, 16)}</span>],
    [t("factory.order.given"), <span key="given" className={s.mono}>{short(order.transferDigest, 16)}</span>],
  ];
  return (
    <section className={o.card} aria-labelledby="factory-order-heading">
      <div className={o.between}>
        <Text as="h2" id="factory-order-heading" size={400} weight="semibold" className={o.headingReset}>
          {t("factory.order.title")}
        </Text>
        <div className={o.row}>
          <Badge appearance="tint" color="brand">
            {t("factory.order.target", { target: t(`factory.target.${order.deliveryTarget}`) })}
          </Badge>
          <Badge appearance="outline">{orderState(order.state, t)}</Badge>
          {!OVER.includes(order.state) && (
            <Button ref={another} size="small" appearance="outline" icon={<ArrowSwap16Regular />} className={o.touch} aria-expanded={choosing} disabledFocusable={busy} onClick={() => setChoosing(!choosing)}>
              {t("factory.order.ai.another")}
            </Button>
          )}
        </div>
      </div>
      {choosing && <NextAi now={ai !== null && isRuntimeKind(ai) ? ai : null} busy={busy} onUse={(next) => void use(next)} onClose={() => setChoosing(false)} />}
      <div role="status">{said !== null && <Text size={200}>{said}</Text>}</div>
      <ProblemBar problem={problem} />
      <FactoryDeliveryReviewCard order={order} onChanged={reload} />
      {still !== null && (
        <MessageBar intent={order.state === "FAILED" ? "error" : "warning"} layout="multiline">
          <MessageBarBody>{still}</MessageBarBody>
        </MessageBar>
      )}
      <Stages order={order} />
      <Facts facts={facts} />
      {evidence.length > 0 && <Evidence evidence={evidence} />}
      {receipts.length > 0 && <Receipts receipts={receipts} />}
      <FactoryEffects effects={order.actions} busy={looking} onLook={(e) => void lookAgain(e)} />
    </section>
  );
}

export function FactoryOrderTimeline({ missionId }: { missionId: string }) {
  const read = useMissionOrder(missionId);
  return read.data === null ? <OrderUnread error={read.error} /> : <Order order={read.data} reload={read.reload} />;
}
