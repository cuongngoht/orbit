// What every controller of the virtual office shares: the version a change was made against (`If-Match`), and how a
// command's answer that was stored for an idempotency key is sent again with its own status.
import { HttpStatus, StreamableFile } from "@nestjs/common";
import { versionOf } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ApiError } from "../../../common/errors.js";
import type { StoredAnswer } from "../infrastructure/idempotency.js";

// `If-Match: "<version>"` is required on every change of an existing record; without it the change is refused (428).
export function expectedVersion(req: Request): number {
  const v = versionOf(req.headers["if-match"]);
  if (v === null) throw new ApiError(HttpStatus.PRECONDITION_REQUIRED, "if_match_required", 'Send If-Match: "<version>" with the version of the record you read.');
  return v;
}

export function sendStored(res: Response, answer: StoredAnswer): unknown {
  res.status(answer.status);
  return answer.body;
}

// What a browser may show in place (a sandboxed page, never script); everything else downloads.
export const INLINE_MEDIA: Readonly<Record<string, string>> = {
  "text/markdown": "text/plain; charset=utf-8",
  "text/plain": "text/plain; charset=utf-8",
  "text/csv": "text/plain; charset=utf-8",
  "application/json": "application/json; charset=utf-8",
  "image/png": "image/png",
  "image/jpeg": "image/jpeg",
  "application/pdf": "application/pdf",
};

export const safeFileName = (name: string): string => name.replace(/[^\w.\- ]/g, "_").slice(0, 120) || "artifact";

// The bytes of a kept file, already verified against their hash by whoever read them: never a page that could run script
// -- a type a browser may show is sent sandboxed, anything else downloads.
export function sendVerifiedFile(res: Response, f: { name: string; mediaType: string; sha256: string; bytes: Buffer }): StreamableFile {
  const inline = INLINE_MEDIA[f.mediaType];
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
  res.setHeader("Content-Type", inline ?? "application/octet-stream");
  res.setHeader("Content-Disposition", `${inline !== undefined ? "inline" : "attachment"}; filename="${safeFileName(f.name)}"`);
  res.setHeader("ETag", `"${f.sha256}"`);
  return new StreamableFile(f.bytes);
}
