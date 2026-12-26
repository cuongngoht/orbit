// THE CERTIFICATE ORBIT WEB MAKES (0.9.0): read back by node's own reader of certificates (OpenSSL), which refuses bytes
// that are not one: signed by its own key, for signing alone, good for a year from when it was made, named as Entra and an
// assertion name it -- and its key is the one beside it, and nowhere in it.
import assert from "node:assert/strict";
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { test } from "node:test";
import { makeCertificate, type MadeCertificate } from "./certificate.js";

const NOW = new Date("2026-12-26T08:15:30.250Z");
const read = (m: MadeCertificate): X509Certificate => new X509Certificate(m.certificate);

test("it is an X.509 certificate signed by its own RSA key of 2048 bits, with SHA-256", async () => {
  const made = await makeCertificate(NOW);
  const cert = read(made);
  assert.equal(cert.subject, "CN=Orbit Web");
  assert.equal(cert.issuer, cert.subject);
  assert.ok(cert.verify(cert.publicKey), "its signature is not its own key's");
  assert.deepEqual([cert.publicKey.asymmetricKeyType, cert.publicKey.asymmetricKeyDetails?.modulusLength], ["rsa", 2048]);
  assert.equal(cert.ca, false, "a certificate that vouches for others is more than was asked for");
  // 1.2.840.113549.1.1.11
  assert.ok(cert.raw.includes(Buffer.from("2a864886f70d01010b", "hex")), "sha256WithRSAEncryption is not in it");
});

test("its key is the one beside it, and not in it", async () => {
  const made = await makeCertificate(NOW);
  const key = createPrivateKey({ key: made.privateKey, format: "der", type: "pkcs8" });
  assert.ok(read(made).checkPrivateKey(key));
  const other = await makeCertificate(NOW);
  assert.ok(!read(other).checkPrivateKey(key), "two certificates share a key");
  assert.equal(made.certificate.includes(made.privateKey), false);
  const { d } = key.export({ format: "jwk" });
  assert.equal(made.certificate.includes(Buffer.from(d as string, "base64url")), false, "the private exponent is in the certificate");
});

test("it names itself as Entra does (SHA-1) and as an assertion does (SHA-256), and no two have a serial number in common", async () => {
  const made = await makeCertificate(NOW);
  const cert = read(made);
  assert.match(made.thumbprint, /^[0-9A-F]{40}$/);
  assert.equal(made.thumbprint, cert.fingerprint.replaceAll(":", ""));
  assert.equal(made.digest, createHash("sha256").update(made.certificate).digest("base64url"));
  assert.equal(Buffer.from(made.digest, "base64url").toString("hex").toUpperCase(), cert.fingerprint256.replaceAll(":", ""));
  const serials = new Set((await Promise.all(Array.from({ length: 4 }, () => makeCertificate(NOW)))).map((m) => read(m).serialNumber));
  assert.equal(serials.size, 4);
  for (const s of serials) assert.match(s, /^[4-7][0-9A-F]{31}$/, "a serial number is sixteen bytes, positive, with none to spare");
});

test("it holds from five minutes before it was made until twelve months after, to the second", async () => {
  const made = await makeCertificate(NOW);
  const cert = read(made);
  assert.deepEqual([made.notBefore, made.notAfter], ["2026-12-26T08:10:30.000Z", "2027-12-26T08:15:30.000Z"]);
  assert.deepEqual([new Date(cert.validFrom).toISOString(), new Date(cert.validTo).toISOString()], [made.notBefore, made.notAfter]);
});

test("a date of 2050 or later is written with four digits of its year", async () => {
  const made = await makeCertificate(new Date("2049-06-01T00:00:00.000Z"));
  const cert = read(made);
  assert.deepEqual([made.notBefore, made.notAfter], ["2049-05-31T23:55:00.000Z", "2050-06-01T00:00:00.000Z"]);
  assert.deepEqual([new Date(cert.validFrom).toISOString(), new Date(cert.validTo).toISOString()], [made.notBefore, made.notAfter]);
});
