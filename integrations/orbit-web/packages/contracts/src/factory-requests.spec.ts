import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkDatabaseRegistration,
  checkDatabaseWriteCredential,
  checkDatabaseWriteProposal,
  checkDatabaseWriteValues,
  checkFactoryCapabilityActivation,
  checkFactoryCapabilityDraft,
  checkFactoryCapabilityEnd,
  checkFactoryCapabilityTrial,
  checkFactoryPipeline,
  checkFactoryRelease,
  checkFactoryRollback,
  checkFactoryRuntimeChoice,
} from "./factory-requests.js";
import type { Checked } from "./validate.js";

const ID = "3f0c2a52-8a5c-4b57-9b1a-2f1d7a6f0c11";
const DIGEST = "ab".repeat(32);

const DRAFT = {
  capabilityKey: "pg-freight-reader",
  version: "1.0.0",
  kind: "mapping",
  transport: "postgres-wire",
  semanticContract: "orbit.state.read",
  scope: "company",
  commandSchemas: [{ name: "pg_quotes_read", version: "1.0.0", description: "Read freight quotes", operation: "bounded_read", semanticContract: "orbit.state.read" }],
  sourceManifest: { adapter: "postgres-wire" },
};
const PIPELINE = { name: "To staging", provider: "github_actions", repositoryRef: "acme/tools", workflowKey: "deploy.yml", workflowRevision: "7a8b9c0d1e2f", environment: "staging", targetKey: "staging:tools" };
const RELEASE = { pipelineId: ID, revision: "aaaa1111bbbb", artifactDigest: DIGEST, rollbackPlan: { notes: "Put the version before it back." } };
const ROLLBACK = { pipelineId: ID, targetRevision: "aaaa1111bbbb", targetArtifactDigest: DIGEST, dbCompatibilityChecked: true };
const DATABASE = { name: "Quotes", engine: "postgresql", environment: "staging", host: "db.internal", port: 5432, databaseName: "quotes", tlsMode: "require", user: "reader", password: "p" };
const CREDENTIAL = { user: "writer", password: " spaces and all " };
const WRITE = { connectionId: ID, employeeId: ID, sql: "UPDATE app.quotes SET rate = $1 WHERE id = $2", params: [1250, 1], expectedSchema: "app", maxAffectedRows: 1, witnessKey: "w-1" };

// Each body, whole: with all it may hold, and with what it must.
const BODIES: Record<string, { check: (v: unknown) => Checked<unknown>; least: Record<string, unknown>; most: Record<string, unknown> }> = {
  runtime: { check: checkFactoryRuntimeChoice, least: {}, most: { mode: "AUTO_AUTHORIZED", preferredRuntime: null, preferenceOrder: ["claude", "codex", "agy"], requiredModel: "a-model", requiredEffort: null, note: "Its sign-in ended." } },
  draft: {
    check: checkFactoryCapabilityDraft,
    least: DRAFT,
    most: { ...DRAFT, scope: "project", commandSchemas: [{ ...DRAFT.commandSchemas[0], sqlTemplate: "SELECT id\n  FROM app.quotes" }], projectBindingId: ID, employeeId: null, connectionId: ID, dependencyClosure: ["pg@8"], effects: ["read_only"], generationDepth: 1, repairAttempts: 0, previousRevisionId: null },
  },
  trial: { check: checkFactoryCapabilityTrial, least: { connectionId: ID, probeSql: "SELECT 1" }, most: { connectionId: ID, probeSql: "SELECT id\n  FROM app.quotes WHERE rate > $1", probeParams: [1250, null], expectedMaskedColumn: "email" } },
  activation: { check: checkFactoryCapabilityActivation, least: { expectedDigest: DIGEST }, most: { expectedDigest: DIGEST, resumeOrderId: ID, reason: "Tested." } },
  end: { check: checkFactoryCapabilityEnd, least: {}, most: { state: "rolled_back", reason: "It read too much." } },
  pipeline: { check: checkFactoryPipeline, least: PIPELINE, most: { ...PIPELINE, verifiesPinnedInput: false, rollbackPolicy: { keep: 3 }, lastVerifiedRevision: "00001111", lastVerifiedArtifactDigest: DIGEST } },
  release: {
    check: checkFactoryRelease,
    least: RELEASE,
    most: { ...RELEASE, dependencyPins: { "left-pad": "1.3.0" }, inputs: { region: "eu" }, migrationDigest: DIGEST, migrationPlan: { scripts: ["002.sql"] }, recoveryReadinessVerified: true, rollbackPlan: { targetRevision: "00001111", targetArtifactDigest: DIGEST, dbCompatible: true, notes: "Safe." }, summary: "Release 4.2" },
  },
  rollback: { check: checkFactoryRollback, least: ROLLBACK, most: { ...ROLLBACK, fromReleaseId: ID, dbCompatibilityNote: "The column is only added.", summary: "Back to 4.1" } },
  database: {
    check: checkDatabaseRegistration,
    least: DATABASE,
    most: {
      ...{ ...DATABASE, allowedSchemas: ["app"], allowedTables: ["quotes", "app.lanes", "Order Items"], allowedViews: [], allowedFunctions: ["app.status"], maskedColumns: { email: "hash", phone: "last4", "Home Address": "masked" } },
      ...{ tenantFilterColumn: "company_id", tenantFilterValue: "co-alpha", allowProviderExport: false, maxRows: 10, maxBytes: 16_384, statementTimeoutMs: 3_000, lockTimeoutMs: 500, maxConcurrency: 2 },
    },
  },
  credential: { check: checkDatabaseWriteCredential, least: CREDENTIAL, most: { ...CREDENTIAL, allowedSchemas: ["app"], maxAffectedRowsCap: 5 } },
  write: { check: checkDatabaseWriteProposal, least: { ...WRITE }, most: { ...WRITE, preconditionSql: "SELECT count(*) FROM app.quotes", preconditionParams: [], expectedPreconditionCount: 3, summary: "One rate" } },
  values: { check: checkDatabaseWriteValues, least: {}, most: { params: [1, "two", null, { three: [3] }], preconditionParams: [] } },
};

const why = (r: Checked<unknown>): string => (r.ok ? "" : r.errors.join("; "));

describe("the bodies of the Software Factory's commands", () => {
  for (const [name, { check, least, most }] of Object.entries(BODIES)) {
    test(`${name}: what it must hold is enough, all it may hold is kept as it was sent, and nothing else is a part of it`, () => {
      assert.deepEqual(check(least), { ok: true, value: least });
      assert.deepEqual(check(most), { ok: true, value: most });
      assert.equal(why(check({ ...least, orbitId: ID })), "orbitId is not a field of this request");
      for (const none of [undefined, null, "text", 7, [least]]) assert.equal(why(check(none)), "the body must be a JSON object");
      for (const field of Object.keys(least)) {
        const { [field]: _left, ...without } = least;
        const said = why(check(without));
        assert.ok(field === "params" ? said === "" : said.startsWith(`${field} is missing: it must be `), `${field}: ${said}`);
      }
    });
  }

  test("what is wrong with one is said at once, each thing by the name of its field", () => {
    const wrong: [keyof typeof BODIES, Record<string, unknown>, string][] = [
      ["runtime", { mode: "ANY", preferredRuntime: "gemini", preferenceOrder: ["claude", "gemini"], note: "" }, "mode must be one of: FIXED, AUTO_AUTHORIZED; preferredRuntime must be one of: claude, codex, agy; preferenceOrder[1] must be one of: claude, codex, agy; note must be text of 1 to 500 characters"],
      ["draft", { capabilityKey: "a b", kind: "driver", connectionId: "one", generationDepth: 1.5 }, "capabilityKey must be 2 to 81 letters, digits, dots, dashes and underscores, beginning with a letter or a digit; kind must be one of: workflow, adapter, mapping; connectionId must be an id; generationDepth must be a whole number from 0 to 100"],
      ["draft", { commandSchemas: [] }, "commandSchemas must be a list of 1 to 20"],
      ["draft", { commandSchemas: [DRAFT.commandSchemas[0], { ...DRAFT.commandSchemas[0], operation: "write", shell: "rm" }, "third"] }, "commandSchemas[1].shell is not a field of this request; commandSchemas[1].operation must be one of: discover_schema, bounded_read, safe_explain; commandSchemas[2] must be a JSON object"],
      ["activation", { expectedDigest: DIGEST.toUpperCase(), resumeOrderId: null }, "expectedDigest must be a SHA-256 digest: 64 lower-case hexadecimal characters; resumeOrderId must be an id"],
      ["end", { state: "active" }, "state must be one of: revoked, retired, rolled_back"],
      ["pipeline", { name: " To staging", verifiesPinnedInput: "false", environment: "prod" }, "name must be 1 to 160 characters on one line, with no blanks around them; environment must be one of: staging, production; verifiesPinnedInput must be true or false"],
      ["release", { pipelineId: "7", recoveryReadinessVerified: "true", dependencyPins: { ok: "1", bad: 2 } }, 'pipelineId must be an id; dependencyPins["bad"] must be 1 to 300 characters on one line, with no blanks around them; recoveryReadinessVerified must be true or false'],
      ["release", { rollbackPlan: { note: "Revert" } }, "rollbackPlan.note is not a field of this request; rollbackPlan.notes is missing: it must be text of at most 4000 characters"],
      ["rollback", { dbCompatibilityChecked: 1 }, "dbCompatibilityChecked must be true or false"],
      ["database", { host: "/var/run/postgresql", port: "5432", environment: "prod", maskedColumns: { email: "hsh" }, maxRows: 0 }, 'environment must be one of: local, dev, staging, production; host must be the name or the address of a machine; port must be a whole number from 1 to 65535; maskedColumns["email"] must be one of: hash, last4, masked; maxRows must be a whole number from 1 to 1000'],
      ["database", { allowedSchemas: [], tenantFilterColumn: "company-id", tenantFilterValue: "co-alpha" }, "allowedSchemas must be a list of 1 to 50; tenantFilterColumn must be the name of a column"],
      ["credential", { allowedSchemas: ["app", "app; DROP"], maxAffectedRowsCap: 0 }, "allowedSchemas[1] must be the name of a schema; maxAffectedRowsCap must be a whole number from 1 to 10000"],
      ["write", { maxAffectedRows: "1", expectedPreconditionCount: -1, params: "1250" }, "params must be a list of at most 1000 values, with no NUL and no half of a pair in their text; expectedPreconditionCount must be a whole number from 0 to 1000000000; maxAffectedRows must be a whole number from 1 to 10000"],
      ["values", { params: { 0: 1 } }, "params must be a list of at most 1000 values, with no NUL and no half of a pair in their text"],
    ];
    for (const [name, change, said] of wrong) assert.equal(why(BODIES[name]!.check({ ...BODIES[name]!.least, ...change })), said, name);
  });

  test("a capability for one project says which, and no other names one", () => {
    const which = 'projectBindingId names the project of a capability whose scope is "project", and only of such a one';
    for (const wrong of [{ scope: "project" }, { scope: "project", projectBindingId: null }, { scope: "company", projectBindingId: ID }, { scope: "employee", projectBindingId: ID }]) assert.equal(why(checkFactoryCapabilityDraft({ ...DRAFT, ...wrong })), which);
    for (const right of [{ scope: "project", projectBindingId: ID }, { scope: "employee" }, { projectBindingId: null }]) assert.equal(why(checkFactoryCapabilityDraft({ ...DRAFT, ...right })), "");
  });

  test("a filter of rows is whole or it is none", () => {
    const together = "tenantFilterColumn and tenantFilterValue go together: neither filters anything alone";
    for (const half of [{ tenantFilterColumn: "company_id" }, { tenantFilterValue: "co-alpha" }, { tenantFilterColumn: null, tenantFilterValue: "co-alpha" }]) assert.equal(why(checkDatabaseRegistration({ ...DATABASE, ...half })), together);
    for (const none of [{}, { tenantFilterColumn: null }, { tenantFilterColumn: null, tenantFilterValue: null }]) assert.equal(why(checkDatabaseRegistration({ ...DATABASE, ...none })), "");
  });

  test("a password is taken as it is, and is never in what is said of it", () => {
    const secret = "\u0000 hunter2 and more";
    const said = why(checkDatabaseWriteCredential({ user: "a\nb", password: secret }));
    assert.equal(said, "user must be 1 to 128 characters on one line, with no blanks around them; password must be text of 1 to 1000 characters");
    assert.ok(!said.includes("hunter2"));
  });

  test("what a database cannot keep is refused before it reaches one: NUL and half of a pair, in a name, a text and inside JSON", () => {
    for (const bad of ["a\u0000b", "a\ud83d", "\udc00a"]) {
      assert.match(why(checkFactoryPipeline({ ...PIPELINE, name: bad })), /^name must be/);
      assert.match(why(checkFactoryRelease({ ...RELEASE, rollbackPlan: { notes: bad } })), /^rollbackPlan\.notes must be/);
      assert.match(why(checkFactoryCapabilityDraft({ ...DRAFT, sourceManifest: { deep: [{ [bad]: 1 }] } })), /^sourceManifest must be a JSON object/);
      assert.match(why(checkDatabaseWriteValues({ params: [1, { deep: bad }] })), /^params must be a list/);
      assert.match(why(checkFactoryRelease({ ...RELEASE, dependencyPins: { [bad]: "1" } })), /^dependencyPins must be a JSON object/);
    }
    // (Words about an escape are not one; and a whole pair is a character like any other.)
    for (const fine of ["\\u0000", "C:\\\\ud83d", "\ud83d\ude80", "Grüße"]) assert.equal(why(checkFactoryCapabilityDraft({ ...DRAFT, sourceManifest: { [fine]: fine } })), "", JSON.stringify(fine));
  });

  test("no body is without an end", () => {
    assert.match(why(checkFactoryCapabilityDraft({ ...DRAFT, sourceManifest: { all: "x".repeat(65_536) } })), /at most 65536 characters/);
    assert.match(why(checkFactoryRelease({ ...RELEASE, dependencyPins: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`p${i}`, "1"])) })), /at most 500 fields/);
    assert.match(why(checkDatabaseWriteValues({ params: Array.from({ length: 1_001 }, () => 1) })), /at most 1000 values/);
    const long = why(checkFactoryRuntimeChoice({ ["k".repeat(5_000)]: 1 }));
    assert.equal(long, `${"k".repeat(80)} is not a field of this request`);
  });
});
