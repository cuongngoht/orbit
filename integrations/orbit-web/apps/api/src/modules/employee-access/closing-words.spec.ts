// Which words of a pull request would close a ticket, or move it, once that is merged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closingWords } from "./closing-words.js";

test("what GitHub closes an issue for is found wherever it stands, however it is written", () => {
  for (const [text, words] of [
    ["Fixes #12", "Fixes #12"],
    ["Freight is rounded.\n\nThis closes: #12, and more.", "closes: #12"],
    ["**Resolves** acme/tools#7", "Resolves acme/tools#7"],
    ["_Closes_ #9", "Closes #9"],
    ["fix GH-3", "fix GH-3"],
    ["Fixed\nhttps://github.com/acme/tools/issues/12", "Fixed https://github.com/acme/tools/issues/12"],
    ["resolve https://dev.azure.com/Fabrikam/Fiber/_workitems/edit/101", "resolve https://dev.azure.com/Fabrikam/Fiber/_workitems/edit/101"],
    ["Fixes AB#101", "Fixes AB#101"],
  ] as const) assert.equal(closingWords(text, "github"), words, text);
});

test("naming a ticket closes none", () => {
  for (const text of ["Refs #12", "Fix the rounding of freight (#12)", "See #12: the tariff was fixed in 2019", "A fixture for #12", "prefix #12", "It was closed. #12 stays open.", "Resolved the conflict of `a#1`", ""]) assert.equal(closingWords(text, "github"), null, text);
});

test("at Azure DevOps the name of any state before a colon moves a work item; what only says which it is does not", () => {
  for (const [text, words] of [["Resolved: #101", "Resolved: #101"], ["Done.\nReady for Test: #101, #102", "Ready for Test: #101"], ["- Completed : AB#101", "Completed : AB#101"], ["(Đã xong: #101)", "Đã xong: #101"]] as const) assert.equal(closingWords(text, "azure"), words, text);
  for (const text of ["Work item: #101", "About the bug: #101", "Refs: #101", "Related to: #101", "See also: #101"]) assert.equal(closingWords(text, "azure"), null, text);
  assert.equal(closingWords("Ready for Test: #101", "github"), null, "GitHub has no such states");
});
