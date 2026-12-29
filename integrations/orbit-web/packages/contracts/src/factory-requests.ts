// WHAT THE OWNER TELLS THE SOFTWARE FACTORY (0.9.0; ADR 0065; ADR 0067, "One contract for a request"): the bodies of its
// commands, each with the one check the server holds it to and the pages are compiled against. 0.8.2 declared these as types
// and took whatever came: "false" let through what `true` lets through, an id that was none ended in an error of the
// database, and a field under another name was left out without anybody hearing of it.
//
// A body is one table: its fields, and what each must be. All that is wrong with it is said at once, by the name of the
// field and never by its value -- one of them is a password.
import { RUNTIME_KINDS, type RuntimeKind } from "./ai-connections.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

// ---- which AI the next attempt runs on ------------------------------------------------------------------------------

export const RUNTIME_SELECTION_MODES = ["FIXED", "AUTO_AUTHORIZED"] as const;
export type RuntimeSelectionMode = (typeof RUNTIME_SELECTION_MODES)[number];

// This one and no other (FIXED, unless said otherwise), or the first that is ready of those the owner allows, in their order.
export interface FactoryRuntimeChoice {
  mode?: RuntimeSelectionMode;
  preferredRuntime?: RuntimeKind | null;
  preferenceOrder?: RuntimeKind[];
  requiredModel?: string | null;
  requiredEffort?: string | null;
  // Why, as its record keeps it.
  note?: string;
}

// ---- what the Factory may learn to do -------------------------------------------------------------------------------

export const CAPABILITY_KINDS = ["workflow", "adapter", "mapping"] as const;
export type CapabilityKind = (typeof CAPABILITY_KINDS)[number];
export const CAPABILITY_SCOPES = ["employee", "project", "company"] as const;
export type CapabilityScope = (typeof CAPABILITY_SCOPES)[number];
export const CAPABILITY_OPERATIONS = ["discover_schema", "bounded_read", "safe_explain"] as const;
export type CapabilityOperation = (typeof CAPABILITY_OPERATIONS)[number];

export interface CapabilityCommandDef {
  name: string;
  version: string;
  description: string;
  operation: CapabilityOperation;
  semanticContract: string;
  sqlTemplate?: string;
}

export interface FactoryCapabilityDraft {
  capabilityKey: string;
  version: string;
  kind: CapabilityKind;
  transport: string;
  semanticContract: string;
  scope: CapabilityScope;
  projectBindingId?: string | null;
  employeeId?: string | null;
  connectionId?: string | null;
  dependencyClosure?: string[];
  effects?: string[];
  commandSchemas: CapabilityCommandDef[];
  sourceManifest: Record<string, unknown>;
  generationDepth?: number;
  repairAttempts?: number;
  previousRevisionId?: string | null;
}

// A draft is tried on a database before its owner may let it in: with what the Factory's engineer may read there, and with a
// statement that has to come through.
export interface FactoryCapabilityTrial {
  connectionId: string;
  probeSql: string;
  probeParams?: unknown[];
  // A column of what it answers that has to come back masked.
  expectedMaskedColumn?: string;
}

export interface FactoryCapabilityActivation {
  // Of exactly the capability that was looked at.
  expectedDigest: string;
  // The work order that waited for it, which goes on once it is there.
  resumeOrderId?: string;
  reason?: string;
}

// How one ends that is to be used no more: taken away, no longer needed, or given up for the version before it.
export const CAPABILITY_ENDINGS = ["revoked", "retired", "rolled_back"] as const;
export type CapabilityEnding = (typeof CAPABILITY_ENDINGS)[number];

export interface FactoryCapabilityEndRequest {
  // (revoked, unless said otherwise)
  state?: CapabilityEnding;
  reason?: string;
}

// ---- where a delivery is released to --------------------------------------------------------------------------------

export const PIPELINE_PROVIDERS = ["github_actions", "azure_devops", "custom_test"] as const;
export type PipelineProvider = (typeof PIPELINE_PROVIDERS)[number];
export const PIPELINE_ENVIRONMENTS = ["staging", "production"] as const;
export type PipelineEnvironment = (typeof PIPELINE_ENVIRONMENTS)[number];

export interface FactoryPipelineRegistration {
  name: string;
  provider: PipelineProvider;
  repositoryRef: string;
  workflowKey: string;
  workflowRevision: string;
  environment: PipelineEnvironment;
  targetKey: string;
  verifiesPinnedInput?: boolean;
  rollbackPolicy?: Record<string, unknown>;
  lastVerifiedRevision?: string | null;
  lastVerifiedArtifactDigest?: string | null;
}

export interface FactoryRollbackPlan {
  targetRevision?: string;
  targetArtifactDigest?: string;
  dbCompatible?: boolean;
  notes: string;
}

export interface FactoryReleaseRequest {
  pipelineId: string;
  revision: string;
  artifactDigest: string;
  dependencyPins?: Record<string, string>;
  inputs?: Record<string, unknown>;
  migrationDigest?: string | null;
  migrationPlan?: Record<string, unknown> | null;
  recoveryReadinessVerified?: boolean;
  rollbackPlan: FactoryRollbackPlan;
  summary?: string;
}

export interface FactoryRollbackRequest {
  pipelineId: string;
  fromReleaseId?: string | null;
  targetRevision: string;
  targetArtifactDigest: string;
  dbCompatibilityChecked: boolean;
  dbCompatibilityNote?: string;
  summary?: string;
}

// ---- a database of the company's ------------------------------------------------------------------------------------

export const DATABASE_ENGINES = ["postgresql", "mssql", "mysql"] as const;
export type DatabaseEngine = (typeof DATABASE_ENGINES)[number];
export const DATABASE_ENVIRONMENTS = ["local", "dev", "staging", "production"] as const;
export type DatabaseEnvironment = (typeof DATABASE_ENVIRONMENTS)[number];
export const DATABASE_TLS_MODES = ["require", "verify-ca", "verify-full", "disable-dev-only"] as const;
export type DatabaseTlsMode = (typeof DATABASE_TLS_MODES)[number];
// What is shown of a column in place of its value: a digest, its last four characters, or nothing of it.
export const COLUMN_MASKS = ["hash", "last4", "masked"] as const;
export type ColumnMask = (typeof COLUMN_MASKS)[number];

export interface DatabaseRegistration {
  name: string;
  engine: DatabaseEngine;
  environment: DatabaseEnvironment;
  host: string;
  port: number;
  databaseName: string;
  tlsMode: DatabaseTlsMode;
  user: string;
  password: string;
  allowedSchemas?: string[];
  allowedTables?: string[];
  allowedViews?: string[];
  allowedFunctions?: string[];
  maskedColumns?: Record<string, ColumnMask>;
  // Only the rows whose column holds this value are ever shown: the two go together.
  tenantFilterColumn?: string | null;
  tenantFilterValue?: string | null;
  allowProviderExport?: boolean;
  maxRows?: number;
  maxBytes?: number;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  maxConcurrency?: number;
}

export interface DatabaseWriteCredentialRequest {
  user: string;
  password: string;
  allowedSchemas?: string[];
  maxAffectedRowsCap?: number;
}

export interface DatabaseWriteProposalRequest {
  connectionId: string;
  employeeId: string;
  sql: string;
  params?: unknown[];
  expectedSchema: string;
  preconditionSql?: string | null;
  preconditionParams?: unknown[];
  expectedPreconditionCount?: number | null;
  maxAffectedRows: number;
  witnessKey: string;
  summary?: string;
}

// The values of a write that was approved: only their digest was kept with the approval.
export interface DatabaseWriteValues {
  params?: unknown[];
  preconditionParams?: unknown[];
}

// ---- what a field must be -------------------------------------------------------------------------------------------

// All that is wrong with a value, each thing by the name of the field it stands in (none: nothing is).
type Rule = (v: unknown, at: string) => string[];

const must = (right: (v: unknown) => boolean, words: string): Rule => (v, at) => {
  if (right(v)) return [];
  return [v === undefined ? `${at} is missing: it must be ${words}` : `${at} must be ${words}`];
};
const never = (): boolean => false;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// A name holds no control character; a text may hold a line break and a tab. Half of a surrogate pair is no text at all.
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const NOT_IN_A_NAME = /[\u0000-\u001f\u007f]|\p{Cs}/u;
// eslint-disable-next-line no-control-regex -- see above
const NOT_IN_A_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u;

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !NOT_IN_A_TEXT.test(v);
const name = (max: number): Rule => must((v) => typeof v === "string" && v !== "" && v.length <= max && v === v.trim() && !NOT_IN_A_NAME.test(v), `1 to ${max} characters on one line, with no blanks around them`);
const text = (max: number): Rule => must((v) => isText(v, max), `text of at most ${max} characters`);
const words = (max: number): Rule => must((v) => isText(v, max) && v.trim() !== "", `text of 1 to ${max} characters`);
const like = (pattern: RegExp, what: string): Rule => must((v) => typeof v === "string" && pattern.test(v), what);
const sha256 = like(/^[0-9a-f]{64}$/, "a SHA-256 digest: 64 lower-case hexadecimal characters");
const id = must(isWorkforceId, "an id");
const yesOrNo = must((v) => typeof v === "boolean", "true or false");
const whole = (min: number, max: number): Rule => must((v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max, `a whole number from ${min} to ${max}`);
const oneOf = (known: readonly string[]): Rule => must((v) => typeof v === "string" && known.includes(v), `one of: ${known.join(", ")}`);
const orNull = (rule: Rule): Rule => (v, at) => (v === null ? [] : rule(v, at));
const may = (rule: Rule): Rule => (v, at) => (v === undefined ? [] : rule(v, at));

// What JSON may hold and a database may not keep: the character NUL, and half of a surrogate pair. JSON writes both as an
// escape, which is one only where the backslash before it is not itself written.
const NOT_KEPT = /(?<!\\)(?:\\\\)*\\u(?:0000|d[89a-f][0-9a-f]{2})/;
const JSON_MAX = 65_536;
const VALUES_MAX = 1_000;
const kept = (v: unknown): boolean => !NOT_KEPT.test(JSON.stringify(v));
const small = (v: unknown): boolean => JSON.stringify(v).length <= JSON_MAX;
const object = must((v) => isRecord(v) && small(v) && kept(v), `a JSON object of at most ${JSON_MAX} characters, none of them NUL or half of a pair`);
const values = must((v) => Array.isArray(v) && v.length <= VALUES_MAX && kept(v), `a list of at most ${VALUES_MAX} values, with no NUL and no half of a pair in their text`);

// A list of things that must each be right, and an object whose every field must be.
const listOf = (rule: Rule, min: number, max: number): Rule => (v, at) => {
  if (!Array.isArray(v) || v.length < min || v.length > max) return must(never, min === 0 ? `a list of at most ${max}` : `a list of ${min} to ${max}`)(v, at);
  return v.flatMap((x, i) => rule(x, `${at}[${i}]`));
};
const each = (rule: Rule, max: number): Rule => (v, at) => {
  if (!isRecord(v) || Object.keys(v).length > max || !small(v) || !kept(v)) return must(never, `a JSON object of at most ${max} fields and ${JSON_MAX} characters`)(v, at);
  return Object.entries(v).flatMap(([k, x]) => rule(x, `${at}[${JSON.stringify(k.slice(0, 80))}]`));
};

type Table<T> = { readonly [K in keyof Required<T>]: Rule };

// An object with exactly these fields.
const fields = <T>(table: Table<T>): Rule => (v, at) => {
  if (!isRecord(v)) return must(never, "a JSON object")(v, at);
  const named = (k: string): string => (at === "" ? k : `${at}.${k}`);
  const unknown = Object.keys(v).filter((k) => !Object.hasOwn(table, k)).map((k) => `${named(k.slice(0, 80))} is not a field of this request`);
  return [...unknown, ...Object.entries<Rule>(table).flatMap(([k, rule]) => rule(v[k], named(k)))];
};

// (`together`: what two fields that are each right may still not say beside one another.)
const against = <T>(table: Table<T>, together: (v: T) => string[] = () => []): ((v: unknown) => Checked<T>) => (v) => {
  const errors = isRecord(v) ? fields(table)(v, "") : ["the body must be a JSON object"];
  if (errors.length === 0) errors.push(...together(v as T));
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: v as T };
};

// ---- the checks -----------------------------------------------------------------------------------------------------

const REASON = may(words(500));
const SUMMARY = may(words(1_000));
const SQL = words(20_000);
// As it is: a password may begin with a blank.
const PASSWORD = must((v) => typeof v === "string" && v !== "" && v.length <= 1_000 && !v.includes("\u0000"), "text of 1 to 1000 characters");
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/i;
const SCHEMA = like(IDENTIFIER, "the name of a schema");
// (Any name: one that was made between quotation marks may hold what no other may.)
const NAMES = may(listOf(name(200), 0, 500));

export const checkFactoryRuntimeChoice = against<FactoryRuntimeChoice>({
  mode: may(oneOf(RUNTIME_SELECTION_MODES)),
  preferredRuntime: may(orNull(oneOf(RUNTIME_KINDS))),
  preferenceOrder: may(listOf(oneOf(RUNTIME_KINDS), 0, RUNTIME_KINDS.length)),
  requiredModel: may(orNull(name(200))),
  requiredEffort: may(orNull(name(40))),
  note: REASON,
});

export const checkFactoryCapabilityDraft = against<FactoryCapabilityDraft>(
  {
    capabilityKey: like(/^[a-z0-9][a-z0-9._-]{1,80}$/i, "2 to 81 letters, digits, dots, dashes and underscores, beginning with a letter or a digit"),
    version: name(80),
    kind: oneOf(CAPABILITY_KINDS),
    transport: name(80),
    semanticContract: name(200),
    scope: oneOf(CAPABILITY_SCOPES),
    projectBindingId: may(orNull(id)),
    employeeId: may(orNull(id)),
    connectionId: may(orNull(id)),
    dependencyClosure: may(listOf(name(300), 0, 100)),
    effects: may(listOf(name(80), 0, 20)),
    // (With no command there is nothing anybody could call.)
    commandSchemas: listOf(
      fields<CapabilityCommandDef>({
        name: name(80),
        version: name(80),
        description: words(1_000),
        operation: oneOf(CAPABILITY_OPERATIONS),
        semanticContract: name(200),
        sqlTemplate: may(SQL),
      }),
      1,
      20,
    ),
    sourceManifest: object,
    generationDepth: may(whole(0, 100)),
    repairAttempts: may(whole(0, 100)),
    previousRevisionId: may(orNull(id)),
  },
  (v) => ((v.scope === "project") === ((v.projectBindingId ?? null) !== null) ? [] : ['projectBindingId names the project of a capability whose scope is "project", and only of such a one']),
);

export const checkFactoryCapabilityTrial = against<FactoryCapabilityTrial>({ connectionId: id, probeSql: SQL, probeParams: may(values), expectedMaskedColumn: may(name(200)) });

export const checkFactoryCapabilityActivation = against<FactoryCapabilityActivation>({ expectedDigest: sha256, resumeOrderId: may(id), reason: REASON });

export const checkFactoryCapabilityEnd = against<FactoryCapabilityEndRequest>({ state: may(oneOf(CAPABILITY_ENDINGS)), reason: REASON });

export const checkFactoryPipeline = against<FactoryPipelineRegistration>({
  name: name(160),
  provider: oneOf(PIPELINE_PROVIDERS),
  repositoryRef: name(300),
  workflowKey: name(300),
  workflowRevision: name(200),
  environment: oneOf(PIPELINE_ENVIRONMENTS),
  targetKey: name(200),
  verifiesPinnedInput: may(yesOrNo),
  rollbackPolicy: may(object),
  lastVerifiedRevision: may(orNull(name(200))),
  lastVerifiedArtifactDigest: may(orNull(sha256)),
});

// (Whether a revision and a digest are good enough to release is the rule of a release, which says all of it at once:
// contexts/factory/domain/release-binding.ts. Here they are words.)
export const checkFactoryRelease = against<FactoryReleaseRequest>({
  pipelineId: id,
  revision: name(200),
  artifactDigest: name(200),
  dependencyPins: may(each(name(300), 500)),
  inputs: may(object),
  migrationDigest: may(orNull(name(200))),
  migrationPlan: may(orNull(object)),
  recoveryReadinessVerified: may(yesOrNo),
  rollbackPlan: fields<FactoryRollbackPlan>({ targetRevision: may(name(200)), targetArtifactDigest: may(name(200)), dbCompatible: may(yesOrNo), notes: text(4_000) }),
  summary: SUMMARY,
});

export const checkFactoryRollback = against<FactoryRollbackRequest>({
  pipelineId: id,
  fromReleaseId: may(orNull(id)),
  targetRevision: name(200),
  targetArtifactDigest: name(200),
  dbCompatibilityChecked: yesOrNo,
  dbCompatibilityNote: may(text(4_000)),
  summary: SUMMARY,
});

// (0.8.2 left out what it could not read of one: a filter under a name that was none, or without its value, was no filter
// at all, and nobody was told.)
export const checkDatabaseRegistration = against<DatabaseRegistration>(
  {
    name: name(100),
    engine: oneOf(DATABASE_ENGINES),
    environment: oneOf(DATABASE_ENVIRONMENTS),
    // (No path: that would be a socket of this very machine.)
    host: like(/^[a-z0-9_.:[\]-]{1,255}$/i, "the name or the address of a machine"),
    port: whole(1, 65_535),
    databaseName: name(128),
    tlsMode: oneOf(DATABASE_TLS_MODES),
    user: name(128),
    password: PASSWORD,
    allowedSchemas: may(listOf(SCHEMA, 1, 50)),
    allowedTables: NAMES,
    allowedViews: NAMES,
    allowedFunctions: NAMES,
    maskedColumns: may(each(oneOf(COLUMN_MASKS), 500)),
    tenantFilterColumn: may(orNull(like(IDENTIFIER, "the name of a column"))),
    tenantFilterValue: may(orNull(name(200))),
    allowProviderExport: may(yesOrNo),
    maxRows: may(whole(1, 1_000)),
    maxBytes: may(whole(512, 1_048_576)),
    statementTimeoutMs: may(whole(100, 30_000)),
    lockTimeoutMs: may(whole(50, 10_000)),
    maxConcurrency: may(whole(1, 10)),
  },
  (v) => ((v.tenantFilterColumn ?? null) === null) === ((v.tenantFilterValue ?? null) === null) ? [] : ["tenantFilterColumn and tenantFilterValue go together: neither filters anything alone"],
);

export const checkDatabaseWriteCredential = against<DatabaseWriteCredentialRequest>({
  user: name(128),
  password: PASSWORD,
  allowedSchemas: may(listOf(SCHEMA, 1, 50)),
  maxAffectedRowsCap: may(whole(1, 10_000)),
});

export const checkDatabaseWriteProposal = against<DatabaseWriteProposalRequest>({
  connectionId: id,
  employeeId: id,
  sql: SQL,
  params: may(values),
  expectedSchema: name(63),
  preconditionSql: may(orNull(SQL)),
  preconditionParams: may(values),
  expectedPreconditionCount: may(orNull(whole(0, 1_000_000_000))),
  maxAffectedRows: whole(1, 10_000),
  witnessKey: name(200),
  summary: SUMMARY,
});

export const checkDatabaseWriteValues = against<DatabaseWriteValues>({ params: may(values), preconditionParams: may(values) });
