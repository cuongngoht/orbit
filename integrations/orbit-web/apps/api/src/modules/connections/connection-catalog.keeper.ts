// KEEPING CONNECTED CATALOGS CURRENT: when an image upgrade moves an installed AI CLI (e.g. Claude Code 2.1.328 ->
// 2.1.358) or when a provider adds models to an existing subscription server-side, already-connected accounts would
// otherwise keep serving the model list cached in PostgreSQL at their last sign-in until a person clicked Re-check.
// On boot and every hour thereafter, this keeper checks installed CLI versions against the last recorded ones and
// refreshes connected connections whose runtime upgraded, whose catalog is not from the account, or whose catalog is
// older than CATALOG_MAX_AGE_MS.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import type { RuntimeInstallation, RuntimeKind } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../core/clock.js";
import { ConnectionStore, InstallationStore, type ConnectionRecord } from "../../infra/connections/stores.js";
import { ConnectionsService } from "./connections.service.js";
import { ConnectionProbe } from "./probe.js";

const REFRESH_INTERVAL_MS = 60 * 60_000;
export const CATALOG_MAX_AGE_MS = 6 * 60 * 60_000;

const staleCatalog = (c: ConnectionRecord, nowMs: number): boolean => {
  if (c.catalog.source !== "account") return true;
  if (c.catalog.checkedAt === null) return true;
  const checkedMs = Date.parse(c.catalog.checkedAt);
  return !Number.isFinite(checkedMs) || nowMs - checkedMs >= CATALOG_MAX_AGE_MS;
};

@Injectable()
export class ConnectionCatalogKeeper implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("ConnectionCatalog");
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;
  private lastVersions: Map<RuntimeKind, string | null> | null = null;

  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ConnectionStore) private readonly connections: ConnectionStore,
    @Inject(InstallationStore) private readonly installations: InstallationStore,
    @Inject(ConnectionProbe) private readonly probe: ConnectionProbe,
    @Inject(ConnectionsService) private readonly service: ConnectionsService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.refreshDue(), REFRESH_INTERVAL_MS);
    this.timer.unref();
    void this.refreshDue();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.running;
  }

  // One sweep at a time; returns how many connected connections were probed.
  refreshDue(): Promise<number> {
    this.running ??= this.sweep()
      .catch((err: unknown) => {
        this.logger.warn(`catalog refresh sweep failed: ${err instanceof Error ? err.message : String(err)}`);
        return 0;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async sweep(): Promise<number> {
    const previous = this.lastVersions ?? new Map((await this.installations.all()).map((i) => [i.runtime, i.version]));
    const current = await this.probe.installations(0);
    const byRuntime = new Map<RuntimeKind, RuntimeInstallation>(current.map((i) => [i.runtime, i]));
    const upgraded = new Set<RuntimeKind>();
    for (const inst of current) {
      if (inst.state === "installed" && (!previous.has(inst.runtime) || previous.get(inst.runtime) !== inst.version)) upgraded.add(inst.runtime);
    }
    this.lastVersions = new Map(current.map((i) => [i.runtime, i.version]));
    const now = this.clock.now();
    const nowMs = now.getTime();
    const at = now.toISOString();
    const due = (await this.connections.listConnected()).filter((c) => upgraded.has(c.runtime) || staleCatalog(c, nowMs));
    let probed = 0;
    for (const c of due) {
      try {
        await this.service.refreshCatalog(c, byRuntime.get(c.runtime), at);
        probed += 1;
      } catch (err) {
        this.logger.warn(`catalog refresh for connection ${c.id} (${c.runtime}) failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return probed;
  }
}
