// A provider's transport that answers each request in turn, and keeps what was asked: what the APIs over GitHub and Azure
// DevOps make of an answer is tested on answers of the shape the providers' published types give them.
import assert from "node:assert/strict";
import type { AzTransport } from "../infra/providers/az.transport.js";
import type { GhTransport } from "../infra/providers/gh.transport.js";
import { ProviderError, type ProviderAnswer, type ProviderRequest } from "../infra/providers/transport.js";

export type Json = Record<string, unknown>;
export const without = (v: Json, key: string): Json => Object.fromEntries(Object.entries(v).filter(([k]) => k !== key));

export class ScriptedTransport {
  readonly asked: ProviderRequest[] = [];

  constructor(private readonly answers: (Partial<ProviderAnswer> | ProviderError)[]) {}

  send(_profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    this.asked.push(request);
    const next = this.answers.shift();
    if (next === undefined) return Promise.reject(new Error(`nothing is scripted for ${request.target}`));
    return next instanceof ProviderError ? Promise.reject(next) : Promise.resolve({ status: 200, headers: new Map(), body: null, retryAfterMs: null, ...next });
  }

  get github(): GhTransport {
    return this as unknown as GhTransport;
  }

  get azure(): AzTransport {
    return this as unknown as AzTransport;
  }

  // Every answer was asked for, and each target is what was asked, in turn.
  askedFor(targets: readonly string[]): void {
    assert.deepEqual([this.asked.map((r) => r.target), this.answers.length], [targets, 0]);
  }
}

export const problemOf = (work: Promise<unknown>): Promise<string> => work.then(() => "answered", (err: unknown) => (err instanceof ProviderError ? err.problem : String(err)));
