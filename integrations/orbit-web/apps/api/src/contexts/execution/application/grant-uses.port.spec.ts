// The grant-use vocabulary is written twice: the port refuses a scope before the database sees it, and the table's CHECK
// refuses it again. The two must accept the same scopes -- a kind the database allows but the port refuses is recorded by
// nobody, and what an experience rests on silently loses it (0.8.2: a registered repository, `repository:<entry>`).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MIGRATIONS } from "../../../infra/db/migrations.js";
import { GRANT_USE } from "./grant-uses.port.js";

const ID = "0f8f5a7e-3b1c-4c2d-9e8f-1a2b3c4d5e6f";

// As the table stands once every migration ran: the last of them that says what a scope is.
const checkOfTable = (): RegExp => {
  const sql = MIGRATIONS.map((m) => m.sql).join("\n");
  const said = [...sql.matchAll(/(?:CREATE|ALTER) TABLE intelligence\.grant_uses\b([\s\S]*?);\n/g)].flatMap((m) => [...(m[1] ?? "").matchAll(/CHECK \(scope ~ '([^']+)'\)/g)].map((c) => c[1] ?? ""));
  const pattern = said.at(-1);
  assert.ok(pattern !== undefined, "intelligence.grant_uses holds its scopes to a pattern");
  return new RegExp(pattern);
};

describe("what an attempt used under a grant", () => {
  const scopes = [
    "connector:github",
    "connector:azure",
    `repository:${ID}`,
    `knowledge:${ID}`,
    `mailbox:${ID}`,
    `teams:${ID}`,
    `share:${ID}`,
    "connector:gitlab",
    "repository:octo/app",
    `repository:${ID.toUpperCase()}`,
    `employee:${ID}`,
    `share:${ID}:x`,
    "",
  ];

  test("each kind is one the port and the database both accept -- a registered repository among them", () => {
    assert.equal(GRANT_USE.test(`repository:${ID}`), true);
    const table = checkOfTable();
    for (const s of scopes) assert.equal(GRANT_USE.test(s), table.test(s), `the port and the table disagree on ${JSON.stringify(s)}`);
  });
});
