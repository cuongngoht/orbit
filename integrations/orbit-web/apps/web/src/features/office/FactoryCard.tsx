// THE SOFTWARE FACTORY IN THE OFFICE (ADR 0065 §19.1): who works there and on what AI, what is under way and what waits, what
// was verified, what stands in its way -- with the act that ends each beside it -- and what a person does about the whole.
//
// (0.9.0) What could not be read is said: in 0.8.2 measurements that were not there read "0 verified", and a Factory that
// could not be asked was no card at all.
import { Badge, Button, Link, MessageBar, MessageBarActions, MessageBarBody, Text, makeStyles, mergeClasses, shorthands, tokens, type BadgeProps } from "@fluentui/react-components";
import { Add16Regular, ArrowRight16Regular, Settings16Regular } from "@fluentui/react-icons";
import { RUNTIME_LABELS, type FactoryOperationalMetricsView, type FactoryOrderView, type FactoryReadinessBlocker, type FactoryReadinessStatus, type FactoryReadinessView } from "@orbit-web/contracts";
import { useRef, useState, type ReactNode } from "react";
import { officeHref, settingsHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { FactoryTransferDialog } from "../executive/FactoryTransferDialog";
import { useResourceSummary } from "../resources/ComputeStorageSection";
import { cpuText, sizeText } from "../resources/format";
import { useGoesOn, useOpener } from "../today/keyboard";
import { ResumeFactory, SuspendFactory, TurnOffFactory } from "./FactoryActs";
import { factoryApi } from "./factoryApi";
import { FactorySetupDialog } from "./FactorySetupDialog";
import { blockerWords, orderState } from "./factoryWords";
import { ProblemBar, useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  title: { outlineStyle: "none" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: "10px", minWidth: 0 },
  tile: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  figure: { fontVariantNumeric: "tabular-nums" },
  targets: { display: "flex", flexWrap: "wrap", gap: "4px", marginTop: "2px" },
  latest: { paddingTop: "8px", paddingRight: "12px", paddingBottom: "8px", paddingLeft: "12px", borderRadius: "10px", backgroundColor: tokens.colorNeutralBackground2, ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2) },
});

const TONE: Readonly<Record<FactoryReadinessStatus, BadgeProps["color"]>> = { UNPROVISIONED: "subtle", SETUP_REQUIRED: "warning", PROVISIONING: "informative", SUSPENDED: "danger", NOT_READY: "warning", READY: "success" };

function Tile({ title, is, children }: { title: string; is: string; children?: ReactNode }) {
  const o = useOfficeStyles();
  const s = useStyles();
  return (
    <div className={s.tile} role="group" aria-label={title}>
      <Text size={200} className={o.muted}>
        {title}
      </Text>
      <Text size={300} weight="semibold" className={s.figure}>
        {is}
      </Text>
      {children}
    </div>
  );
}

function Tiles({ r, metrics }: { r: FactoryReadinessView; metrics: FactoryOperationalMetricsView | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const budget = useResourceSummary().data?.budget ?? null;
  const posts = { n: r.headcount, of: r.positions };
  return (
    <div className={s.grid}>
      <Tile title={t("factory.card.engineer")} is={r.employeeName ?? t("factory.card.engineer.none")}>
        <Text size={200}>{r.sandboxState === null ? t("factory.card.engineer.noDesk", posts) : t("factory.card.engineer.desk", { ...posts, state: t(`office.employee.sandbox.${r.sandboxState}`) })}</Text>
      </Tile>
      <Tile title={t("factory.card.runsOn")} is={r.runtime === null ? t("factory.card.runsOn.nothing") : RUNTIME_LABELS[r.runtime]}>
        {r.model !== null && <Text size={200}>{t("factory.card.runsOn.model", { model: r.model, strategy: t(`factory.strategy.${r.resourceStrategy}`) })}</Text>}
        {budget !== null && (
          <Text size={100} className={o.muted}>
            {t("factory.card.account", { cpu: cpuText(budget.cpuMillis), memory: sizeText(budget.memoryMiB), storage: sizeText(budget.storageMiB) })}
          </Text>
        )}
      </Tile>
      <Tile title={t("factory.card.work")} is={t(r.activeOrderId === null ? "factory.card.work.none" : "factory.card.work.one")}>
        <Text size={200}>{t("factory.card.work.queued", { n: r.queuedOrders })}</Text>
        <div className={s.targets} role="group" aria-label={t("factory.card.targets")}>
          {r.supportedTargets.map((x) => (
            <Badge key={x} size="small" appearance="outline">
              {t(`factory.target.${x}`)}
            </Badge>
          ))}
        </div>
      </Tile>
      <Tile title={t("factory.card.verified")} is={metrics === null ? t("factory.card.unread") : t("factory.card.verified.n", { n: metrics.verifiedCandidateCount })}>
        {metrics !== null && <Text size={200}>{t("factory.card.repairs", { n: metrics.totalRepairCount })}</Text>}
      </Tile>
    </div>
  );
}

// ---- what stands in its way ------------------------------------------------------------------------------------------------------

// (While it is suspended its engineer is too: that is one thing, said once.)
const standing = (r: FactoryReadinessView): FactoryReadinessBlocker[] => (r.suspended ? r.blockers.filter((b) => b.code !== "appointment_suspended" && b.code !== "employee_ineligible") : r.blockers);

function Blockers({ r, act }: { r: FactoryReadinessView; act: (code: string) => ReactNode }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const all = standing(r);
  if (all.length === 0) return null;
  return (
    <div className={o.stack} role="group" aria-label={t("factory.card.blockers")}>
      {all.map((b) => {
        const { title, what } = blockerWords(b, r.suspendedReason, t);
        const does = act(b.code);
        return (
          <MessageBar key={b.code} intent={b.code === "sandbox_provisioning" ? "info" : "warning"} layout="multiline">
            <MessageBarBody>
              <Text size={200} weight="semibold">
                {title}.
              </Text>{" "}
              <Text size={200}>{what}</Text>
            </MessageBarBody>
            {does !== null && <MessageBarActions>{does}</MessageBarActions>}
          </MessageBar>
        );
      })}
    </div>
  );
}

// What came of nothing yet: each is dealt with in a place of its own, and this leads there.
function Open({ m }: { m: FactoryOperationalMetricsView }) {
  const { t } = useI18n();
  const [unknown, yours, records] = [m.overdueUnknownEffectsCount, m.pendingHumanReconciliationsCount, m.publicationFailuresCount];
  if (unknown + yours + records === 0) return null;
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        {unknown > 0 && <Text size={200}>{unknown === 1 ? t("factory.card.unknown.one") : t("factory.card.unknown.many", { n: unknown })} </Text>}
        {yours > 0 && <Text size={200}>{yours === 1 ? t("factory.card.yours.one") : t("factory.card.yours.many", { n: yours })} </Text>}
        {unknown + yours > 0 && (
          <>
            <Link inline href={settingsHref("activity")}>
              {t("factory.card.activity")}
            </Link>{" "}
          </>
        )}
        {records > 0 && (
          <>
            <Text size={200}>{records === 1 ? t("factory.card.records.one") : t("factory.card.records.many", { n: records })} </Text>
            <Link inline href={officeHref("inbox")}>
              {t("factory.card.inbox")}
            </Link>
          </>
        )}
      </MessageBarBody>
    </MessageBar>
  );
}

function Latest({ order, go }: { order: FactoryOrderView; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  return (
    <div className={mergeClasses(o.between, s.latest)} role="group" aria-label={t("factory.card.latest")}>
      <div className={o.row}>
        <Text size={200} weight="semibold">
          {t("factory.card.latest")}
        </Text>
        <Badge size="small" appearance="tint" color="brand">
          {t(`factory.stage.${order.stage}`)}
        </Badge>
        <Badge size="small" appearance="outline">
          {t(`factory.target.${order.deliveryTarget}`)}
        </Badge>
        <Text size={200} className={o.muted}>
          {orderState(order.state, t)}
        </Text>
      </div>
      <Button size="small" appearance="subtle" icon={<ArrowRight16Regular />} iconPosition="after" className={o.touch} onClick={() => go("mission", order.missionId)}>
        {t("factory.card.latest.open")}
      </Button>
    </div>
  );
}

// ---- the card --------------------------------------------------------------------------------------------------------------------

export function FactoryOfficeCard({ go, onChanged }: { go: OfficeGo; onChanged?: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [open, setOpen] = useState<"engineer" | "work" | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const goesOn = useGoesOn(() => heading.current);
  const byEngineer = useOpener(open === "engineer");
  const byWork = useOpener(open === "work");
  const readiness = useResource<FactoryReadinessView>((signal) => factoryApi.readiness(signal), []);
  const r = readiness.data;
  const on = r !== null && r.status !== "UNPROVISIONED";
  const metrics = useResource<FactoryOperationalMetricsView>(on ? (signal) => factoryApi.metrics(signal) : null, [on]);
  const orders = useResource<FactoryOrderView[]>(on ? (signal) => factoryApi.orders(signal) : null, [on]);
  if (!on && readiness.error === null) return null;

  const latest = orders.data?.[0] ?? null;
  const again = (): Promise<void> => readiness.reload();
  const act = (code: string): ReactNode => {
    if (code === "engineer_not_configured") {
      return (
        <Button ref={byEngineer} size="small" appearance="primary" className={o.touch} onClick={() => setOpen("engineer")}>
          {t("factory.card.setUp")}
        </Button>
      );
    }
    if (code === "factory_suspended" || code === "appointment_suspended") return <ResumeFactory onDone={again} goesOn={goesOn} />;
    return code === "employee_ineligible" ? <Link href={settingsHref("ai-connections")}>{t("factory.card.connections")}</Link> : null;
  };
  return (
    <section className={o.card} aria-label={t("factory.hub.title")}>
      <div className={o.between}>
        <div className={o.row}>
          <Text as="h2" ref={heading} tabIndex={-1} size={400} weight="semibold" className={mergeClasses(o.headingReset, s.title)}>
            {t("factory.hub.title")}
          </Text>
          {on && (
            <Badge appearance="tint" color={TONE[r.status]}>
              {t(`factory.status.${r.status}`)}
            </Badge>
          )}
        </div>
        {on && (
          <div className={o.row}>
            {r.status === "READY" && (
              <Button ref={byWork} size="small" appearance="primary" icon={<Add16Regular />} className={o.touch} onClick={() => setOpen("work")}>
                {t("factory.card.new")}
              </Button>
            )}
            {r.employeeId !== null && (
              <Button ref={byEngineer} size="small" icon={<Settings16Regular />} className={o.touch} onClick={() => setOpen("engineer")}>
                {t("factory.card.change")}
              </Button>
            )}
            {r.departmentId !== null && (
              <Button size="small" appearance="outline" className={o.touch} onClick={() => go("department", r.departmentId)}>
                {t("factory.card.department")}
              </Button>
            )}
            <Button size="small" appearance="outline" className={o.touch} onClick={() => go("company", "integrations")}>
              {t("factory.card.hub")}
            </Button>
            {r.employeeId !== null && !r.suspended && <SuspendFactory onDone={again} goesOn={goesOn} />}
            <TurnOffFactory
              goesOn={goesOn}
              onDone={async () => {
                await again();
                onChanged?.();
              }}
            />
          </div>
        )}
      </div>
      <ProblemBar problem={readiness.error === null ? null : { text: t("factory.hub.unread", { error: readiness.error }), stale: false }} />
      {on && (
        <>
          <Tiles r={r} metrics={metrics.data} />
          <Blockers r={r} act={act} />
          {metrics.data !== null && <Open m={metrics.data} />}
          <ProblemBar problem={metrics.error === null && orders.error === null ? null : { text: t("factory.unread", { error: metrics.error ?? orders.error ?? "" }), stale: false }} />
          {latest !== null && <Latest order={latest} go={go} />}
          {open === "engineer" && <FactorySetupDialog open readiness={r} onClose={() => setOpen(null)} onSaved={again} onLatest={again} />}
          {open === "work" && (
            <FactoryTransferDialog
              open
              onClose={() => setOpen(null)}
              onTransferred={(result) => {
                void again();
                void orders.reload();
                go("mission", result.missionId);
              }}
            />
          )}
        </>
      )}
    </section>
  );
}
