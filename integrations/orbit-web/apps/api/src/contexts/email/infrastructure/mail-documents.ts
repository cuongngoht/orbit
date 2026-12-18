// THE TEXT OF WHAT A MAIL CARRIES (0.8.2): a message's HTML text, and a document attached to it, read the way research
// reads a source -- parsed in a worker thread of its own, bounded in time and memory, nothing in it run or fetched (no
// script, no image, no tracking pixel, no link) -- and at most two at once in this process, so that no employee's large
// attachment, nor many at once, holds up the server. A mail's HTML is read whole: every part of it is part of what it
// says. Nothing read is kept.
import { Injectable } from "@nestjs/common";
import type { ResearchMediaType } from "@orbit-web/contracts";
import { extractInWorker } from "../../../modules/research/ingestion/worker.js";

export type MailDocument = { ok: true; text: string; pages: number | null } | { ok: false; reason: string };

// Documents read at once, documents that may wait for their turn (one more is refused), and how long one may take.
export const DOCUMENTS_AT_ONCE = 2;
const WAITING = 16;
const TIMEOUT_MS = 30_000;

@Injectable()
export class MailDocuments {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  html(html: string): Promise<MailDocument> {
    return this.read("html", Buffer.from(html, "utf8"));
  }

  async read(mediaType: ResearchMediaType, bytes: Buffer): Promise<MailDocument> {
    if (this.running >= DOCUMENTS_AT_ONCE && this.waiting.length >= WAITING) return { ok: false, reason: "Orbit Web is reading many documents at once: try again in a moment." };
    await this.turn();
    try {
      const read = await extractInWorker(mediaType, bytes, TIMEOUT_MS, { whole: true });
      // A document's text is its chunks' text, a blank line between them (chunker.ts).
      return read.ok ? { ok: true, text: read.processed.chunks.map((c) => c.text).join("\n\n"), pages: read.processed.pages } : { ok: false, reason: read.reason };
    } finally {
      this.done();
    }
  }

  // How many are being read now, and how many wait.
  load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  private turn(): Promise<void> {
    if (this.running < DOCUMENTS_AT_ONCE) {
      this.running += 1;
      return Promise.resolve();
    }
    // The turn is handed over by the read that ends (its place among the running ones passes on).
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private done(): void {
    const next = this.waiting.shift();
    if (next !== undefined) next();
    else this.running -= 1;
  }
}
