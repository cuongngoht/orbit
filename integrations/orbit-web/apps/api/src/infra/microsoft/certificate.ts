// THE CERTIFICATE ORBIT WEB PROVES ITSELF TO MICROSOFT WITH (0.9.0, ADR 0067 F9). Orbit Web makes the key and the
// certificate; a person uploads the certificate -- which is public -- to the app they registered in Microsoft Entra, and
// the key never leaves this server: no secret is ever copied between the two.
//
// It is self-signed, because nobody else vouches for it: Microsoft trusts exactly the certificates a person put on the
// app. What Entra takes is RSA, 2048 bits, SHA-256. node:crypto makes keys and signatures but no certificate, so its
// bytes are written here (X.509 v3, RFC 5280, in DER): one name, one key, a signature over both. No other program or
// package has a part in it.
import { createHash, generateKeyPair, randomBytes, sign } from "node:crypto";
import { promisify } from "node:util";

const generate = promisify(generateKeyPair);

const NAME = "Orbit Web";
export const CERTIFICATE_MONTHS = 12;
// It holds from a little before it was made: Microsoft's clock may be behind this server's.
const BEFORE_MS = 5 * 60_000;

export interface MadeCertificate {
  // The certificate, as the file a person uploads holds it (DER).
  certificate: Buffer;
  // Its private key (PKCS#8, DER): sealed at once, and handed to nobody.
  privateKey: Buffer;
  // How Entra names it on the app's page: its SHA-1, in upper-case hexadecimal.
  thumbprint: string;
  // How an assertion names it (`x5t#S256`): its SHA-256, base64url.
  digest: string;
  notBefore: string;
  notAfter: string;
}

// ---- DER ---------------------------------------------------------------------------------------------------------------

const [BOOLEAN, INTEGER, BITS, OCTETS, NOTHING, OBJECT, UTF8, UTC_TIME, TIME, SEQUENCE, SET] = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x0c, 0x17, 0x18, 0x30, 0x31] as const;
const explicit = (n: number): number => 0xa0 | n;

function lengthOf(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, ...content: (Buffer | number[])[]): Buffer {
  const body = Buffer.concat(content.map((c) => Buffer.from(c)));
  return Buffer.concat([Buffer.from([tag]), lengthOf(body.length), body]);
}

function object(id: string): Buffer {
  const [first, second, ...rest] = id.split(".").map(Number) as [number, number, ...number[]];
  const base128 = (n: number): number[] => {
    const bytes = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) bytes.unshift(0x80 | (v & 0x7f));
    return bytes;
  };
  return der(OBJECT, [first * 40 + second, ...rest.flatMap(base128)]);
}

const bits = (content: Buffer | number[], unused = 0): Buffer => der(BITS, [unused], content);

// A date as a certificate writes one: two digits of the year until 2049, four after.
function time(at: Date): Buffer {
  const said = `${at.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
  return at.getUTCFullYear() < 2050 ? der(UTC_TIME, Buffer.from(said.slice(2), "ascii")) : der(TIME, Buffer.from(said, "ascii"));
}

// ---- the certificate ----------------------------------------------------------------------------------------------------

const SHA256_RSA = der(SEQUENCE, object("1.2.840.113549.1.1.11"), der(NOTHING));
const SUBJECT = der(SEQUENCE, der(SET, der(SEQUENCE, object("2.5.4.3"), der(UTF8, Buffer.from(NAME, "utf8")))));

const extension = (id: string, critical: boolean, value: Buffer): Buffer => der(SEQUENCE, object(id), ...(critical ? [der(BOOLEAN, [0xff])] : []), der(OCTETS, value));

// Sixteen random bytes, positive and with no byte to spare at the front, as a serial number must be.
function serial(): Buffer {
  const bytes = randomBytes(16);
  bytes[0] = ((bytes[0] as number) & 0x3f) | 0x40;
  return bytes;
}

const wholeSeconds = (ms: number): Date => new Date(Math.floor(ms / 1000) * 1000);

export async function makeCertificate(now: Date): Promise<MadeCertificate> {
  const { publicKey, privateKey } = await generate("rsa", { modulusLength: 2048 });
  const notBefore = wholeSeconds(now.getTime() - BEFORE_MS);
  const notAfter = wholeSeconds(now.getTime());
  notAfter.setUTCMonth(notAfter.getUTCMonth() + CERTIFICATE_MONTHS);
  const extensions = der(
    SEQUENCE,
    // Not a certificate authority, and good for signing alone.
    extension("2.5.29.19", true, der(SEQUENCE)),
    extension("2.5.29.15", true, bits([0x80], 7)),
    extension("2.5.29.14", false, der(OCTETS, createHash("sha1").update(publicKey.export({ type: "pkcs1", format: "der" })).digest())),
  );
  const signed = der(
    SEQUENCE,
    der(explicit(0), der(INTEGER, [2])),
    der(INTEGER, serial()),
    SHA256_RSA,
    SUBJECT,
    der(SEQUENCE, time(notBefore), time(notAfter)),
    SUBJECT,
    publicKey.export({ type: "spki", format: "der" }),
    der(explicit(3), extensions),
  );
  const certificate = der(SEQUENCE, signed, SHA256_RSA, bits(sign("sha256", signed, privateKey)));
  return {
    certificate,
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }),
    thumbprint: createHash("sha1").update(certificate).digest("hex").toUpperCase(),
    digest: createHash("sha256").update(certificate).digest("base64url"),
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString(),
  };
}
