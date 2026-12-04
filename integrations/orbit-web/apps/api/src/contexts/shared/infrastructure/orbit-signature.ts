// ORBIT WEB'S OWN WEBHOOK SIGNATURE (0.8.2), one format both ways: what a generic webhook source of Orbit Web checks
// (automation/infrastructure/signatures.ts), and what a delivery to a webhook signs (delivery/infrastructure) -- so that
// one Orbit Web takes what another delivers.
//
//   Orbit-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>  of  <t>\n<id>\n<type>\n<depth>\n<correlation>\n<body>
//
// each header as it is sent, and nothing for one that is not; the key is the whole secret, as Orbit Web showed it.
import { createHmac } from "node:crypto";

// What a signature covers before the body: its time, then each header that says what the event is, as it was sent
// (nothing for one that was not), a line each.
export const signedPrefix = (t: number, said: readonly (string | null)[]): string => `${[String(t), ...said.map((v) => v ?? "")].join("\n")}\n`;

// One v1: the HMAC-SHA256, keyed by the whole secret, of the prefix and the body (hex).
export const signatureOf = (secret: string, prefix: string, body: Buffer | string): string => createHmac("sha256", secret).update(prefix).update(body).digest("hex");

// The header's value: the time, then a v1 for each secret that signs (the newest first).
export const signatureHeader = (t: number, v1: readonly string[]): string => [`t=${t}`, ...v1.map((v) => `v1=${v}`)].join(",");
