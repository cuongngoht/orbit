// What a write to an outside database may be (sql-write-guard.ts): one bounded statement, as PostgreSQL reads it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateBoundedDmlSql, validatePreconditionCountSql } from "./sql-write-guard.js";

const errorsOf = (sql: string): string => validateBoundedDmlSql(sql, ["app"]).errors.join(" ");

describe("bounded writes to an outside database", () => {
  test("one INSERT, UPDATE or DELETE of an approved schema, whatever its strings and comments say", () => {
    const cases: [string, string, string][] = [
      ["INSERT INTO app.notes (id, body) VALUES ($1, $2);", "insert", "app.notes"],
      ["UPDATE app.quotes SET note = 'drop; -- it' /* truncate */ WHERE id = $1", "update", "app.quotes"],
      ["DELETE FROM ONLY quotes WHERE id = $1 -- a comment; and more", "delete", "app.quotes"],
    ];
    for (const [sql, kind, target] of cases) {
      const read = validateBoundedDmlSql(sql, ["app"]);
      assert.deepEqual([read.errors, read.kind, `${read.targetSchema}.${read.targetTable}`], [[], kind, target], sql);
    }
    assert.match(errorsOf("UPDATE app.quotes SET rate = 0"), /must include an explicit WHERE clause/);
    assert.match(errorsOf("DELETE FROM app.quotes"), /must include an explicit WHERE clause/);
    assert.match(errorsOf("DELETE FROM hidden.quotes WHERE id = 1"), /Target schema "hidden" is not in allowed schemas/);
    assert.match(errorsOf("DELETE FROM app.quotes WHERE id = 1; DROP TABLE app.quotes"), /Multi-statement SQL/);
    assert.match(errorsOf("WITH d AS (DELETE FROM app.quotes RETURNING id) SELECT * FROM d"), /Writable CTEs/);
  });

  test("a WHERE that PostgreSQL does not see bounds nothing", () => {
    // One comment stands in the other, so the condition is a part of it. (0.8.2 ended it at the first mark, and found one.)
    assert.match(errorsOf("UPDATE app.quotes SET rate = 0 /* /* */ WHERE id = 1 */"), /must include an explicit WHERE clause/);
    assert.match(errorsOf("DELETE FROM app.quotes -- WHERE id = 1"), /must include an explicit WHERE clause/);
    assert.match(errorsOf('DELETE FROM app.quotes AS "x WHERE y"'), /must include an explicit WHERE clause/);
    assert.match(errorsOf("DELETE FROM app.quotes USING (SELECT id FROM app.old WHERE true) o"), /must include an explicit WHERE clause/);
    // A string that ends elsewhere for one who reads backslashes is not guessed at.
    assert.match(errorsOf("UPDATE app.quotes SET note = E'\\' WHERE id = 1 --' WHERE id = 1"), /Escape\/Unicode SQL literals/);
    assert.match(errorsOf("UPDATE app.quotes SET note = $x$ WHERE $x$"), /Dollar-quoted/);
  });

  test("the count that has to be right first is one count of one table", () => {
    const errors = (sql: string): string => validatePreconditionCountSql(sql, ["app"]).errors.join(" ");
    assert.equal(errors("SELECT COUNT(*) AS c FROM app.quotes WHERE id = $1;"), "");
    assert.equal(errors("SELECT count(*) AS c /* how many */ FROM quotes"), "");
    assert.match(errors("SELECT count(*) AS c FROM hidden.quotes"), /Precondition schema "hidden" is not allowed/);
    assert.match(errors("SELECT 1 AS c FROM app.quotes"), /must have the form/);
    assert.match(errors("SELECT count(*) AS c FROM app.quotes; DELETE FROM app.quotes"), /single statement/);
  });
});
