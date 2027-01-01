// ROOM FOR WORK NOBODY GAVE (pure; 0.9.1, ADR 0069): every attempt of what an employee began by itself, whoever of the team
// makes it, and what an employee's AI is asked about something found. It is admitted by the same pass as everything else and
// by the same rules (admission.ts), after everything else; and since nobody waits for it, these are asked of it beside them:
//
//   ITS SHARE     all of it together holds no more of its company's budget, and of this server, than what is left once the
//                 parts kept for people, for reviews and for the Software Factory are taken away. One alone may need more
//                 than that: it may have it while nothing else of the kind runs. What a person marked as critical leaves
//                 alone only what is kept for people. Its workspaces are held to the same share of the storage until what was
//                 done in them is settled, so results nobody looked at yet never fill the company's.
//   A PERSON      where anything is kept for people, an answer in CEO Chat still fits beside it: own work never takes the
//                 last place.
//   ITS AI        none of it starts on a connection that has as many runs already as its company lets it join, or whose
//                 provider said there is no more for now.
//   ITS MINUTES   no budget of minutes it spends from -- its employee's day, its department's, its company's -- is ever
//                 overspent: what runs may take all the time it was given, and what starts is given no more than that leaves.
//                 Where that is less than is worth starting with, it waits for the next day. (A whole day is always worth it.)
//
// Nothing of this is kept beside the runs themselves, so nothing has to be given back: a run that ended, however it did, holds
// nothing any more. One pass runs at a time (admission.service.ts), so no two ever spend the same.
import { RESOURCE_BOUNDS, type Amounts, type KeptFor } from "@orbit-web/contracts";
import type { AccountLimits, AccountState, Demand, HostRoom, HostState } from "./admission.js";

// What own work holds now: of one company, or of everybody on this server. (`storageMiB`: what its workspaces may fill, that
// of results which wait to be accepted too.)
export interface OwnHeld extends Amounts {
  running: number;
  storageMiB: number;
}

// A budget of minutes: all there is of it in a day, what is left, and what is said where that is too little.
export interface MinutesLeft {
  most: number;
  left: number;
  words: string;
}

// An AI connection: how many runs it has now, whoever's; how many it may have for own work to join them (null: any); and what
// is said while its provider has no more (null: it has).
export interface ConnectionLoad {
  running: number;
  most: number | null;
  limited: string | null;
}

export interface OwnTerms {
  kept: Record<KeptFor, number>;
  held: OwnHeld;
  // What an answer to a person takes.
  answer: Amounts;
  connections: Map<string, ConnectionLoad>;
  budgets: Map<string, MinutesLeft>;
}

// What a run is, as own work: how long it may take and the least it is worth starting with, in minutes; and which budgets of
// minutes it spends from.
export interface OwnRun {
  minutes: number;
  least: number;
  critical: boolean;
  from: readonly string[];
}

export interface OwnCandidate {
  demand: Demand;
  connectionId: string | null;
  own: OwnRun;
}

// The least time worth starting with, of a run that may take so many minutes: a quarter of them, and never less than an attempt
// may be given at all.
export const leastMinutes = (minutes: number): number => Math.min(minutes, Math.max(RESOURCE_BOUNDS.timeoutMinutes.min, Math.ceil(minutes / 4)));

const vcpu = (m: number): string => `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 2)} vCPU`;
const NOTHING: Amounts = { cpuMillis: 0, memoryMiB: 0 };

// What is left of an amount once these percent of it are kept.
export const leftOf = (amount: number, kept: number): number => Math.floor((amount * (100 - kept)) / 100);
// Percent left alone: by all own work, and by what a person marked as critical.
export const keptFrom = (kept: Record<KeptFor, number>, critical = false): number => (critical ? kept.people : kept.people + kept.reviews + kept.factory);

// What an attempt that is given the most there is for it is measured against: an amount less what is kept of it -- and never less
// than the least an attempt can be given at all, where there is that much.
export const lessKept = (all: Amounts, kept: number, least: Amounts): Amounts => ({
  cpuMillis: Math.min(all.cpuMillis, Math.max(leftOf(all.cpuMillis, kept), least.cpuMillis)),
  memoryMiB: Math.min(all.memoryMiB, Math.max(leftOf(all.memoryMiB, kept), least.memoryMiB)),
});

// What several companies' own work holds together.
export const together = (all: Iterable<OwnHeld>): OwnHeld =>
  [...all].reduce<OwnHeld>((t, h) => ({ cpuMillis: t.cpuMillis + h.cpuMillis, memoryMiB: t.memoryMiB + h.memoryMiB, running: t.running + h.running, storageMiB: t.storageMiB + h.storageMiB }), { cpuMillis: 0, memoryMiB: 0, running: 0, storageMiB: 0 });

// The most a company's own work may hold together.
export function ownShare(a: AccountLimits, kept: number): OwnHeld {
  return { cpuMillis: leftOf(a.cpuMillis, kept), memoryMiB: leftOf(a.memoryMiB, kept), running: Math.max(1, leftOf(a.maxConcurrent, kept)), storageMiB: leftOf(a.storageMiB, kept) };
}

const answerOf = (t: Pick<OwnTerms, "kept" | "answer">): Amounts => (t.kept.people > 0 ? t.answer : NOTHING);

// Whether a run of own work could EVER start beside what is kept for a person, as the budget and the server are configured:
// null when it could, else why not. (What no work of this size could ever have is said before this is asked.)
export function neverOwn(d: Demand, a: AccountLimits, h: HostRoom, t: Pick<OwnTerms, "kept" | "answer">): { code: string; reason: string } | null {
  const answer = answerOf(t);
  const [cpu, memory] = [Math.min(a.cpuMillis, h.usableCpu), Math.min(a.memoryMiB, h.usableMemory)];
  const why = "What employees begin by themselves always leaves room for an answer to you";
  if (answer.cpuMillis === 0) return null;
  if (a.maxConcurrent < 2) return { code: "own_last_place", reason: `${why}, and the account's budget lets one run at a time.` };
  if (d.cpuMillis + answer.cpuMillis > cpu) return { code: "own_last_cpu", reason: `${why} (${vcpu(answer.cpuMillis)}): this needs ${vcpu(d.cpuMillis)} beside it, and there are ${vcpu(cpu)}.` };
  if (d.memoryMiB + answer.memoryMiB > memory) return { code: "own_last_memory", reason: `${why} (${answer.memoryMiB} MiB of memory): this needs ${d.memoryMiB} MiB beside it, and there are ${memory} MiB.` };
  return null;
}

export interface OwnWait {
  code: string;
  reason: string;
  // It is short of what all own work may have together: what of that is freed may be held for it.
  ofShare?: boolean;
}

// Why a run of own work that fits otherwise waits all the same -- or how many minutes it may take at most.
export function ownRoom(c: OwnCandidate, a: AccountState, h: HostState, t: OwnTerms): { waits: OwnWait } | { minutes: number } {
  const ai = c.connectionId === null ? undefined : t.connections.get(c.connectionId);
  if (ai?.limited !== null && ai?.limited !== undefined) return { waits: { code: "connection_limited", reason: ai.limited } };
  if (ai !== undefined && ai.most !== null && ai.running >= ai.most) return { waits: { code: "connection_busy", reason: `Its AI connection has ${ai.running} run${ai.running === 1 ? "" : "s"} already, and what employees begin by themselves joins fewer than ${ai.most}.` } };
  const lacks = ofShare(c, a, h, t) ?? besideAnswer(c, a, h, t);
  if (lacks !== null) return { waits: lacks };
  const { minutes, least, from } = c.own;
  const budgets = from.flatMap((id) => t.budgets.get(id) ?? []);
  const spent = budgets.find((b) => Math.floor(b.left) < Math.min(least, minutes, b.most));
  return spent !== undefined ? { waits: { code: "own_minutes", reason: spent.words } } : { minutes: Math.min(minutes, ...budgets.map((b) => Math.floor(b.left))) };
}

function ofShare({ demand, own }: OwnCandidate, a: AccountState, h: HostState, t: OwnTerms): OwnWait | null {
  const kept = keptFrom(t.kept, own.critical);
  const most = ownShare(a, kept);
  const wait = (reason: string): OwnWait => ({ code: "own_share", ofShare: true, reason });
  if (t.held.running > 0) {
    if (t.held.running + 1 > most.running) return wait(`${t.held.running === 1 ? "1 run of what your employees began by themselves goes on" : `${t.held.running} runs of what your employees began by themselves go on`}, as many as may at once.`);
    if (t.held.cpuMillis + demand.cpuMillis > most.cpuMillis) return wait(`What your employees began by themselves holds ${vcpu(t.held.cpuMillis)} of the ${vcpu(most.cpuMillis)} it may have together: this needs ${vcpu(demand.cpuMillis)}.`);
    if (t.held.memoryMiB + demand.memoryMiB > most.memoryMiB) return wait(`What your employees began by themselves holds ${t.held.memoryMiB} of the ${most.memoryMiB} MiB of memory it may have together: this needs ${demand.memoryMiB} MiB.`);
  }
  // (What is short of storage is waited for by itself: a workspace is freed by a person who settles a result, not by a run that
  // ends, so nothing that runs is held back for it.)
  if (demand.scratchMiB > 0 && t.held.storageMiB > 0 && t.held.storageMiB + demand.scratchMiB > most.storageMiB) {
    return { code: "own_storage", reason: `The workspaces of what your employees began by themselves hold ${t.held.storageMiB} of the ${most.storageMiB} MiB they may have together: this needs ${demand.scratchMiB} MiB. One is free again once what was done in it is accepted or called off.` };
  }
  const { own: there } = h;
  if (there === undefined || there.running === 0) return null;
  const full = there.cpuMillis + demand.cpuMillis > leftOf(h.usableCpu, kept) || there.memoryMiB + demand.memoryMiB > leftOf(h.usableMemory, kept);
  return full ? wait("What employees began by themselves holds as much of this server as it may have together.") : null;
}

function besideAnswer({ demand }: OwnCandidate, a: AccountState, h: HostState, t: OwnTerms): OwnWait | null {
  const answer = answerOf(t);
  if (answer.cpuMillis === 0) return null;
  const fits = a.running + 2 <= a.maxConcurrent
    && Math.max(a.reservedCpu - a.cpuMillis, h.reservedCpu - h.usableCpu) + demand.cpuMillis + answer.cpuMillis <= 0
    && Math.max(a.reservedMemory - a.memoryMiB, h.reservedMemory - h.usableMemory) + demand.memoryMiB + answer.memoryMiB <= 0;
  return fits ? null : { code: "own_last_room", reason: "It would take the last room there is, and that is kept for an answer to you: it starts once more is free." };
}

// It starts: what it holds from now on.
export function takeOwn(c: OwnCandidate, h: HostState, t: OwnTerms, minutes: number): void {
  for (const held of [t.held, ...(h.own === undefined ? [] : [h.own])]) {
    held.cpuMillis += c.demand.cpuMillis;
    held.memoryMiB += c.demand.memoryMiB;
    held.storageMiB += c.demand.scratchMiB;
    held.running += 1;
  }
  for (const id of c.own.from) {
    const b = t.budgets.get(id);
    if (b !== undefined) b.left -= minutes;
  }
}
