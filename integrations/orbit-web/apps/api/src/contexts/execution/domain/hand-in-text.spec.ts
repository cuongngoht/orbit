import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { handInText } from "./hand-in-text.js";

describe("what was said of a result, as one file", () => {
  test("of work that had nothing to show, its summary", () => {
    assert.equal(handInText({ revision: 2, summary: "Done.", answers: null, claims: [{ text: "It was the rounding." }] }, ["The cause is named"]), "# Hand-in summary (revision 2)\n\nDone.\n");
  });

  test("of work that had to show it, each criterion with its answer, where its claims are from, and what it does not know", () => {
    const answers = { criteria: [{ n: 1, met: "yes" as const, how: "It is the rounding in cents.", shownBy: ["command:3", "file:analysis.md"] }, { n: 2, met: "cannot" as const, how: "There is no such account.", shownBy: [] }], limits: ["Whether the old reports are wrong too."] };
    const text = handInText({ revision: 1, summary: "Looked into it.", answers, claims: [{ text: "12.49 is rounded up.", from: ["repository:acme/tools:src/rounding.ts"] }, { text: "It is old." }] }, ["The cause is named", "It is tried with a live account"]);
    assert.equal(text, `# Hand-in summary (revision 1)

Looked into it.

## How it meets what was asked for

1. The cause is named
   Said to be met: It is the rounding in cents.
   Shown by, as it says: command:3, file:analysis.md
2. It is tried with a live account
   Said to be one that cannot be met as things are: There is no such account.

## What it claims

- 12.49 is rounded up. (from repository:acme/tools:src/rounding.ts)
- It is old.

## What it does not know

- Whether the old reports are wrong too.
`);
  });
});
