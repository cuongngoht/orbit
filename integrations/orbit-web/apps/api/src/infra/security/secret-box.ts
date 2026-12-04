// THE SECRET BOX (0.8.2): what Orbit Web must keep of a credential it was given -- a mailbox's refresh token, a
// destination's signing secret, an event source's shared secret, a sign-in's verifier -- is sealed with AES-256-GCM
// before it is stored, so a copy of the database alone reveals none of it. The key is never in the database:
// ORBIT_WEB_SECRETS_KEY (32 random bytes in base64), or the file ORBIT_WEB_SECRETS_KEY_FILE names (a container secret),
// or -- when neither is set -- a key Orbit Web generates once in its control room (<data>/control/secret-box.key, mode
// 0600, never mounted where an agent runs), said in the log at every start: a backup of the data directory then holds
// it beside what it seals.
//
// Each sealed value is bound to what it belongs to -- a PURPOSE, an account, a record (the additional authenticated
// data) -- so a value copied onto another record, another account or another column does not open. Each names the key
// that sealed it (a key id, never the key): a key that was replaced still opens what it sealed while it is listed in
// ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE, and what it sealed is sealed again with the current key when it is next written.
// A plaintext is never logged, returned by a route, or put in an event or an audit record; nothing here says why a value
// did not open beyond "it does not open", and no message carries a key.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const FORMAT = "osb1";
export const SECRET_KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PURPOSE = /^[a-z][a-z0-9_.-]{0,63}$/;
const SEALED = /^osb1\.([0-9a-f]{16})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/;

// What a sealed value belongs to: it opens only for the same three.
export interface SecretBinding {
  purpose: string;
  accountId: string;
  recordId: string;
}

export class SecretBoxError extends Error {}

// A value sealed with a key this installation does not list: it opens again once its operator lists that key in
// ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE -- unlike a value that does not open, which never will.
export class SecretBoxKeyMissing extends SecretBoxError {}

export const keyIdOf = (key: Buffer): string => createHash("sha256").update("orbit-web/secret-box/key-id\0").update(key).digest("hex").slice(0, 16);

function aadOf(b: SecretBinding): Buffer {
  if (!PURPOSE.test(b.purpose)) throw new SecretBoxError("a sealed value's purpose is a lowercase word");
  for (const part of [b.accountId, b.recordId]) if (part.length === 0 || part.length > 200 || part.includes("\0")) throw new SecretBoxError("a sealed value is bound to an account's and a record's ids");
  return Buffer.from(["orbit-web/secret-box/v1", b.purpose, b.accountId, b.recordId].join("\0"), "utf8");
}

// A key as an operator writes it: 32 bytes in base64 (or base64url). Null: it is not one.
export function keyFromText(text: string): Buffer | null {
  const t = text.trim();
  if (!/^[A-Za-z0-9+/_-]{42,44}={0,2}$/.test(t)) return null;
  const key = Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return key.length === SECRET_KEY_BYTES ? key : null;
}

export class SecretBox {
  private readonly keys: ReadonlyMap<string, Buffer>;
  readonly keyId: string;

  constructor(
    private readonly key: Buffer,
    previous: readonly Buffer[] = [],
  ) {
    if (key.length !== SECRET_KEY_BYTES || previous.some((k) => k.length !== SECRET_KEY_BYTES)) throw new SecretBoxError(`a secret box key is ${SECRET_KEY_BYTES} bytes`);
    this.keyId = keyIdOf(key);
    this.keys = new Map([...previous.map((k) => [keyIdOf(k), k] as const), [this.keyId, key]]);
  }

  seal(plaintext: string, binding: SecretBinding): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(aadOf(binding));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
    return `${FORMAT}.${this.keyId}.${iv.toString("base64url")}.${body.toString("base64url")}`;
  }

  open(sealed: string, binding: SecretBinding): string {
    const m = SEALED.exec(sealed);
    if (m === null) throw new SecretBoxError("not a value this secret box sealed");
    const key = this.keys.get(m[1] as string);
    if (key === undefined) throw new SecretBoxKeyMissing(`sealed with a key this installation does not have (key id ${m[1] as string}): set ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE`);
    const body = Buffer.from(m[3] as string, "base64url");
    if (body.length < TAG_BYTES) throw new SecretBoxError("the sealed value does not open");
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(m[2] as string, "base64url"), { authTagLength: TAG_BYTES });
      decipher.setAAD(aadOf(binding));
      decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
      return Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]).toString("utf8");
    } catch {
      throw new SecretBoxError("the sealed value does not open: it was changed, or it is not this record's");
    }
  }

  // Sealed with a key that was replaced: seal it again when it is next written.
  stale(sealed: string): boolean {
    return SEALED.exec(sealed)?.[1] !== this.keyId;
  }

  // Whether a value sealed with this key (by its id) opens here.
  knows(keyId: string): boolean {
    return this.keys.has(keyId);
  }
}

function readKeyFile(path: string): Buffer {
  const key = keyFromText(readFileSync(path, "utf8"));
  if (key === null) throw new SecretBoxError(`${path} does not hold a secret box key (32 bytes in base64)`);
  return key;
}

// Puts `content` at `path` unless a file is already there (false). Whole: written to a file of its own and linked into
// place (a link never replaces a file), so a start that reads it at the same moment reads all of it or none -- or, on a
// file system without hard links, created exclusively and written in one call.
function placeNew(path: string, content: string): boolean {
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
  try {
    linkSync(temp, path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    return createdExclusively(path, content);
  } finally {
    rmSync(temp, { force: true });
  }
}

function createdExclusively(path: string, content: string): boolean {
  try {
    writeFileSync(path, content, { mode: 0o600, flag: "wx" });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

// The key Orbit Web generates when none is set: written once, for its owner alone, and read back on every start after.
export function generatedKey(path: string): { key: Buffer; created: boolean } {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const created = placeNew(path, `${randomBytes(SECRET_KEY_BYTES).toString("base64")}\n`);
  return { key: readKeyFile(path), created };
}

export interface SecretKeys {
  // The key in effect (ORBIT_WEB_SECRETS_KEY or ORBIT_WEB_SECRETS_KEY_FILE); null: the one Orbit Web generates.
  key: Buffer | null;
  // Keys that were replaced (ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE).
  previous: readonly Buffer[];
  // Where the generated key is kept: <data>/control/secret-box.key.
  generatedPath: string;
}

// The id of the key a generated file holds; null: no such file, or not a key.
function generatedKeyId(path: string): string | null {
  try {
    return existsSync(path) ? keyIdOf(readKeyFile(path)) : null;
  } catch {
    return null;
  }
}

// The installation's secret box, and what the log says of its key at every start: a generated key is said every time
// (it sits beside what it seals); a key set after one was generated is said when the generated one is not among the
// previous keys (what it sealed would not open).
export function openSecretBox(keys: SecretKeys, warn: (message: string) => void): SecretBox {
  if (keys.key === null) {
    const generated = generatedKey(keys.generatedPath);
    warn(`No ORBIT_WEB_SECRETS_KEY or ORBIT_WEB_SECRETS_KEY_FILE is set: credentials Orbit Web keeps are sealed with the key it ${generated.created ? "generated now" : "generated before"} in ${keys.generatedPath}, which a backup of the data directory holds beside what it seals. Set ORBIT_WEB_SECRETS_KEY_FILE to keep the key apart.`);
    return new SecretBox(generated.key, keys.previous);
  }
  const box = new SecretBox(keys.key, keys.previous);
  const left = generatedKeyId(keys.generatedPath);
  if (left !== null && !box.knows(left)) warn(`${keys.generatedPath} holds the key Orbit Web generated before ORBIT_WEB_SECRETS_KEY was set, and it is not among the previous keys: what it sealed does not open. Name that file in ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE.`);
  return box;
}
