// A transfer's LINE (0.7.0, ADR 0066), held by grep: src/transfer/ imports only leaves, the store's primitives and itself;
// it reads no environment, spawns nothing, reaches no network and names no product; it writes its own room, and an owner's
// record only through the provider the owner wrote; only the one binding imports it, so a page and a terminal cannot come
// to mean two things by one command.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { authorize, isAuto } from "../src/protected/authorize.mjs";
import { documented, headerOf } from "../src/trace/commands.mjs";
import { COMMANDS, COMMAND_NAMES } from "../src/transfer/index.mjs";
import { CONTRACT } from "../src/transfer/providers.mjs";
import { TAKES } from "../src/transfer/request.mjs";
import { STATES } from "../src/portable.mjs";
import { COLUMNS } from "../src/transfer/vocab.mjs";

const walk = (dir) => (existsSync(dir) ? readdirSync(dir) : []).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? (n === "node_modules" ? [] : walk(join(dir, n))) : n.endsWith(".mjs") ? [join(dir, n)] : []));
const code = (file) => readFileSync(file, "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const importsOf = (file) => [...code(file).matchAll(/(?:import|export)\s[^"']*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']/g)].map((m) => m[1] ?? m[2]);
const spelled = (file) => file.split("\\").join("/");

const ENGINE = walk("src/transfer");

const LEAVES = ["../constraints.mjs", "../engined.mjs", "../errors.mjs", "../grouped.mjs", "../hash.mjs", "../portable.mjs", "../printable.mjs", "../quote.mjs", "../scrub.mjs", "../tokens.mjs", "../learn/args.mjs", "../protected/authorize.mjs", "../project/boundary.mjs", "../store/atomic.mjs", "../store/lines.mjs", "../store/id.mjs", "../store/lock.mjs", "node:path", "node:crypto"];

const REACHES = /process\.|Date\.now\(|new Date\(|node:(fs|child_process|net|tls|http|https|http2|dns|os|vm|worker_threads|module)|fetch\(|eval\(|new Function\(|import\(/;

const PRODUCTS = /\b(claude|codex|antigravity|gemini|openai|anthropic|npm|dotnet|docker|github|azure|playwright|postgres|kafka|redis)\b/i;

test("src/transfer imports only leaves, the store's primitives and itself; it reaches no machine, network or product", () => {
  assert.ok(ENGINE.length > 10);
  for (const file of ENGINE) {
    for (const spec of importsOf(file)) assert.ok(spec.startsWith("./") || LEAVES.includes(spec), `${file} imports ${spec}`);
    const text = code(file);
    assert.ok(!REACHES.test(text), `${file} reaches the machine itself: ${text.match(REACHES)?.[0]}`);
    assert.ok(!PRODUCTS.test(text), `${file} names a product: ${text.match(PRODUCTS)?.[0]}`);
  }
});

test("a leaf stays one: what both sides of a transfer read imports nothing of either", () => {
  for (const spec of importsOf("src/portable.mjs")) assert.ok(["./hash.mjs", "./errors.mjs"].includes(spec), `src/portable.mjs imports ${spec}`);
});

test("only the room and the package file are written here, and no owner's room by any name", () => {
  const writers = ENGINE.filter((f) => /io\.(write|writePrivate|append|rename|remove|removeFile|copy|ensureDir|ensurePrivateDir)\(|writeAtomic\(|moveRetried\(/.test(code(f)));
  assert.deepEqual(writers.map((f) => spelled(f).split("/").at(-1)).sort(), ["export.mjs", "room.mjs"]);
  for (const file of ENGINE) assert.ok(!/saveRegistry\(|\bknow\.|\barch\.|\beng\.|saveOpportunity\(|importDraft\(|selectVersion\(|"(architecture|knowledge|generated-skills|engineering|memory)"/.test(code(file)), `${file} knows an owner by name`);
});

test("only the binding imports the engine, and what an owner lends it lives with the owner", () => {
  const importers = ["src", "cli", "skills", "control-server/src", "satellite/src"].flatMap(walk).filter((f) => !spelled(f).startsWith("src/transfer/")).filter((f) => importsOf(f).some((s) => /(^|\/)(src\/)?transfer\/[a-z-]+\.mjs$/.test(s) && !/^\.\/transfer\//.test(s)));
  assert.deepEqual(importers.map(spelled).sort(), ["cli/transfer.mjs", "skills/orbit-transfer/bind.mjs"]);
  const lent = ["src", "skills"].flatMap(walk).map(spelled).filter((f) => /(^|\/)transfer(\/[a-z]+)?\.mjs$/.test(f) && !f.startsWith("src/transfer/"));
  for (const file of lent) for (const spec of importsOf(file)) assert.ok(!/(architecture|knowledge|skill-factory|engineering|learn)\//.test(spec) || spec.includes(`/${file.split("/")[1]}/`), `${file} imports ${spec}: another subject`);
});

test("every command is documented, takes exactly the words it says it takes, and says whether it writes", () => {
  const header = headerOf(readFileSync("cli/transfer.mjs", "utf8"));
  assert.deepEqual([...documented(header, "transfer")].sort(), [...COMMAND_NAMES].sort());
  assert.deepEqual(Object.keys(TAKES).sort(), [...COMMAND_NAMES].sort());
  const flags = new Set(Object.values(TAKES).flatMap((t) => t.flags ?? []));
  for (const flag of flags) assert.ok(header.includes(`--${flag}`), `--${flag} is not in the usage header`);
  assert.deepEqual(COMMAND_NAMES.filter((name) => COMMANDS[name].writes), ["export", "import", "rollback"]);
});

test("every member of the contract is said where a new category's author will look", () => {
  const header = readFileSync("src/transfer/providers.mjs", "utf8").split("\nexport")[0];
  for (const member of CONTRACT) assert.match(header, new RegExp(`\\b${member}\\b`), member);
});

test("every state a record can be in is counted in one column of a comparison and in no other, so a row adds up", () => {
  assert.deepEqual(COLUMNS.flatMap((c) => c.states).sort(), STATES.map((s) => s.name).sort());
});

test("what the engine asks of an owner outright is in the contract, so an owner without it is refused before anything begins", () => {
  const asked = readdirSync("src/transfer").flatMap((f) => [...readFileSync(`src/transfer/${f}`, "utf8").matchAll(/\bprovider\.(\w+)\(/g)].map((m) => m[1]));
  assert.ok(asked.length > 10);
  assert.deepEqual([...new Set(asked)].filter((name) => !CONTRACT.includes(name)), ["next"], "and `next` is looked for before it is asked");
});

test("a transfer is ordinary work in the machine store: no protected boundary is crossed, and nothing it carries is authority", () => {
  for (const kind of ["transfer.export", "transfer.import", "transfer.rollback"]) assert.ok(isAuto(authorize({ kind })), kind);
  const forged = authorize({ kind: "repository.push", remote: "origin", package: "pkg-000000000000", transfer: "trf-000000000000", approved: true });
  assert.equal(forged.decision, authorize({ kind: "repository.push", remote: "origin" }).decision);
});
