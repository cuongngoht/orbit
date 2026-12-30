// WHAT IS DONE FOR A REVIEW THAT ASKS ITS REPOSITORY'S SERVER FOR SOMETHING: two durable jobs, so it outlives the server that
// began it and is done once -- fetching a change and laying it out (review-snapshots.ts), and looking once more at what a
// draft is about (review-checks.ts). Git works for few of them at once: a rule that finds many reviews waiting takes no room
// from everything else a server does.
import { Injectable } from "@nestjs/common";
import type { JobOutcome, JobQueue } from "../../shared/infrastructure/jobs.js";

export const PREPARE_JOB = "pull_review.prepare";
export const CHECK_JOB = "pull_review.check";

export const askSnapshot = (jobs: JobQueue, orbitId: string, reviewId: string): Promise<unknown> => jobs.enqueue(orbitId, PREPARE_JOB, reviewId, { reviewId });
// `key`: what it is asked for with -- asked for again with the same, it is the same look.
export const askCheck = (jobs: JobQueue, orbitId: string, reviewId: string, key: string): Promise<unknown> => jobs.enqueue(orbitId, CHECK_JOB, `${reviewId}:${key}`, { reviewId });

const AT_ONCE = 2;
// How many wait for a place inside the server, so one that is left is taken at once. Each holds one of the places the server
// has for jobs of any kind: there are few.
const IN_LINE = 2;
const NO_ROOM_MS = 2_000;

@Injectable()
export class GitRoom {
  private taken = 0;
  private readonly line: (() => void)[] = [];

  // One that finds no room, and the line full, comes again in a moment -- not all of them at once: no try of its job is spent
  // on that.
  async within(work: () => Promise<void>): Promise<JobOutcome> {
    if (this.taken >= AT_ONCE && this.line.length >= IN_LINE) return { deferUntil: new Date(Date.now() + NO_ROOM_MS * (1 + Math.random())).toISOString() };
    if (this.taken < AT_ONCE) this.taken += 1;
    else await new Promise<void>((come) => this.line.push(come));
    try {
      await work();
    } finally {
      // Its place is the next one's.
      const next = this.line.shift();
      if (next === undefined) this.taken -= 1;
      else next();
    }
    return undefined;
  }
}
