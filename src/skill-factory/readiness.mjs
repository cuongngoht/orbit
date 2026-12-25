// What a playbook that ARRIVED still waits for before this project could follow it (0.7.0, ADR 0066): each capability it
// needs, as this machine's own resolver answers today, and what happens next. A reading and never a decision -- nothing
// here provides, enables, registers or activates anything.
//
//   readinessOf(manifest, { answer, offered, registered }) -> { status, dependencies: [{ capability, optional, stands, says }], then }
//     answer      capability -> what the resolver says about it here (src/knowledge/verify.mjs)
//     offered     capability -> { id, comes } of another playbook that provides it, or null: `comes` when this import
//                 brings it too, and not when the package holds it and nobody asked for it
//     registered  whether a version of this playbook is registered here already
import { listed } from "../portable.mjs";
import { gapOf } from "./gap.mjs";

// The one status an import gives a playbook. What it becomes afterwards is the factory's to say, and a person's.
export const IMPORTED_DRAFT = "IMPORTED_DRAFT";

// In order, the first that holds, the last always: where a capability stands here. Each kind of gap is told apart where
// the factory already tells it apart (gap.mjs GAP_KINDS), so this list can never call one thing by two names.
const STANDS = [
  { stands: "AVAILABLE", when: (r) => r?.outcome === "provided", says: (r) => (r.status === "approval" ? `${r.provider.id} provides it, and a person allows each use` : `${r.provider?.id ?? "something here"} provides it`) },
  { stands: "POLICY_RESTRICTED", when: (r) => r?.outcome === "decision", says: () => "a policy here keeps what could provide it off, and that is a person's to change" },
  { stands: "MISSING_CONFIGURATION", when: (r) => gapOf(r).kind === "environment", says: (r) => `${r.provider?.id ?? "what could provide it"} is here, and is not ready on this machine` },
  { stands: "DISABLED", when: (r) => gapOf(r).kind === "policy", says: (r) => `${r.provider?.id ?? "what could provide it"} is here, and is switched off` },
  { stands: "MISSING_PROVIDER", when: (r) => gapOf(r).kind === "workflow", says: (r, other) => (other ? `nothing here provides it yet — ${other.id}, ${other.comes ? "in this import" : "in this package and not asked for (--with-dependencies)"}, does once a person activates it` : "nothing here provides it") },
  { stands: "UNKNOWN", when: () => true, says: () => "nobody has looked at whether anything here provides it" },
];

export const STAND_WORDS = STANDS.map((s) => s.stands);

const standing = (capability, optional, w) => ((r) => ((row) => ({ capability, optional, stands: row.stands, says: row.says(r, w.offered(capability)) }))(STANDS.find((s) => s.when(r))))(w.answer(capability));

const dependenciesOf = (m, w) => [...m.needs.map((c) => standing(c, false, w)), ...(m.optional ?? []).filter((c) => !m.needs.includes(c)).map((c) => standing(c, true, w))];

export const unmetOf = (dependencies) => dependencies.filter((d) => !d.optional && d.stands !== "AVAILABLE");

// Something else that already provides, here, what this playbook would: while it does, no workflow has a reason to ask.
const servedBy = (m, w) => ((r) => (r?.met === true && !(r.provider?.kind === "skill" && r.provider?.id === m.id) ? r.provider?.id ?? null : null))(w.answer(m.provides[0]));

const REGISTERS = "the next workflow that needs it holds it to the contract and registers it, and then a person activates it in Orbit Control";

const NEXT = [
  { when: (x) => x.registered, says: (x) => `a version of ${x.id} is registered here, and one stands at a time: a person archives that one in Orbit Control first, and then ${REGISTERS}` },
  { when: (x) => x.served !== null, says: (x) => `${x.served} already provides ${x.provides} here, so no workflow asks for this one while it does` },
  { when: (x) => x.unmet.length > 0, says: (x) => `a person first sees to ${listed(x.unmet.map((d) => d.capability))}, and then ${REGISTERS}` },
  { when: () => true, says: () => REGISTERS },
];

export function readinessOf(m, w) {
  const dependencies = dependenciesOf(m, w);
  const x = { id: m.id, provides: m.provides[0], registered: w.registered, served: servedBy(m, w), unmet: unmetOf(dependencies) };
  return { status: IMPORTED_DRAFT, dependencies, then: NEXT.find((n) => n.when(x)).says(x) };
}
