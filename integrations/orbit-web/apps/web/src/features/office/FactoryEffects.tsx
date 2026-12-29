// WHAT A WORK ORDER HAD DONE OUTSIDE ORBIT WEB, the last first: what was proposed, and what became of each. Where its pull
// request stands, and what may be done about it, is said in its own panel (FactoryPullRequest): here it is a line of the history.
// Of an operation done in one step whose outcome nobody knows, a person has it looked up here, which never does it again.
import { Badge, Button, Text, makeStyles, mergeClasses, shorthands, tokens, type BadgeProps } from "@fluentui/react-components";
import type { FactoryEffectView } from "@orbit-web/contracts";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  wrap: { width: "100%", overflowX: "auto", minWidth: 0 },
  table: { width: "100%", minWidth: "560px", borderCollapse: "collapse", fontSize: tokens.fontSizeBase200 },
  cell: { textAlign: "left", verticalAlign: "top", paddingTop: "6px", paddingRight: "10px", paddingBottom: "6px", paddingLeft: "0", ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke3) },
});

// What each operation there is called.
export const OPERATION_NAME: Readonly<Record<string, MessageKey>> = {
  pull_request: "factory.effects.op.pull_request",
  git_merge: "factory.effects.op.git_merge",
  staging_deploy: "factory.effects.op.staging_deploy",
  db_external_write: "factory.effects.op.db_external_write",
  production_deploy: "factory.effects.op.production_deploy",
  production_migrate: "factory.effects.op.production_migrate",
  rollback: "factory.effects.op.rollback",
};

interface Said {
  key: MessageKey;
  color: BadgeProps["color"];
}
const ENDED: Readonly<Record<string, Said>> = {
  completed: { key: "factory.effects.state.done", color: "success" },
  failed: { key: "factory.effects.state.failed", color: "danger" },
  cancelled: { key: "factory.effects.state.cancelled", color: "subtle" },
  superseded: { key: "factory.effects.state.superseded", color: "subtle" },
};
const UNDER_WAY: Readonly<Record<string, Said>> = {
  pending: { key: "factory.effects.state.letGo", color: "brand" },
  in_flight: { key: "factory.effects.state.underWay", color: "brand" },
  unknown: { key: "factory.effects.state.unknown", color: "warning" },
  needs_human_reconciliation: { key: "factory.effects.state.needsYou", color: "danger" },
};
const saidOf = (e: FactoryEffectView): Said => ENDED[e.proposalState] ?? UNDER_WAY[e.intentState ?? ""] ?? { key: "factory.effects.state.waits", color: "warning" };

const outcomeOf = (e: FactoryEffectView): string => (typeof e.resultSummary?.remoteRef === "string" ? e.resultSummary.remoteRef : (e.endedReason ?? e.errorDetail ?? "—"));

// An operation done in one step whose outcome is not known: it is looked up before anything else is tried.
export const isLeftOpen = (e: FactoryEffectView): e is FactoryEffectView & { intentId: string } =>
  e.operationKind !== "pull_request" && e.intentId !== null && ["unknown", "needs_human_reconciliation", "in_flight"].includes(e.intentState ?? "");

const whatText = (e: FactoryEffectView, t: I18nContextValue["t"]): string => (OPERATION_NAME[e.operationKind] === undefined ? e.operationKind : t(OPERATION_NAME[e.operationKind] as MessageKey));

export function FactoryEffects({ effects, busy, onLook }: { effects: readonly FactoryEffectView[]; busy: string | null; onLook: (e: FactoryEffectView & { intentId: string }) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  if (effects.length === 0) return null;
  return (
    <div className={s.root}>
      <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
        {t("factory.effects.title")}
      </Text>
      <div className={s.wrap} role="region" aria-label={t("factory.effects.title")} tabIndex={0}>
        <table className={s.table}>
          <thead>
            <tr>
              {(["what", "where", "state", "outcome", "act"] as const).map((k) => (
                <th key={k} scope="col" className={s.cell}>
                  {t(`factory.effects.${k}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {effects.map((e) => {
              const said = saidOf(e);
              return (
                <tr key={e.proposalId}>
                  <td className={s.cell}>{whatText(e, t)}</td>
                  <td className={mergeClasses(s.cell, o.wrap)}>{e.providerTarget}</td>
                  <td className={s.cell}>
                    <Badge size="small" appearance="tint" color={said.color}>
                      {t(said.key)}
                    </Badge>
                  </td>
                  <td className={mergeClasses(s.cell, o.wrap)}>{outcomeOf(e)}</td>
                  <td className={s.cell}>
                    {isLeftOpen(e) && (
                      <Button size="small" appearance="secondary" className={o.touch} disabledFocusable={busy === e.intentId} onClick={() => onLook(e)}>
                        {t("factory.effects.look")}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
