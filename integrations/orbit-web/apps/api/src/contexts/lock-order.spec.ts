// THE ORDER A TRANSACTION TAKES ITS LOCKS IN, held by reading the sources: a transaction that records on the account's
// audit chain and moves the office's version takes the chain FIRST (AuditService.holdChain) -- by recording, deciding
// or holding it -- before it touches the office. Moving the version first and recording after is how two commands end up
// each waiting for a lock the other holds (tests/integration/office-lock-order.spec.ts makes that meeting happen).
//
// What is read: every `this.db.tx(...)` and `governance.command(...)` body, in its own text, with comments and the text
// of strings blanked. A body that calls `.touched(` before anything that takes the chain, and takes it later, is named.
// So is one that locks an account's budget (`budget(<account>, true)`) before it takes the chain (0.8.2): the admission
// pass takes the chains of the accounts it admits for before their budgets (admission.service.ts, THE CHAINS FIRST),
// and a transaction that locked a budget and then waited for the chain met it the other way round. And one that locks a
// piece of work (`assignments.get(<account>, <id>, true)`) before the chain (0.9.0): what is recorded of a piece of work
// names it, by whoever holds the chain then.
//
// What a scan of one body cannot see -- a lock taken inside a method the body calls -- is held by
// tests/integration/admission-lock-order.spec.ts for the pass, which records from the methods it calls.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const ROOT = join(process.cwd(), "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return p.endsWith(".ts") && !p.endsWith(".spec.ts") ? [p] : [];
  });
}

// The source with every comment, string and regular expression blanked to spaces (lines and offsets kept), so what is
// left is code: its parentheses are its own.
export function codeOf(src: string): string {
  const out = src.split("");
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k += 1) if (out[k] !== "\n") out[k] = " ";
  };
  // What a slash after this character starts: a regular expression (else a division).
  const regexAfter = (k: number): boolean => {
    let j = k - 1;
    while (j >= 0 && /\s/.test(src[j] as string)) j -= 1;
    if (j < 0) return true;
    if ("(,=:[!&|?{};+-*%<>~^".includes(src[j] as string)) return true;
    return /\b(?:return|typeof|case|of|in|throw)$/.test(src.slice(Math.max(0, j - 6), j + 1));
  };
  // Template literals nest through `${ ... }`: the brace depth of each open substitution.
  const templates: number[] = [];
  let depth = 0;
  let i = 0;
  const string = (quote: string): void => {
    const start = i + 1;
    i += 1;
    while (i < src.length && src[i] !== quote && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
    blank(start, i);
    i += 1;
  };
  // The text of a template literal, up to its end or its next substitution.
  const template = (): void => {
    const start = i;
    while (i < src.length && src[i] !== "`" && !(src[i] === "$" && src[i + 1] === "{")) i += src[i] === "\\" ? 2 : 1;
    blank(start, i);
    if (src[i] === "`") {
      i += 1;
      return;
    }
    i += 2;
    templates.push(depth);
    depth += 1;
  };
  while (i < src.length) {
    const c = src[i] as string;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      const end = src.indexOf("\n", i);
      blank(i, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      blank(i, end < 0 ? src.length : end + 2);
      i = end < 0 ? src.length : end + 2;
    } else if (c === "'" || c === '"') string(c);
    else if (c === "`") {
      i += 1;
      template();
    } else if (c === "/" && regexAfter(i)) {
      const start = i + 1;
      let inClass = false;
      i += 1;
      while (i < src.length && src[i] !== "\n" && (inClass || src[i] !== "/")) {
        if (src[i] === "[") inClass = true;
        else if (src[i] === "]") inClass = false;
        i += src[i] === "\\" ? 2 : 1;
      }
      blank(start, i);
      i += 1;
    } else if (c === "{") {
      depth += 1;
      i += 1;
    } else if (c === "}") {
      depth -= 1;
      i += 1;
      if (templates.length > 0 && templates[templates.length - 1] === depth) {
        templates.pop();
        template();
      }
    } else i += 1;
  }
  return out.join("");
}

// The text between the parenthesis opened at `open` and the one that closes it.
function argumentsAt(code: string, open: number): string {
  let d = 0;
  for (let k = open; k < code.length; k += 1) {
    if (code[k] === "(") d += 1;
    else if (code[k] === ")") {
      d -= 1;
      if (d === 0) return code.slice(open + 1, k);
    }
  }
  return code.slice(open + 1);
}

// What takes the account's audit chain: holding it, recording on it, or a policy decision (which is recorded).
const TAKES_CHAIN = /\.holdChain\(|\.holdFreeChains\(|\.authorize\(|\.recorded\(|\.looked\(|\.shared\(|audit\.record\(|policy\.decide\(|\.recordAgain\(/;
const TRANSACTIONS = /\bthis\.db\.tx\(|\bdb\.tx\(|\bgovernance\.command\(/g;

// Where a body first locks an account's budget -- `.budget(<account>, true)` -- or a piece of work --
// `.assignments.get(<account>, <id>, true)` --, or -1.
function rowLockAt(body: string): number {
  for (const m of body.matchAll(/\.budget\(|\.assignments\.get\(/g)) {
    if (/,\s*true\s*$/.test(argumentsAt(body, (m.index as number) + m[0].length - 1))) return m.index as number;
  }
  return -1;
}

export function lockOrderOffenders(path: string, src: string): string[] {
  const code = codeOf(src);
  const found: string[] = [];
  for (const m of code.matchAll(TRANSACTIONS)) {
    const open = (m.index as number) + m[0].length - 1;
    const body = argumentsAt(code, open);
    const chainAt = body.search(TAKES_CHAIN);
    if (chainAt < 0) continue;
    // What must come after the chain: moving the office's version, and locking a budget or a piece of work.
    const before = [body.indexOf(".touched("), rowLockAt(body)].filter((at) => at >= 0 && at < chainAt);
    if (before.length > 0) found.push(`${path}:${src.slice(0, open).split("\n").length}`);
  }
  return found;
}

test("the scanner reads code, not what comments and strings say", () => {
  const src = [
    "await this.db.tx(async () => {",
    "  // this.outbox.touched( in a comment",
    '  const s = "this.outbox.touched(";',
    "  const t = `a ${'('} b`;",
    "  const r = /\\(/.test(s);",
    "  await this.governance.recorded(actor, 'x', 'y', id, 1);",
    "  await this.outbox.touched(orbitId, ['inbox']);",
    "});",
  ].join("\n");
  assert.deepEqual(lockOrderOffenders("ok.ts", src), []);
  const bad = ["await this.db.tx(async () => {", "  await this.outbox.touched(orbitId, ['inbox']);", "  await this.governance.recorded(actor, 'x', 'y', id, 1);", "});"].join("\n");
  assert.deepEqual(lockOrderOffenders("bad.ts", bad), ["bad.ts:1"]);
  const held = ["await this.db.tx(async () => {", "  await this.governance.holdChain(actor);", "  await this.outbox.touched(orbitId, ['inbox']);", "  await this.governance.recorded(actor, 'x', 'y', id, 1);", "});"].join("\n");
  assert.deepEqual(lockOrderOffenders("held.ts", held), []);
  assert.equal(codeOf("a(`x${b(`y${c(')')}`)}z`) + d('(')").replace(/\s+/g, ""), "a(`${b(`${c('')}`)}`)+d('')");
});

test("a budget or a piece of work locked before the chain is named; one locked after it, or only read, is not", () => {
  const body = (...lines: string[]): string => ["return this.db.tx(async () => {", ...lines.map((l) => `  ${l}`), "});"].join("\n");
  const record = "await this.audit.record(actor.governance, { type: 'x' });";
  assert.deepEqual(lockOrderOffenders("budget-first.ts", body("await this.resources.budget(orbitId, true);", record)), ["budget-first.ts:1"]);
  assert.deepEqual(lockOrderOffenders("nested.ts", body("const b = await this.budget(String(r.account_id), true);", record)), ["nested.ts:1"]);
  assert.deepEqual(lockOrderOffenders("chain-first.ts", body("await this.audit.holdChain(orbitId);", "await this.resources.budget(orbitId, true);", record)), []);
  assert.deepEqual(lockOrderOffenders("free-chains.ts", body("const held = await this.audit.holdFreeChains(ids);", "await this.resources.budget(id, true);", record)), []);
  assert.deepEqual(lockOrderOffenders("read-only.ts", body("await this.resources.budget(orbitId);", "await this.resources.budget(orbitId, false);", record)), []);
  assert.deepEqual(lockOrderOffenders("no-chain.ts", body("await this.resources.budget(orbitId, true);")), []);
  assert.deepEqual(lockOrderOffenders("work-first.ts", body("const a = known(id) ? await this.assignments.get(orbitId, id, true) : null;", record)), ["work-first.ts:1"]);
  assert.deepEqual(lockOrderOffenders("work-after.ts", body("await this.governance.holdChain(actor);", "const a = await this.assignments.get(orbitId, id, true);", record)), []);
  assert.deepEqual(lockOrderOffenders("work-read.ts", body("const a = await this.assignments.get(orbitId, id);", record)), []);
});

test("no transaction moves the office's version, or locks a budget or a piece of work, before it takes the audit chain it records on", () => {
  const offenders = files(ROOT).flatMap((f) => lockOrderOffenders(relative(process.cwd(), f), readFileSync(f, "utf8")));
  assert.deepEqual(offenders, []);
});
