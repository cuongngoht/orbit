import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { detectSchemaDrift } from "./evidence-drift.js";

describe("factory live schema drift detector", () => {
  test("detects missing live columns and type mismatches while reporting zero drift when aligned", () => {
    const observed = [
      { table_schema: "app_data", table_name: "freight_quotes", column_name: "id", data_type: "text" },
      { table_schema: "app_data", table_name: "freight_quotes", column_name: "rate_usd", data_type: "integer" },
    ];
    assert.deepEqual(
      detectSchemaDrift(
        [
          { schema: "app_data", table: "freight_quotes", column: "id", dataType: "text" },
          { schema: "app_data", table: "freight_quotes", column: "rate_usd", dataType: "integer" },
        ],
        observed,
      ),
      [],
    );

    const drift = detectSchemaDrift(
      [
        { schema: "app_data", table: "freight_quotes", column: "rate_usd", dataType: "numeric" },
        { schema: "app_data", table: "freight_quotes", column: "currency", dataType: "text" },
      ],
      observed,
    );
    assert.equal(drift.length, 2);
    assert.equal(drift[0]?.kind, "type_mismatch");
    assert.equal(drift[1]?.kind, "missing_in_live");
  });
});
