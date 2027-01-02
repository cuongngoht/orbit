// WHETHER WHOEVER CHECKS A RESULT MAY READ WHAT IT RESTS ON (0.9.1, ADR 0069). What work finds where it may read is in its result, so
// whoever is given that to check is somebody who may read there, too: nobody gets to read a mailbox by being asked what they think
// of what was found in it. It is asked when they are named, and each time again before they are given anything.
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import type { AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { EffectiveAccessService, readable, writable } from "../../../modules/employee-access/effective-access.service.js";
import { ReadingRights } from "../../automation/application/reading-rights.js";
import { EventSourceRepository } from "../../automation/infrastructure/sources.repository.js";
import { readsOf } from "../domain/checking.js";
import type { Held, Surroundings } from "../domain/fitness.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { NOTHING_HELD } from "./employee-policy.js";

type Access = AccessMap["repositories"][number]["access"];
const held = (id: string, name: string, access: Access): Held => ({ id, name, reads: readable(access), writes: writable(access) });

// Everything of each kind the company has, as somebody holds it.
export const heldOf = (m: AccessMap): Surroundings["held"] => ({
  repositories: m.repositories.map((r) => ({ ...held(r.entry.id, r.entry.fullName, r.access), source: r.entry.source })),
  mcpServers: m.mcpServers.map((x) => held(x.server.id, x.server.name, x.access)),
  databases: (m.databases ?? []).map((x) => held(x.database.id, x.database.name, x.access)),
  mailboxes: m.mailboxes.map((x) => held(x.connection.id, x.connection.mailbox, x.access)),
  teamsAccounts: m.teams.map((x) => held(x.connection.id, x.connection.account, x.access)),
});

@Injectable()
export class Reviewers {
  constructor(
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(ReadingRights) private readonly rights: ReadingRights,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
  ) {}

  // What of it they may not read, each by its name (none: they may read all of it). What is not the company's any more is nobody's
  // to read, and is its responsibility's own to say.
  async unread(orbitId: string, e: { id: string; name: string }, d: Pick<ResponsibilityDocument, "sources" | "resources">): Promise<string[]> {
    const { eventSources, today, ...of } = readsOf(d);
    const [map, heard, profile] = await Promise.all([
      this.access.ofEmployee(orbitId, e.id), this.sources.named(orbitId, eventSources), today ? this.profiles.get(orbitId, e.id) : null,
    ]);
    const has = heldOf(map?.map ?? NOTHING_HELD);
    const kinds = Object.keys(of) as (keyof typeof of)[];
    const unheard = await Promise.all(heard.map(async (s) => ((await this.rights.unread(orbitId, s, e)) === null ? [] : [s.name])));
    return [...new Set([
      ...kinds.flatMap((k) => has[k].filter((x) => of[k].includes(x.id) && !x.reads).map((x) => x.name)),
      ...unheard.flat(),
      ...(today && profile?.settings.readsToday !== true ? ["your Orbit Today"] : []),
    ])];
  }
}
