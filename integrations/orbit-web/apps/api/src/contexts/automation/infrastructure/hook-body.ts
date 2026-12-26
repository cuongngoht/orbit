// A WEBHOOK'S BODY, read once as it arrives (0.8.2): through its digest and a signature by each secret it may be signed
// with -- the signature is over the bytes as they were sent, so nothing parses them first -- keeping no more of it than
// the source takes, never past AUTOMATION_LIMITS.bodyCeilingBytes, and not slower than a deadline. A body past the
// ceiling is refused as soon as it passes it, and no more of it is read.
import { HttpStatus } from "@nestjs/common";
import { AUTOMATION_LIMITS } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { createHash, createHmac, type Hmac } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { ApiError } from "../../../common/errors.js";
import { routedPath } from "../../../infra/security/guards.js";

// How long one request may take to send its body.
export const READ_DEADLINE_MS = 30_000;

// What the intake reads of a request: its headers, what its length says, its body as it arrives, where it came from --
// and how to stop reading it.
export interface HookRequest {
  headers: IncomingHttpHeaders;
  // Its Content-Length (null: none -- it is sent in chunks).
  contentLength: number | null;
  body: AsyncIterable<Buffer | string>;
  address: string;
  route: string;
  // No more of it is read: the connection closes once the answer is sent ("close"), or at once with no answer ("drop").
  stop(how: "close" | "drop"): void;
}

const lengthOf = (v: string | undefined): number | null => (v === undefined || !/^\d+$/.test(v) ? null : Number(v));

// The request as whoever takes it reads it: its body as it arrives, never all at once -- and a way to stop reading it
// that still lets an answer be sent ("close": the connection ends after the answer) or sends none ("drop").
export function hookRequestOf(req: Request, res: Response): HookRequest {
  return {
    headers: req.headers,
    contentLength: lengthOf(req.headers["content-length"]),
    // Not destroyed when the reading stops early: the answer still goes out on its connection.
    body: req.iterator({ destroyOnReturn: false }),
    address: req.socket.remoteAddress ?? "unknown",
    route: `${req.method} ${routedPath(req.path)}`.slice(0, 200),
    stop(how) {
      if (how === "close") res.setHeader("Connection", "close");
      else req.socket.destroy();
    },
  };
}

export interface BodyReading {
  // The body, when it is no larger than the source takes (null: it was larger -- only its digest and size are known).
  kept: Buffer | null;
  bytes: number;
  // SHA-256 of every byte, hex.
  digest: string;
  // HMAC-SHA256 of `prefix` and every byte, by each secret in turn, hex.
  macs: string[];
}

export const tooLarge = (ceiling: number = AUTOMATION_LIMITS.bodyCeilingBytes): ApiError =>
  new ApiError(HttpStatus.PAYLOAD_TOO_LARGE, "payload_too_large", `An event is at most ${ceiling} bytes.`);

export interface BodyRules {
  keep: number;
  secrets: readonly string[];
  prefix: string;
  // A test's own (production's are READ_DEADLINE_MS and AUTOMATION_LIMITS.bodyCeilingBytes).
  deadlineMs?: number;
  ceiling?: number;
}

export async function readBody(req: HookRequest, o: BodyRules): Promise<BodyReading> {
  const ceiling = o.ceiling ?? AUTOMATION_LIMITS.bodyCeilingBytes;
  const digest = createHash("sha256");
  const macs: Hmac[] = o.secrets.map((k) => createHmac("sha256", k).update(o.prefix));
  const chunks: Buffer[] = [];
  let bytes = 0;
  let keeping = true;
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    req.stop("drop");
  }, o.deadlineMs ?? READ_DEADLINE_MS);
  try {
    for await (const piece of req.body) {
      const chunk = typeof piece === "string" ? Buffer.from(piece) : piece;
      bytes += chunk.length;
      if (bytes > ceiling) {
        req.stop("close");
        throw tooLarge(ceiling);
      }
      digest.update(chunk);
      for (const m of macs) m.update(chunk);
      if (keeping && bytes > o.keep) {
        keeping = false;
        chunks.length = 0;
      }
      if (keeping) chunks.push(chunk);
    }
    // Dropped as its last bytes came in: nobody is left to answer, and it is not kept (its sender will send it again).
    if (late) throw new Error("late");
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (late) throw new ApiError(HttpStatus.REQUEST_TIMEOUT, "hook_timeout", "The event's body did not arrive whole in time.");
    throw new ApiError(HttpStatus.BAD_REQUEST, "body_incomplete", "The event's body did not arrive whole.");
  } finally {
    clearTimeout(timer);
  }
  return { kept: keeping ? Buffer.concat(chunks) : null, bytes, digest: digest.digest("hex"), macs: macs.map((m) => m.digest("hex")) };
}
