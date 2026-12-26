// WHAT A CALL FROM OUTSIDE IS HELD TO, WHOEVER TAKES IT (0.8.2): how many of them one place may send in a minute, and how
// many that fail one address may. An address is counted under the installation, with the Enterprise API's own failures:
// what fails at one door is not tried for free at the next. A call that passes is never refused for its address's failures.
import { Inject, Injectable } from "@nestjs/common";
import type { ApiError } from "../../../common/errors.js";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { SYSTEM_ACCOUNT_ID } from "../../../infra/accounts/stores.js";
import { ApiRateStore, type RateAnswer } from "../../../infra/enterprise/api-keys.js";
import { AuthHooks } from "../../../modules/auth/auth-hooks.js";
import { contextOf } from "../../../modules/auth/principal.js";
import { limited } from "../../shared/domain.js";
import type { HookRequest } from "../infrastructure/hook-body.js";

const MINUTE_MS = 60_000;

const unmapped = (address: string): string => (address.startsWith("::ffff:") ? address.slice(7) : address);

@Injectable()
export class HookRefusals {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(ApiRateStore) private readonly rates: ApiRateStore,
    @Inject(AuthHooks) private readonly hooks: AuthHooks,
  ) {}

  // One more under this key of the account: refused (429) past its limit in a minute.
  async counted(accountId: string, key: string, perMinute: number, what: string, now: string): Promise<void> {
    within(await this.rates.count(accountId, key, now, { limit: perMinute, windowMs: MINUTE_MS }), what);
  }

  // A failure, counted against the address it came from: each minute's first is recorded, and one past the limit waits.
  async failed(req: HookRequest, refusal: ApiError): Promise<never> {
    const answer = await this.rates.count(SYSTEM_ACCOUNT_ID, `failed:${unmapped(req.address).slice(0, 64)}`, new Date().toISOString(), { limit: this.config.enterpriseApi.failuresPerMinute, windowMs: MINUTE_MS });
    if (answer.count === 1) await this.hooks.refused(contextOf({ kind: "anonymous", agentNetwork: false }), { kind: "authz", route: req.route, cause: `hook_${refusal.code}`, change: true });
    within(answer, "failed requests from this address");
    throw refusal;
  }
}

function within(answer: RateAnswer, what: string): void {
  if (!answer.allowed) throw limited("rate_limited", `Too many ${what}: try again in ${answer.retryAfterSeconds} s.`, answer.retryAfterSeconds);
}
