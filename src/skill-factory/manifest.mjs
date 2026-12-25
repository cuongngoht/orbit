// What a generated playbook's manifest may SAY, and what it may never say. A field the engine stamps --
// its status, digest, version, when and by whom it was registered -- is refused by name when a draft
// brings it: a model writes a playbook, the lifecycle decides what it is.
//
// Its current CONTRACT: its `shape`, what it
// takes (`inputs`), what it gives back (`outputs`), what a host following it can show (`evidence`), and what
// it never does (`restrictions`). The scaffold writes them from the shape -- a host writes only the
// playbook's .md text and the needs it declares -- and they are held, like every word of the manifest, to
// the text rules (no hidden characters, no override text, no secret).
//
//   manifestFindings(raw) -> [{ id, says }]
import { PACKAGE_ID } from "../portable.mjs";
import { SHAPE_IDS } from "./gap.mjs";
import { MANIFEST_SCHEMA, RUNS, SCOPES } from "./vocab.mjs";

export const CAPABILITY = /^[a-z][a-z0-9]*(\.[a-z0-9][a-z0-9-]*)+$/;
const isList = (v, re) => Array.isArray(v) && v.length <= 16 && v.every((x) => typeof x === "string" && re.test(x));
const isText = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;

// What following a playbook can SHOW: a record an owner keeps and a listed Orbit command reads back, or a
// report -- which proves nothing (src/automation/outcome.mjs keeps a followed playbook REPORTED).
export const EVIDENCE = ["owner-record", "report"];

export const FIELDS = {
  schema: { required: true, ok: (v) => v === MANIFEST_SCHEMA, say: `schema is ${MANIFEST_SCHEMA}` },
  id: { required: true, ok: (v) => typeof v === "string", say: "id names the playbook" },
  origin: { required: true, ok: (v) => v === "generated", say: 'origin is "generated" — a playbook a workflow drafted, never a shipped skill' },
  scope: { required: true, ok: (v) => SCOPES.includes(v), say: `scope is one of ${SCOPES.join(", ")}` },
  provides: { required: true, ok: (v) => isList(v, CAPABILITY) && v.length > 0, say: "provides is a list of capability words (dotted, lower case), at least one" },
  needs: { required: true, ok: (v) => isList(v, CAPABILITY), say: "needs is a list of capability words — what following the playbook needs to be provided here" },
  optional: { required: false, ok: (v) => isList(v, CAPABILITY), say: "optional is a list of capability words" },
  signals: { required: false, ok: (v) => isList(v, /^[a-z0-9][a-z0-9 -]{1,40}$/), say: "signals are short lower-case phrases" },
  workflow: { required: true, ok: (v) => typeof v === "string" && /^orbit-[a-z0-9-]+$/.test(v), say: "workflow names the shipped skill the playbook was drafted under — its tools are the widest the playbook may name" },
  allowedTools: { required: true, ok: (v) => Array.isArray(v) && v.length <= 16 && v.every((x) => typeof x === "string" && x.length <= 200), say: "allowedTools is a list of at most 16 tools" },
  sourceTask: { required: false, ok: (v) => /^tsk-[a-f0-9]{12}$/.test(String(v)), say: "sourceTask is the tsk- id of the workflow that drafted it" },
  generationReason: { required: true, ok: (v) => isText(v, 240), say: "generationReason is one sentence of at most 240 characters" },
  engine: { required: true, ok: (v) => isText(v, 40), say: "engine is the range of Orbit versions it was drafted for (>=1.8.1)" },
  shape: { required: true, ok: (v) => SHAPE_IDS.includes(v), say: `shape is one of ${SHAPE_IDS.join(", ")}` },
  inputs: { required: true, ok: (v) => isText(v, 240), say: "inputs is one sentence of at most 240 characters: what following the playbook starts from" },
  outputs: { required: true, ok: (v) => isText(v, 240), say: "outputs is one sentence of at most 240 characters: what following it gives back" },
  evidence: { required: true, ok: (v) => EVIDENCE.includes(v), say: `evidence is one of ${EVIDENCE.join(", ")}: what a host following it can show` },
  restrictions: { required: true, ok: (v) => isText(v, 240), say: "restrictions is one sentence of at most 240 characters: what it never does" },
  runs: { required: false, ok: (v) => RUNS.includes(v), say: `runs is one of ${RUNS.join(", ")}: followed by a host, or its declared workflow.json run by the engine` },
  // (0.3.0, ADR 0045) a SUCCESSOR's provenance, written by the engine's scaffold: the pinned version it succeeds and the
  // improvement campaign that scaffolded it. A host can never put a manifest, so neither is ever a host's word.
  successorOf: { required: false, ok: (v) => /^[a-z0-9][a-z0-9-]{1,47}:\d+\.\d+\.\d+:[0-9a-f]{8}$/.test(String(v)), say: "successorOf is the pin <id>:<version>:<digest8> of the version a successor succeeds" },
  campaign: { required: false, ok: (v) => /^imp-[a-f0-9]{12}$/.test(String(v)), say: "campaign is the imp- id of the improvement campaign that scaffolded a successor" },
  // (0.7.0, ADR 0066) the package a draft ARRIVED in, written by the transfer's door and kept for as long as the playbook
  // is: what came from another machine waits for a person once it is registered (policy.mjs activationOf).
  importedFrom: { required: false, ok: (v) => typeof v === "string" && new RegExp(PACKAGE_ID).test(v), say: "importedFrom is the pkg- id of the package a draft arrived in" },
};

// The package a draft arrived in, when its manifest says so in the only words the door writes: what a sentence may repeat.
export const arrivedIn = (m) => (FIELDS.importedFrom.ok(m?.importedFrom) ? m.importedFrom : null);

// What the lifecycle writes, and a draft may never bring.
export const STAMPED = ["status", "digest", "version", "createdAt", "verifiedAt", "engineVersion", "registeredBy", "validation", "approved"];

// The fields of a manifest that do not say what they may, by name: what a caller who may not repeat a value can still say.
export const brokenIn = (raw) => Object.keys(FIELDS).filter((k) => (raw[k] === undefined ? FIELDS[k].required : !FIELDS[k].ok(raw[k])));

export function manifestFindings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [{ id: "SF_MANIFEST_SHAPE", says: "manifest.json is one JSON object" }];
  const stamped = STAMPED.filter((k) => k in raw).map((k) => ({ id: "SF_MANIFEST_STAMPED", says: `${k} is the engine's to stamp — a draft may not carry it` }));
  const unknown = Object.keys(raw).filter((k) => !Object.hasOwn(FIELDS, k) && !STAMPED.includes(k)).map((k) => ({ id: "SF_MANIFEST_SHAPE", says: `${k} is not a manifest field` }));
  const bad = brokenIn(raw).map((k) => ({ id: "SF_MANIFEST_SHAPE", says: FIELDS[k].say }));
  return [...stamped, ...unknown, ...bad];
}
