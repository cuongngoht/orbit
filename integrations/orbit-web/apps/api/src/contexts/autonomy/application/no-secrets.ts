// WHAT IS KEPT OF A RESPONSIBILITY HOLDS NO SECRET (0.9.1, ADR 0069): its words are read by everybody who works at it, by their
// AI, and in its history for good. What somebody signs in with is kept with its connection. So words with something in them that
// has the shape of a password or a key are not kept, and whoever wrote them is told where it is -- and not what.
import { redactWritten } from "../../../infra/security/redact.js";
import { unprocessable } from "../../shared/domain.js";

const placesIn = (v: unknown, at: string): string[] => {
  if (typeof v === "string") return redactWritten(v) === v ? [] : [at];
  if (typeof v !== "object" || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => placesIn(x, Array.isArray(v) ? `${at}[${k}]` : at === "" ? k : `${at}.${k}`));
};

export function withoutSecrets<T>(v: T): T {
  const at = placesIn(v, "");
  if (at.length > 0) throw unprocessable("looks_like_a_secret", `There is what looks like a password or a key in ${at.slice(0, 3).join(", ")}: take it out. What an employee signs in with is kept with its connection, and never in words.`, { at });
  return v;
}
