// A COMPANY'S DELETION IS CONFIRMED BY ITS NAME: typed back, one name however it was typed, and nothing else asked for.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDeleteCompany, companyNameKey } from "./company-deletion.js";

test("the name typed back is one name however it was typed: the spaces around and between its words, and how its accents were composed", () => {
  assert.deepEqual(checkDeleteCompany({ confirmName: "  Công   ty  An Bình " }), { ok: true, value: { confirmName: "Công ty An Bình" } });
  const decomposed = "Công ty An Bình".normalize("NFD");
  assert.notEqual(decomposed, "Công ty An Bình");
  assert.equal(companyNameKey(decomposed), companyNameKey("Công ty An Bình"));
  assert.notEqual(companyNameKey("octo"), companyNameKey("Octo"), "its letters are as they were typed");
});

test("without a name nothing is asked for; a field that is not one is named", () => {
  for (const body of [undefined, null, "Octo", [], {}, { confirmName: "" }, { confirmName: "  \n" }, { confirmName: 7 }, { confirmName: null }]) {
    const c = checkDeleteCompany(body);
    assert.ok(!c.ok && c.errors.some((e) => /type the company's name back/.test(e)), JSON.stringify(body));
  }
  const c = checkDeleteCompany({ confirmName: "Octo", force: true });
  assert.deepEqual(c, { ok: false, errors: ["force is not a field of this request"] });
});
