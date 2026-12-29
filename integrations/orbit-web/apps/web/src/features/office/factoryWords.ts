// WHAT THE SOFTWARE FACTORY'S PAGES CALL THINGS (0.9.0): the words for what the server names by a code. What a page does not
// know by its code is shown as it came, and never left out.
import type { DeliveryTarget, FactoryReadinessBlocker } from "@orbit-web/contracts";
import type { I18nContextValue } from "../../i18n";
import { humanizeActor } from "./parts";

type T = I18nContextValue["t"];

const known = <K extends string>(all: readonly K[], v: string): K | null => all.find((x) => x === v) ?? null;

// "Staging Verified or Production Verified"
export const eitherTarget = (targets: readonly DeliveryTarget[], t: T): string => new Intl.ListFormat("en", { type: "disjunction" }).format(targets.map((x) => t(`factory.target.${x}`)));

const ORDER_STATES = ["AUTHORIZED", "EXECUTING", "BLOCKED", "DELIVERED", "ACCEPTED", "FAILED", "CANCELLED"] as const;
export const orderState = (state: string, t: T): string => {
  const is = known(ORDER_STATES, state);
  return is === null ? state : t(`factory.order.state.${is}`);
};

// What stands in the Factory's way. Of some the server's own sentence says more than a page could (why the desk is not
// ready, why the engineer cannot work); of the others the page says what to do. `why`: what its owner gave as the reason
// for suspending it (null: nothing).
const BLOCKERS = ["engineer_not_configured", "consent_required", "appointment_missing", "appointment_suspended", "factory_suspended", "sandbox_provisioning", "sandbox_not_ready", "employee_ineligible"] as const;
const SAID_HERE = ["engineer_not_configured", "sandbox_provisioning"] as const;
export function blockerWords(b: FactoryReadinessBlocker, why: string | null, t: T): { title: string; what: string } {
  const is = known(BLOCKERS, b.code);
  const here = known(SAID_HERE, b.code);
  const title = is === null ? b.code : t(`factory.blocker.${is}`);
  if (is === "factory_suspended") return { title, what: why === null ? t("factory.blocker.factory_suspended.what") : t("factory.blocker.factory_suspended.why", { why }) };
  return { title, what: here === null ? b.message : t(`factory.blocker.${here}.what`) };
}

// What a piece of evidence is about, by the kinds Orbit Web and the engineer's own instructions name.
const KINDS = ["repo.architecture", "repo.build_test_config", "repo.design", "db.schema", "app.declared_schema", "postgres.live_schema", "control_plane.sandbox_verification", "factory.pull_request"] as const;
export function evidenceKind(kind: string, t: T): string {
  const is = known(KINDS, kind);
  if (is !== null) return t(`factory.evidence.kind.${is}`);
  return kind.startsWith("orbit_engine.") ? t("factory.evidence.kind.orbit_engine", { command: kind.slice("orbit_engine.".length) }) : kind;
}

// Who wrote a piece of evidence down: the engineer's own word is told apart from what somebody else found.
const RECORDERS = ["factory-verifier", "orbit-engine-bridge", "factory-pull-requests", "factory-workflow-tools"] as const;
export function recorderOf(by: string, t: T): string {
  const is = by.startsWith("system:") ? known(RECORDERS, by.slice("system:".length)) : null;
  if (is !== null) return t(`factory.evidence.by.${is}`);
  return by.startsWith("owner:") ? t("factory.evidence.by.owner") : humanizeActor(by, [], t).label;
}
