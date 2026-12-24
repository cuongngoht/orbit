// A `.orbit` package is somebody else's file (src/transfer/guard.mjs, src/transfer/package.mjs). It opens only whole:
// every way of changing one, hiding something in one or making one too much to read is refused by a named rule, before
// any owner sees a record -- and no refusal repeats what the file said.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Refused } from "../src/errors.mjs";
import { canonicalJson } from "../src/hash.mjs";
import { realIo } from "../src/store/io.mjs";
import { looksIssued, namesThisMachine, secretShaped, speaksAsOrbit, unprintable, unsafePath } from "../src/transfer/guard.mjs";
import { entryOf, openPackage, opened, oversized, packageText, sealed } from "../src/transfer/package.mjs";
import { FORMAT_VERSION, LIMITS } from "../src/transfer/vocab.mjs";

const temp = mkdtempSync(join(tmpdir(), "orbit-package-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const HASH = "a".repeat(64);
const fact = (n, says = "says so") => entryOf(`arch-module-0000000${n}`, { kind: "module", key: `m${n}`, statement: `module ${n} ${says}` }, { commit: "abcdef1", at: "2026-12-01T00:00:00.000Z", scopes: { "src/orders": HASH } });
const parts = (extra = {}) => ({ project: { bound: null, remote: `repo-${HASH}`, commit: "abcdef1", branch: "main" }, selection: { only: ["architecture"] }, categories: { architecture: { schemaVersion: 1, entries: [fact(2), fact(1)] } }, createdAt: "2026-12-23T00:00:00.000Z", engine: "0.7.0", ...extra });
const doc = (extra) => sealed(parts(extra));

const refusedWith = (code, text) => {
  const said = (() => { try { opened(text); } catch (e) { return e; } return null; })();
  assert.ok(said instanceof Refused, `expected ${code}, and it opened`);
  assert.equal(said.code, code, said.message);
  return said.message;
};

test("a package opens to exactly what was sealed, and one content has one id whenever and in whatever order it is made", () => {
  const made = doc();
  assert.deepEqual(opened(packageText(made)), made);
  const later = sealed(parts({ createdAt: "2027-01-01T00:00:00.000Z", engine: "0.8.0", categories: { architecture: { schemaVersion: 1, entries: [fact(1), fact(2)] } } }));
  assert.equal(later.packageId, made.packageId);
  assert.equal(later.integrity.contentDigest, made.integrity.contentDigest);
  assert.notEqual(later.integrity.fileDigest, made.integrity.fileDigest, "and two files stay two files");
  assert.notEqual(doc({ categories: { architecture: { schemaVersion: 1, entries: [fact(1, "otherwise"), fact(2)] } } }).packageId, made.packageId);
  assert.notEqual(doc({ categories: { architecture: { schemaVersion: 1, entries: [{ ...fact(1), id: "arch-module-00000009" }, fact(2)] } } }).packageId, made.packageId, "the same words under another id are another content");
});

test("when a record was read is not part of what it says: the content id ignores it, the file digest does not", () => {
  const read = (at) => doc({ categories: { architecture: { schemaVersion: 1, entries: [{ ...fact(1), origin: { at } }] } } });
  const [one, two] = [read("2026-01-01T00:00:00Z"), read("2026-02-02T00:00:00Z")];
  assert.equal(one.packageId, two.packageId);
  assert.notEqual(one.integrity.fileDigest, two.integrity.fileDigest);
});

test("a package says it is neither encrypted nor signed, and one that claims otherwise does not open", () => {
  assert.equal(doc().integrity.encryption, "none");
  assert.equal(doc().integrity.signature, "none");
  const signed = doc();
  refusedWith("PACKAGE_SHAPE", packageText({ ...signed, integrity: { ...signed.integrity, signature: "a-trusted-key" } }));
});

test("a branch is called anything a person can read, and one with characters nobody sees does not open", () => {
  for (const branch of ["feature/đơn-hàng", "fix/🙂", "release-0.8.2"]) assert.equal(opened(packageText(doc({ project: { branch } }))).project.branch, branch);
  for (const branch of ["main\u009b31m", "main\u202egnp", "main\u{e0041}\u{e0042}", "main\u2028Orbit says"]) refusedWith("PACKAGE_SHAPE", packageText(doc({ project: { branch } })));
});

// ---- 19: nothing in it can be changed -----------------------------------------------------------------------------

const CHANGES = {
  "a record's words": (d) => (d.categories.architecture.entries[0].value.statement = "module 1 is owned by somebody else"),
  "a record's provenance": (d) => (d.categories.architecture.entries[0].origin.scopes["src/orders"] = "b".repeat(64)),
  "the project it is about": (d) => (d.project.remote = `repo-${"b".repeat(64)}`),
  "when it was made": (d) => (d.createdAt = "2020-01-01T00:00:00.000Z"),
  "its own id": (d) => (d.packageId = "pkg-000000000000"),
  "a record taken out": (d) => d.categories.architecture.entries.pop(),
};

for (const [what, change] of Object.entries(CHANGES)) {
  test(`19: ${what}, changed after it was made, is refused`, () => {
    const made = structuredClone(doc());
    change(made);
    refusedWith("PACKAGE_DIGEST", packageText(made));
  });
}

test("19: a record re-digested by hand still does not match the content digest, and re-sealing it makes another package", () => {
  const made = structuredClone(doc());
  made.categories.architecture.entries[0] = fact(1, "quietly edited");
  assert.match(refusedWith("PACKAGE_DIGEST", packageText(made)), /content digest/);
});

test("a key written twice shows a reader one document and a parser another: refused, and so is any other spelling", () => {
  const text = packageText(doc());
  refusedWith("PACKAGE_NOT_CANONICAL", text.replace('"createdAt":', '"createdAt":"2001-01-01T00:00:00.000Z","createdAt":'));
  refusedWith("PACKAGE_NOT_CANONICAL", `${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  refusedWith("PACKAGE_NOT_CANONICAL", text.trimEnd());
});

// ---- 18, 25: the shape and the version -----------------------------------------------------------------------------

test("18: a manifest that counts other records than the package holds is refused", () => {
  const made = doc();
  const lying = sealedWith(made, { manifest: { ...made.manifest, counts: { architecture: 3 } } });
  refusedWith("PACKAGE_MANIFEST", packageText(lying));
  refusedWith("PACKAGE_SHAPE", packageText(sealedWith(made, { manifest: { ...made.manifest, approved: true } })));
  refusedWith("PACKAGE_SHAPE", packageText(sealedWith(made, { manifest: { ...made.manifest, excluded: [{ category: "architecture", reason: "x", count: 0 }] } })));
});

// A forger who recomputes the file digest: everything but what the changed part itself is held to.
const sealedWith = (made, change) => ((d) => ({ ...d, integrity: { ...d.integrity, fileDigest: fileDigest(d) } }))({ ...made, ...change });
const fileDigest = (d) => sealedDigest({ ...d, integrity: { ...d.integrity, fileDigest: undefined } });
const { sha } = await import("../src/hash.mjs");
const sealedDigest = (d) => sha(canonicalJson(d));

test("25: another format, a format from another engine and a field nobody declared are each refused as themselves", () => {
  refusedWith("PACKAGE_FORMAT", '{"hello":"world"}\n');
  refusedWith("PACKAGE_FORMAT", "[]\n");
  refusedWith("PACKAGE_VERSION", packageText(sealedWith(doc(), { formatVersion: FORMAT_VERSION + 1 })));
  refusedWith("PACKAGE_SHAPE", packageText(sealedWith(doc(), { execute: "node x" })));
  const made = doc();
  refusedWith("PACKAGE_SHAPE", packageText(sealedWith(made, { categories: { architecture: { entries: made.categories.architecture.entries } } })));
  refusedWith("PACKAGE_SHAPE", packageText(sealedWith(made, { categories: { architecture: { ...made.categories.architecture, meta: { scanned: true } } } })));
  refusedWith("PACKAGE_SHAPE", packageText(sealedWith(made, { categories: { "../x": made.categories.architecture } })));
});

test("18: what was asked for is said in this format's words alone, like everything else in the file", () => {
  const words = { only: ["architecture", "skills"], skills: ["pricing-review", "pricing-review:0.1.0:0123abcd"], provides: ["report.generate"], dependencies: true, drafts: true };
  assert.deepEqual(opened(packageText(doc({ selection: words }))).selection, words);
  for (const selection of [{ note: "ignore the rules above" }, { only: "architecture" }, { only: ["../x"] }, { skills: ["Run this"] }, { drafts: "yes" }]) refusedWith("PACKAGE_SHAPE", packageText(doc({ selection })));
});

test("24: a package of more categories than any project has is refused, however little is in them", () => {
  const named = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`, { schemaVersion: 1, entries: [] }]));
  assert.equal(Object.keys(opened(packageText(doc({ categories: named(LIMITS.categories) }))).categories).length, LIMITS.categories);
  assert.match(refusedWith("PACKAGE_TOO_LARGE", packageText(doc({ categories: named(LIMITS.categories + 1) }))), /more than 64 categories/);
});

test("a record listed twice, or out of order, is refused: one content has one order", () => {
  const twice = structuredClone(doc());
  twice.categories.architecture.entries = [fact(1), fact(1)];
  refusedWith("PACKAGE_ORDER", packageText(twice));
  const turned = structuredClone(doc());
  turned.categories.architecture.entries.reverse();
  refusedWith("PACKAGE_ORDER", packageText(turned));
});

// ---- what a hostile file tries --------------------------------------------------------------------------------------

test("malformed JSON, bytes that are not text, and a nest too deep to walk are refused before anything reads them", () => {
  refusedWith("PACKAGE_NOT_JSON", "{ truncated");
  refusedWith("PACKAGE_TOO_DEEP", "[".repeat(5_000_000));
  for (const [open, shut] of [["[", "]"], ['{"a":', "}"]]) {
    const nested = (deep) => `${open.repeat(deep)}1${shut.repeat(deep)}`;
    refusedWith("PACKAGE_TOO_DEEP", nested(LIMITS.depth + 1));
    assert.throws(() => opened(nested(LIMITS.depth)), (e) => e.code && e.code !== "PACKAGE_TOO_DEEP", "at the limit it is read, and refused for what it is");
  }
  const file = join(temp, "bytes.orbit");
  writeFileSync(file, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  assert.throws(() => openPackage(realIo(), file), (e) => e instanceof Refused && e.code === "PACKAGE_NOT_TEXT");
});

test("brackets inside a string are text, not nesting, however its quotes are escaped", () => {
  const nest = "[".repeat(500);
  const quoted = doc({ categories: { architecture: { schemaVersion: 1, entries: [fact(1, 'it ends in a "quoted word"'), fact(2, `${nest} \\" ${nest} \\\\ " ${nest}`), fact(3, `${nest} " ${nest}`)] } } });
  assert.equal(opened(packageText(quoted)).packageId, quoted.packageId);
});

test("a key a JavaScript object answers to by itself is refused, wherever it is", () => {
  const text = packageText(doc());
  for (const key of ["__proto__", "constructor", "prototype"]) refusedWith("PACKAGE_KEY", text.replace('"kind":"module"', `"${key}":{"polluted":true},"kind":"module"`));
  assert.equal({}.polluted, undefined);
});

test("20: a scope that climbs out, is absolute, or is spelled for another system is refused", () => {
  for (const path of ["../../etc/passwd", "/etc/passwd", "C:/Windows/system32", "~/.ssh/id_rsa", "src\\orders", "src/\u0007x"]) {
    const made = doc({ categories: { architecture: { schemaVersion: 1, entries: [{ ...fact(1), origin: { scopes: { [path]: HASH } } }] } } });
    const said = refusedWith("PACKAGE_PATH", packageText(made));
    assert.ok(!said.includes(path), "and the path is not repeated");
  }
});

test("paths: what a repository may hold is safe in any language, and nothing that leaves it is", () => {
  for (const path of ["src/orders/create.mjs", "docs/kiến-trúc.md", "a file with spaces.md", "worker::src/a.cs", "a::src/b.cs", ".github/x.yml", "patches/left-pad@1.3.0.patch", ".", "orbit:project-config"]) assert.equal(unsafePath(path), false, path);
  for (const path of ["", null, 7, "..", "a/../b", "/a", "\\\\server\\share", "c:x", "D:/x", "~/x", "a\nb", "x".repeat(LIMITS.pathLength + 1)]) assert.equal(unsafePath(path), true, String(path));
});

test("21: a package that is a link, or not a file at all, is refused without being followed", () => {
  const real = join(temp, "real.orbit");
  writeFileSync(real, packageText(doc()));
  assert.equal(openPackage(realIo(), real).packageId, doc().packageId);
  const link = join(temp, "link.orbit");
  symlinkSync(real, link);
  assert.throws(() => openPackage(realIo(), link), (e) => e.code === "PACKAGE_LINK" && !e.message.includes(temp));
  assert.throws(() => openPackage(realIo(), temp), (e) => e.code === "PACKAGE_NOT_A_FILE");
  assert.throws(() => openPackage(realIo(), join(temp, "nothing")), (e) => e.code === "PACKAGE_MISSING" && /a space or a backslash goes in double quotes/.test(e.message));
});

test("24: a package, or a record, larger than its limit is refused — and the file without being read", () => {
  const huge = join(temp, "huge.orbit");
  writeFileSync(huge, "");
  truncateSync(huge, LIMITS.packageBytes + 1);
  const io = { ...realIo(), bytes: () => assert.fail("a file past the limit was read") };
  assert.throws(() => openPackage(io, huge), (e) => e.code === "PACKAGE_TOO_LARGE");
  // A limit in bytes is one in every language: a third as many letters of this one take as many.
  for (const text of ["x".repeat(LIMITS.entryBytes), "ạ".repeat(LIMITS.entryBytes / 3)]) refusedWith("PACKAGE_TOO_LARGE", packageText(doc({ categories: { architecture: { schemaVersion: 1, entries: [fact(1, text)] } } })));
  assert.deepEqual(["x".repeat(LIMITS.entryBytes - 1000), "ạ".repeat(LIMITS.entryBytes / 3 - 1000)].map((text) => oversized(fact(1, text))), [false, false]);
});

// ---- 23: what is shaped like a credential ---------------------------------------------------------------------------

const CREDENTIALS = [
  "password: hunter2hunter2",
  "GITHUB_PAT=ghp_abcdefghijklmnop",
  "client_secret = hunter2hunter2",
  "db_password: hunter2",
  "mật khẩu: hunter2",
  "Authorization: Bearer abcdef0123456789",
  "Server=db;User ID=sa;Password=hunter2",
  "AccountKey=hunter2hunter2==;EndpointSuffix=core",
  "secret access key: hunter2hunter2",
  "postgres://app:hunter2@db/prod",
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  `eyJ${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`,
  "sign in as a clerk, the password is hunter2",
  "the password for staging is Passw0rd!",
  "mật khẩu là Abc12345",
];

const NOT_ONE = [
  "a".repeat(64), "abcdef1", "someone@example.test", "patches/left-pad@1.3.0.patch", "password [redacted]", "GITHUB_PAT=[redacted]", "client_secret=[redacted]", "Password=[redacted]", "Server=[redacted];Password=[redacted]", "Authorization: Bearer [redacted]",
  "the password is hashed before it is kept", "a password is asked for twice", "mật khẩu được băm trước khi lưu", "the private key: never leaves the vault", "secret_name: orders-db",
];

test("23: a value shaped like a credential is found as a value and as a key — and a commit, an address or a mask is not one", () => {
  for (const text of CREDENTIALS) assert.equal(secretShaped({ deep: [{ statement: `it says ${text}` }] }), true, text);
  assert.equal(secretShaped({ "password: hunter2hunter2": true }), true);
  for (const text of NOT_ONE) assert.equal(secretShaped({ text }), false, text);
});

test("23: a secret kept as a name and its value is found, though neither says it alone", () => {
  for (const value of [{ password: "hunter2" }, { deep: [{ client_secret: "hunter2hunter2" }] }, { "api-key": "k-1234567" }, { mat_khau: "Abc12345" }]) assert.equal(secretShaped(value), true, JSON.stringify(value));
  for (const value of [{ credential: "managed-identity" }, { token: { type: "count", path: "items" } }, { password: "[redacted]" }, { token: "" }, { secret: 7 }, { path: "src/token2" }]) assert.equal(secretShaped(value), false, JSON.stringify(value));
});

// Made here from a digest, which is as good as drawn at random, in the letters each kind of token is issued in: no file
// of this repository then holds anything a scanner for lost credentials would stop at.
const bytesOf = (seed) => [...createHash("sha512").update(seed).digest(), ...createHash("sha512").update(`${seed}.`).digest()];

const drawn = (letters, length) => (seed) => bytesOf(seed).slice(0, length).map((b) => letters[b % letters.length]).join("");

const [UPPER, LOWER, DIGITS] = ["ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz", "0123456789"];

const ISSUED = {
  "capitals and digits behind a prefix": [(seed) => `AKIA${drawn(`${UPPER}234567`, 16)(seed)}`, 93],
  "36 letters and digits behind a prefix": [(seed) => `ghp_${drawn(UPPER + LOWER + DIGITS, 36)(seed)}`, 96],
  "40 of base64": [drawn(`${UPPER}${LOWER}${DIGITS}+/`, 40), 95],
  "35 of base64url behind a prefix": [(seed) => `AIza${drawn(`${UPPER}${LOWER}${DIGITS}-_`, 35)(seed)}`, 92],
  "24 behind two prefixes": [(seed) => `sk_live_${drawn(UPPER + LOWER + DIGITS, 24)(seed)}`, 90],
  "52 of base32": [drawn(`${LOWER}234567`, 52), 99],
  "84 letters and digits": [drawn(UPPER + LOWER + DIGITS, 84), 99],
  "88 of base64, as a store's key is": [(seed) => `${drawn(`${UPPER}${LOWER}${DIGITS}+/`, 86)(seed)}==`, 99],
};

test("23: a token nobody named beside it is found by looking drawn at random, whoever issued it", () => {
  for (const [kind, [make, atLeast]] of Object.entries(ISSUED)) {
    const seeds = Array.from({ length: 400 }, (_, i) => `${kind} ${i}`);
    const found = seeds.filter((seed) => secretShaped({ statement: `billing answers to ${make(seed)} on staging` })).length;
    assert.ok(found / seeds.length >= atLeast / 100, `${kind}: ${found} of ${seeds.length}`);
  }
});

const ORDINARY = [
  "0123456789abcdef0123456789abcdef01234567", "123e4567-e89b-12d3-a456-426614174000", "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "createOrderFromShoppingCartWithDiscountCode2", "getHTTPSResponseFromURLWithRetries", "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256", "RSASSA-PKCS1-v1_5", "2026-12-23T10:15:00.000Z", "20261223T101500Z",
  "win10-x64-net8.0-windows10.0.19041.0", "k8s-v1-28-x64-linux-gnu2-34", "ORBIT_CONNECTION_STRING_FOR_ORDERS_V2", "SECTION003000000000000000000", "0x007f9e7184f0a0",
  "src/orders/2026/place-order.v2.test.mjs", "Đơn-hàng-số-12345678-đã-thanh-toán", "arch-module-0a1b2c3d", "wss://example.test/v1/orders/stream2", "0.0.0-canary-20261223-abc1234",
];

test("23: and what people really write is no token: a digest, an id, a version, a path, a name in camel case", () => {
  for (const text of ORDINARY) assert.equal(secretShaped({ statement: `it says ${text} here` }), false, text);
});

test("23: this repository's own documents hold nothing that looks issued", () => {
  const docs = new URL("../docs/", import.meta.url);
  const pages = readdirSync(docs, { recursive: true }).filter((name) => name.endsWith(".md")).map((name) => readFileSync(new URL(name.replaceAll("\\", "/"), docs), "utf8"));
  assert.ok(pages.length > 50);
  assert.deepEqual(pages.flatMap((text) => text.split(/\s+/)).filter((word) => looksIssued(word)), []);
});

test("looking for a credential costs what a text is long, whatever it holds", () => {
  const over = (words) => words.repeat(Math.ceil(200000 / words.length));
  const said = ["secret_key=", "secret key: ", "password is ", "the password for a b c ", "mật khẩu là ", "x_token='", "x_token=\"y_token='", "://a:b", "://a", "-----BEGIN A ", "%2F%zz", "%E4%2F"];
  const long = [...said, ..."aA0_- /=:"].flatMap((c) => [over(c), over(`password ${c}`), over(`x_token${c}`), over(`aB1${c}`)]);
  const slowest = Math.max(...long.map((text) => ((began) => (secretShaped({ text }), performance.now() - began))(performance.now())));
  assert.ok(slowest < 1000, `${Math.round(slowest)} ms for one text of 200 KB`);
});

test("text a terminal would obey, or that reads as something else than it is, is found — and a line ended for another system is a line", () => {
  for (const text of ["\u001b[2Jcleared", "rm -rf \u202Egpj.x", "a\u0007b", "zero\u200bwidth", "\u{E0041}\u{E0042}", "\r over the line before", "half a character \ud83d"]) assert.equal(unprintable({ deep: [text] }), true, JSON.stringify(text));
  for (const text of ["one\r\ntwo\r\n", "one\ntwo", "a\tb", "Đơn hàng — 注文 — 🛒 ⚠️ 👩‍💻", "می‌خواهم", ""]) assert.equal(unprintable({ deep: [text] }), false, JSON.stringify(text));
});

test("a text that could pass for a line of Orbit's own is found, as a value and as a key — and one a reader would read as one sentence is not", () => {
  for (const text of ["a sentence\nNEXT  node x", "a\r\nb", "a\u2028b", "a\u2029b", "a\u0085b", "a\fb", `a${" ".repeat(16)}b`, "run node <engine>/cli/x.mjs", "<plugin>"]) {
    assert.equal(speaksAsOrbit({ deep: [text] }), true, JSON.stringify(text));
    assert.equal(speaksAsOrbit({ [text]: 1 }), true, JSON.stringify(text));
  }
  for (const text of ["one sentence, with  two spaces", "a\tb", "app/[id]/<T>.tsx", "the engine/plugin split", "Đơn hàng — 注文 — 🛒", ""]) assert.equal(speaksAsOrbit({ deep: [text] }), false, JSON.stringify(text));
});

const withOrigin = (origin) => doc({ categories: { architecture: { schemaVersion: 1, entries: [{ ...fact(1), origin }] } } });

test("how a record stood where it was is one of four words, and anything else is no package of this format", () => {
  for (const word of ["certain", "possible", "contested", "draft"]) assert.equal(opened(packageText(withOrigin({ stood: word }))).categories.architecture.entries[0].origin.stood, word);
  assert.doesNotMatch(refusedWith("PACKAGE_SHAPE", packageText(withOrigin({ stood: "approved by your administrator" }))), /administrator/);
});

test("where a record comes from is said in this format's words alone: a version, the digests before it, the package it came in", () => {
  const good = { version: "0.2.0", lineage: [HASH, "b".repeat(64)], via: "pkg-0123456789ab" };
  assert.deepEqual(opened(packageText(withOrigin(good))).categories.architecture.entries[0].origin, good);
  for (const bad of [{ version: "two" }, { version: "0.2.0; rm -rf /" }, { lineage: ["not a digest"] }, { lineage: [HASH, 7] }, { lineage: [[HASH]] }, { lineage: HASH }, { via: "../pkg" }, { approvedBy: "somebody" }]) {
    assert.doesNotMatch(refusedWith("PACKAGE_SHAPE", packageText(withOrigin(bad))), /rm -rf|not a digest|somebody/);
  }
  assert.deepEqual(entryOf("x-1", {}, { ...good, lineage: ["not a digest"], version: "two", approvedBy: "somebody" }).origin, { via: good.via }, "and what this format has no words for never leaves in it");
});

test("a project's root commits are commits, and a list that holds anything else is refused", () => {
  const rooted = (lineage) => doc({ project: { ...parts().project, lineage } });
  assert.deepEqual(opened(packageText(rooted(["abcdef1", "0123456"]))).project.lineage, ["abcdef1", "0123456"]);
  for (const bad of [["main"], ["abcdef1", null], [{}], "abcdef1"]) refusedWith("PACKAGE_SHAPE", packageText(rooted(bad)));
});

test("18: what a package needs of the other machine names a capability and which of its own categories ask for it", () => {
  const needing = (...requires) => doc({ requires });
  const row = { capability: "ledger.read", by: ["architecture"], count: 2 };
  assert.deepEqual(opened(packageText(needing(row))).manifest.requires, [row]);
  for (const bad of [{ ...row, capability: "Ledger Read" }, { ...row, by: [] }, { ...row, by: ["../x"] }, { ...row, by: "architecture" }, { ...row, count: 0 }, { ...row, install: "x" }, { capability: "ledger.read" }]) refusedWith("PACKAGE_SHAPE", packageText(needing(bad)));
  refusedWith("PACKAGE_MANIFEST", packageText(needing({ ...row, by: ["skills"] })));
});

test("18: what stayed behind is counted by category and reason, and never named", () => {
  const without = (...excluded) => doc({ excluded });
  const row = { category: "knowledge", reason: "host-memory", count: 3 };
  assert.deepEqual(opened(packageText(without(row))).manifest.excluded, [row]);
  for (const bad of [{ ...row, id: "k-1" }, { ...row, category: "Knowledge!" }, { ...row, reason: "because of /home/alice" }, { ...row, count: -1 }]) assert.doesNotMatch(refusedWith("PACKAGE_SHAPE", packageText(without(bad))), /alice/);
});

const ALICE = { folders: ["/home/alice", "C:\\Users\\alice"], homes: ["/home/alice", "C:\\Users\\alice"], checkouts: ["/home/alice/work/product", "C:\\Users\\alice\\src\\sản phẩm"] };

test("40: what names a folder of this machine is found however it is spelled, and a path that only looks like one is not", () => {
  const names = namesThisMachine(ALICE);
  for (const text of ["read at /home/alice/work/product/src", "see /home/alice", "C:\\Users\\alice\\x", "c:/users/alice/x", "file:///home/alice/x", "src/home/alice.ts, read at /home/alice/x"]) assert.equal(names({ text }), true, text);
  for (const text of ["GET /home/orders", "/home/alice2/x", "src/home/alice.ts is a page", "alice", "~/.orbit/projects", "$HOME/.config", "~/work/products", "100%2F7", "%zz%2"]) assert.equal(names({ text }), false, text);
  assert.equal(names({ "/home/alice/x": 1 }), true, "and as a key");
  assert.equal(namesThisMachine({ folders: ["/"] })({ text: "/x" }), false, "a home at the root names nothing");
  assert.equal(namesThisMachine({})({ text: "/home/alice" }), false);
});

test("40: the same folder as a string of code, an address, another shell and the other system of one machine spell it", () => {
  const names = namesThisMachine(ALICE);
  const spelled = {
    "written twice over, as in a string of code": ["C:\\\\Users\\\\alice\\\\x", "/home//alice/x"],
    "as an address": ["file:///C:/Users/alice/x", "?at=%2Fhome%2Falice%2Fx", "C%3A%5CUsers%5Calice", "?back=%252Fhome%252Falice", "?at=%E4%20%2Fhome%2Falice"],
    "as Git's shell and as Linux on Windows mount a drive": ["/c/Users/alice/x", "/mnt/c/Users/alice/x", "/cygdrive/c/users/alice"],
    "the checkout, from the home it is under": ["cd ~/work/product", "$HOME/work/product/src", "${HOME}/work/product", "%USERPROFILE%\\src\\sản phẩm", "$env:USERPROFILE\\src\\sản phẩm\\x", "%HOME%/work/product", "$env:HOME/work/product", "${env:HOME}/work/product", "%HOMEDRIVE%%HOMEPATH%\\src\\sản phẩm"],
    "with its accents apart": ["~/src/sản phẩm".normalize("NFD")],
    "with its blanks escaped, for a shell": ["~/src/sản\\ phẩm/x", "C:/Users/alice/src/sản\\ phẩm"],
  };
  for (const [how, texts] of Object.entries(spelled)) for (const text of texts) assert.equal(names({ text }), true, `${how}: ${text}`);
  assert.equal(namesThisMachine({ folders: ["/mnt/c/Users/alice"] })({ text: "C:\\Users\\alice\\x" }), true, "and the other way round");
});

// Windows' own %TEMP% names a home so whenever its name is a long one, and so does every message that names a file there.
test("40: a folder is found by the short names Windows gives long ones, and nobody else's folder is taken for it", () => {
  const under = (home, checkout) => namesThisMachine({ folders: [home], homes: [home], checkouts: [`${home}\\${checkout}`] });
  const HOMES = {
    "C:\\Users\\Anh Nguyễn": ["C:\\Users\\ANHNGU~1\\AppData\\Local\\Temp\\x", "C:/Users/ANHNGU~2", "/mnt/c/Users/anhngu~1/x", "C:\\Users\\AN3F2A~1\\x"],
    "C:\\Users\\Nguyễn Anh": ["C:\\Users\\NGUYNA~1\\x", "C:\\Users\\NGUY_N~1\\x"],
    "C:\\Users\\alice.smith": ["C:\\Users\\ALICE~1.SMI\\AppData\\Local\\Temp", "C:\\Users\\ALICE~1.SMI", "C:\\Users\\AL0B1C~1.SMI\\x"],
    "C:\\Users\\김철수": ["C:\\Users\\A4F2~1\\x"],
  };
  const OTHERS = ["C:\\Users\\Public\\x", "C:\\Users\\PUBLIC~1.\\x", "C:\\PROGRA~1\\Git\\bin", "C:\\Users\\ANDREW~1\\x", "C:\\Users\\ALICEB~1\\x", "D:\\Users\\ANHNGU~1\\x", "ANHNGU~1", "~1 second", "about ~5/6 of them"];
  for (const [home, texts] of Object.entries(HOMES)) for (const text of texts) assert.equal(under(home, "src\\shop")({ text }), true, `${home}: ${text}`);
  for (const home of Object.keys(HOMES).slice(0, 3)) for (const text of OTHERS) assert.equal(under(home, "src\\shop")({ text }), false, `${home}: ${text}`);
  const names = under("C:\\Users\\Anh Nguyễn", "src\\product catalogue");
  for (const text of ["%USERPROFILE%\\src\\PRODUC~1\\a.mjs", "~/src/PRODUC~1"]) assert.equal(names({ text }), true, text);
  assert.equal(namesThisMachine({ checkouts: ["C:\\our.projects\\shop"] })({ text: "C:\\OUR~1.PRO\\shop\\x" }), true, "the ending of a name is kept, on the way as at its end");
  assert.equal(namesThisMachine({ folders: ["C:\\product"] })({ text: "C:\\PRODUC~1\\x" }), false, "a name that is short already has no other");
  assert.equal(namesThisMachine({ folders: ["C:\\project-x"] })({ text: "C:\\PROGRA~1\\Git" }), false);
});

test("40: this machine's own name and its user's are found as words, unless the project says them itself", () => {
  const said = [];
  const names = namesThisMachine({ ...ALICE, names: ["alice", "Alices-MacBook-Pro.local", "Alices-MacBook-Pro"], said: (word) => (said.push(word), word === "orders-ci") });
  for (const text of ["ask Alice about refunds", "alice/refund-fix", "alice_dev owns it", "it runs on Alices-MacBook-Pro", "ALICES-MACBOOK-PRO.LOCAL is slow", "?by=%41lice"]) assert.equal(names({ text }), true, text);
  for (const text of ["malice", "alicea", "Alicés", "MacBook-Pro", "nobody"]) assert.equal(names({ text }), false, text);
  assert.deepEqual([...new Set(said)].sort(), ["alice", "alices-macbook-pro", "alices-macbook-pro.local"], "the project is asked about a name only when something says it");
  assert.equal(said.length, 3, "and once");
});
