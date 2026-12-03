// THE ENTERPRISE API'S GATE (0.8.2): what the one global guard (auth.guard.ts) holds a request to an @ExternalApi route
// to, after the principal is resolved -- in this order:
//
//   1. the Enterprise API is offered here               not in a trial, nor with ORBIT_WEB_ENTERPRISE_API=0 (404)
//   2. a live key of an active service account          (401, with WWW-Authenticate) -- and an address that keeps
//                                                        failing waits (429): each minute's first failure of an address
//                                                        is recorded, never each one
//   3. the route's scope (one of them, when it takes     (403, recorded; a route that names no scope is refused to
//      several), held by the key's grant                 every key -- it fails closed)
//   4. the key's rate, then its account's                (429, with Retry-After)
//
// An event source's webhook (@Hook, /api/v1/hooks/...) is held to 1 alone here: its signature, its rates and an address's
// failures are its route's (contexts/automation/application/hook-intake.service.ts).
//
// A refusal never says which part of a key failed (revoked, expired, disabled, a wrong secret, an account that is not
// active): one answer for all.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type { EnterpriseScope } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ApiError } from "../../common/errors.js";
import type { AppConfig } from "../../config/config.js";
import { APP_CONFIG } from "../../core/tokens.js";
import { SYSTEM_ACCOUNT_ID } from "../../infra/accounts/stores.js";
import { ApiRateStore, type RateAnswer } from "../../infra/enterprise/api-keys.js";
import { routedPath } from "../../infra/security/guards.js";
import { AuthHooks } from "./auth-hooks.js";
import { contextOf } from "./principal.js";
import type { Resolution } from "./principals.js";

const MINUTE_MS = 60_000;

const routeOf = (req: Request): string => `${req.method} ${routedPath(req.path)}`.slice(0, 200);
const isChange = (req: Request): boolean => !["GET", "HEAD", "OPTIONS"].includes(req.method);
const unmapped = (address: string): string => (address.startsWith("::ffff:") ? address.slice(7) : address);

@Injectable()
export class ExternalGate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(ApiRateStore) private readonly rates: ApiRateStore,
    @Inject(AuthHooks) private readonly hooks: AuthHooks,
  ) {}

  // `scopes`: what the route declared (@ExternalApi), one of which the grant must hold -- null for any live key, undefined
  // when it declared nothing.
  async admit(req: Request, res: Response, resolved: Resolution, scopes: readonly EnterpriseScope[] | null | undefined): Promise<true> {
    if (!this.config.enterpriseApi.enabled) throw new ApiError(HttpStatus.NOT_FOUND, "enterprise_api_off", "This Orbit Web does not offer the Enterprise API.");
    const p = resolved.presented;
    if (resolved.apiKey !== "presented" || p === null) return this.unauthenticated(req, res, resolved);
    if (scopes === undefined || (scopes !== null && !scopes.some((s) => p.scopes.includes(s)))) {
      await this.hooks.refused(contextOf(resolved.principal), { kind: "authz", route: routeOf(req), cause: "scope_missing", change: isChange(req) });
      throw new ApiError(HttpStatus.FORBIDDEN, "scope_missing", `This key's grant does not hold ${scopes === undefined || scopes === null || scopes.length === 0 ? "what this route needs" : scopes.join(" or ")}.`);
    }
    const now = new Date().toISOString();
    this.within(res, await this.rates.count(p.accountId, `key:${p.credentialId}`, now, { limit: this.config.enterpriseApi.perKeyPerMinute, windowMs: MINUTE_MS }));
    this.within(res, await this.rates.count(p.accountId, "account", now, { limit: this.config.enterpriseApi.perAccountPerMinute, windowMs: MINUTE_MS }));
    return true;
  }

  // An event source's webhook (@Hook): no key -- its route checks its source's signature as it reads the body. Offered
  // where the Enterprise API is, and nowhere else.
  admitHook(): true {
    if (!this.config.enterpriseApi.enabled) throw new ApiError(HttpStatus.NOT_FOUND, "enterprise_api_off", "This Orbit Web does not offer the Enterprise API.");
    return true;
  }

  // No key, or not a live one: counted against the address it came from.
  private async unauthenticated(req: Request, res: Response, resolved: Resolution): Promise<never> {
    const why = resolved.apiKey === "invalid" ? "api_key_invalid" : "api_key_required";
    const address = unmapped(req.socket.remoteAddress ?? "unknown").slice(0, 64);
    const answer = await this.rates.count(SYSTEM_ACCOUNT_ID, `failed:${address}`, new Date().toISOString(), { limit: this.config.enterpriseApi.failuresPerMinute, windowMs: MINUTE_MS });
    if (answer.count === 1) await this.hooks.refused(contextOf(resolved.principal), { kind: "authz", route: routeOf(req), cause: why, change: isChange(req) });
    this.within(res, answer);
    res.setHeader("WWW-Authenticate", 'Bearer realm="orbit-web"');
    throw new ApiError(HttpStatus.UNAUTHORIZED, why, why === "api_key_invalid" ? "That is not a live key of an active service account." : "Send Authorization: Bearer <key>, with a key of one of the account's service accounts.");
  }

  private within(res: Response, answer: RateAnswer): void {
    if (answer.allowed) return;
    res.setHeader("Retry-After", String(answer.retryAfterSeconds));
    throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, "rate_limited", `Too many requests: try again in ${answer.retryAfterSeconds} s.`);
  }
}
