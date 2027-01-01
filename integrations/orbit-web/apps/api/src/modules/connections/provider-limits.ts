// WHAT A PROVIDER SAID OF ITS LIMIT, REMEMBERED OF THE CONNECTION IT SAID IT OF (0.9.1, ADR 0069): that it has no more for now.
// Whoever runs something on a connection says here what that came to -- an employee's attempt, the CEO's answer, a chat, a
// question of Research. Nothing a person asked for is held by it: it starts, and is told what the provider says now. What
// employees begin by themselves waits until the limit is over (execution's admission, autonomy's turns).
//
// A run that was given what it asked for ends what was remembered before it began.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { limitMet, overAt, type RunOnProvider } from "../../contexts/execution/domain/provider-limit.js";
import { ConnectionStore } from "../../infra/connections/stores.js";

@Injectable()
export class ProviderLimits {
  private readonly logger = new Logger("ProviderLimits");

  constructor(@Inject(ConnectionStore) private readonly connections: ConnectionStore) {}

  // (`connectionId` null: its account's default Claude Code connection, as whoever started it picked it. What cannot be kept
  // here costs the run nothing.)
  async ran(accountId: string, connectionId: string | null, r: RunOnProvider): Promise<void> {
    if (r.began === null) return;
    try {
      const id = connectionId ?? (await this.connections.defaultOf(accountId, "claude"))?.id;
      if (id === undefined) return;
      const now = Date.now();
      const met = limitMet(r, now);
      if (met !== null) await this.connections.limitMet(accountId, id, r.began, new Date(now).toISOString(), (times) => new Date(overAt(met, times, now)).toISOString());
      else if (r.answered) await this.connections.limitOver(accountId, id, r.began);
    } catch (err) {
      this.logger.warn(`What a provider said of its limit was not kept: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
