// WHERE A PERSON'S OWN SIGN-IN AT A PROVIDER IS KEPT (Orbit Today, ADR 0067): one private directory for each sign-in,
// <data.control>/provider-profiles/<account>/<profile>/, in the control plane -- where no chat, no employee's container
// and no sandbox is given anything. GitHub CLI or the Azure CLI keeps its session there and Orbit Web never opens it.
//
// A sign-in always begins in a NEW directory and takes a connection's place only once the provider has said who signed
// in; what it replaced is then deleted. A directory nobody's connection names (a sign-in cut short by a restart) is
// deleted at the next start, once it is too old to be one under way.
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../../config/config.js";
import { APP_CONFIG } from "../../core/tokens.js";

export const PROFILES_ROOM = "provider-profiles";

const names = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

@Injectable()
export class ProviderProfiles {
  private readonly root: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.root = join(config.data.control, PROFILES_ROOM);
  }

  dirOf(accountId: string, profile: string): string {
    if (!isWorkforceId(accountId) || !isWorkforceId(profile)) throw new Error("a sign-in's directory is named by two ids");
    return join(this.root, accountId, profile);
  }

  // A new, empty directory for a sign-in that is about to begin.
  create(accountId: string): { profile: string; dir: string } {
    const profile = randomUUID();
    const dir = this.dirOf(accountId, profile);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return { profile, dir };
  }

  // Forgets a sign-in: the CLI's session goes with its directory.
  remove(accountId: string, profile: string): void {
    rmSync(this.dirOf(accountId, profile), { recursive: true, force: true });
  }

  // Deletes every directory no connection names (`live`) that was last touched before `before`. Returns how many.
  sweep(live: ReadonlySet<string>, before: number): number {
    let removed = 0;
    for (const accountId of names(this.root).filter(isWorkforceId)) {
      for (const profile of names(join(this.root, accountId)).filter(isWorkforceId)) {
        if (live.has(profile) || statSync(join(this.root, accountId, profile)).mtimeMs >= before) continue;
        this.remove(accountId, profile);
        removed += 1;
      }
    }
    return removed;
  }
}
