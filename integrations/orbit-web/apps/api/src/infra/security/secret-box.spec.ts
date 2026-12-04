import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generatedKey, keyFromText, openSecretBox, SecretBox, SecretBoxError, SecretBoxKeyMissing } from "./secret-box.js";

const freshKey = (): Buffer => randomBytes(32);
const binding = { purpose: "email.refresh_token", accountId: "acc-1", recordId: "con-1" };

// One character of the sealed body changed, as somebody editing the stored value would.
const tampered = (sealed: string): string => {
  const at = sealed.length - 2;
  return `${sealed.slice(0, at)}${sealed[at] === "A" ? "B" : "A"}${sealed.slice(at + 1)}`;
};

function inTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "secret-box-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a sealed value opens only with its key and only for what it was sealed for, and shows nothing of its plaintext", () => {
  const box = new SecretBox(freshKey());
  const sealed = box.seal("1//refresh-token-value", binding);
  assert.match(sealed, /^osb1\.[0-9a-f]{16}\./, "it names its key by id, never the key");
  assert.equal(sealed.includes("refresh-token-value"), false);
  assert.notEqual(box.seal("1//refresh-token-value", binding), sealed, "a new nonce every time");
  assert.equal(box.open(sealed, binding), "1//refresh-token-value");
  for (const other of [{ ...binding, recordId: "con-2" }, { ...binding, accountId: "acc-2" }, { ...binding, purpose: "delivery.signing_secret" }]) assert.throws(() => box.open(sealed, other), /does not open/, JSON.stringify(other));
  assert.throws(() => box.open(tampered(sealed), binding), /does not open/);
  assert.throws(() => new SecretBox(freshKey()).open(sealed, binding), /does not have \(key id [0-9a-f]{16}\)/);
  assert.throws(() => box.open("a value somebody typed", binding), /not a value this secret box sealed/);
  assert.equal(box.open(box.seal("", binding), binding), "");
});

test("a replaced key still opens what it sealed while it is listed, and says what it sealed is to be sealed again", () => {
  const old = freshKey();
  const sealed = new SecretBox(old).seal("s3cret", binding);
  const box = new SecretBox(freshKey(), [old]);
  assert.equal(box.open(sealed, binding), "s3cret");
  assert.equal(box.stale(sealed), true);
  assert.equal(box.stale(box.seal("s3cret", binding)), false);
  assert.notEqual(box.keyId, new SecretBox(old).keyId);
  assert.equal(box.knows(new SecretBox(old).keyId), true);
  assert.equal(new SecretBox(freshKey()).knows(new SecretBox(old).keyId), false);
});

test("a value sealed with a key that is not listed is told apart from one that does not open: the first opens again once its key is listed", () => {
  const old = freshKey();
  const sealed = new SecretBox(old).seal("s3cret", binding);
  const unlisted = (() => {
    try {
      return new SecretBox(freshKey()).open(sealed, binding);
    } catch (err) {
      return err;
    }
  })();
  assert.ok(unlisted instanceof SecretBoxKeyMissing && unlisted instanceof SecretBoxError, String(unlisted));
  assert.equal(new SecretBox(freshKey(), [old]).open(sealed, binding), "s3cret");
  for (const never of [() => new SecretBox(old).open(tampered(sealed), binding), () => new SecretBox(old).open(sealed, { ...binding, recordId: "con-2" }), () => new SecretBox(old).open("typed", binding)]) {
    assert.throws(never, (err: unknown) => err instanceof SecretBoxError && !(err instanceof SecretBoxKeyMissing));
  }
});

test("a binding is a purpose and two ids, nothing else", () => {
  const box = new SecretBox(freshKey());
  assert.throws(() => box.seal("x", { ...binding, purpose: "Not A Purpose" }), /lowercase word/);
  assert.throws(() => box.seal("x", { ...binding, recordId: "" }), /ids/);
  assert.throws(() => box.seal("x", { ...binding, accountId: "a\0b" }), /ids/);
  assert.throws(() => new SecretBox(randomBytes(16)), /32 bytes/);
});

test("a key is 32 bytes in base64; the one Orbit Web generates is written once and whole, for its owner only, and read back", () => {
  const key = freshKey();
  assert.deepEqual(keyFromText(`${key.toString("base64")}\n`), key);
  assert.deepEqual(keyFromText(key.toString("base64url")), key);
  for (const bad of ["", "short", randomBytes(16).toString("base64"), randomBytes(33).toString("base64"), "~".repeat(44)]) assert.equal(keyFromText(bad), null, bad);
  inTempDir((dir) => {
    const path = join(dir, "control", "secret-box.key");
    const first = generatedKey(path);
    assert.equal(first.created, true);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "control")).mode & 0o777, 0o700);
    const again = generatedKey(path);
    assert.deepEqual([again.created, again.key], [false, first.key], "the next start reads the same key");
    assert.deepEqual(readdirSync(join(dir, "control")), ["secret-box.key"], "nothing is left beside it");
    writeFileSync(path, "not a key");
    assert.throws(() => generatedKey(path), /does not hold a secret box key/);
  });
});

test("at start: a generated key is said every time and never shown; a key set later opens what the generated one sealed only when it is listed", () => {
  inTempDir((dir) => {
    const generatedPath = join(dir, "control", "secret-box.key");
    const said: string[] = [];
    const warn = (m: string) => said.push(m);
    const generated = openSecretBox({ key: null, previous: [], generatedPath }, warn);
    const sealed = generated.seal("refresh", binding);
    assert.equal(said.length, 1);
    assert.match(said[0] as string, /generated now in .*secret-box\.key.*ORBIT_WEB_SECRETS_KEY_FILE/s);
    const written = readFileSync(generatedPath, "utf8").trim();
    openSecretBox({ key: null, previous: [], generatedPath }, warn);
    assert.match(said[1] as string, /generated before/, "said again at the next start");
    assert.ok(said.every((m) => !m.includes(written)), "the key itself is never said");

    said.length = 0;
    const set = openSecretBox({ key: freshKey(), previous: [], generatedPath }, warn);
    assert.throws(() => set.open(sealed, binding), /does not have/);
    assert.equal(said.length, 1);
    assert.match(said[0] as string, /not among the previous keys.*ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE/s);

    said.length = 0;
    const listed = openSecretBox({ key: freshKey(), previous: [keyFromText(written) as Buffer], generatedPath }, warn);
    assert.equal(listed.open(sealed, binding), "refresh");
    assert.deepEqual(said, [], "nothing to say: the key is set, and the generated one still opens what it sealed");
  });
  inTempDir((dir) => {
    const generatedPath = join(dir, "control", "secret-box.key");
    const said: string[] = [];
    openSecretBox({ key: freshKey(), previous: [], generatedPath }, (m) => said.push(m));
    assert.deepEqual(said, []);
    assert.equal(existsSync(generatedPath), false, "a set key generates nothing");
  });
});
