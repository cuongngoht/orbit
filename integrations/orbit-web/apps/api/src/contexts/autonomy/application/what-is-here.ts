// WHAT A NAME COULD MEAN HERE (0.9.1, ADR 0069): everything of the company that a responsibility can name, as it is now -- its
// repositories and event sources, who works for it and in which department, and what else its work can use -- each with whether
// this employee may read it, by the company's one resolver of access. Somebody's words are looked up in it (domain/drafting.ts),
// and what an id is called is said from it. Nothing is written.
import { Inject, Injectable } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { EffectiveAccessService, readable } from "../../../modules/employee-access/effective-access.service.js";
import { ReadingRights } from "../../automation/application/reading-rights.js";
import { EventSourceRepository } from "../../automation/infrastructure/sources.repository.js";
import { ReadableConversations } from "../../teams/application/readable-conversations.js";
import type { ChatHere, HeldHere, Here } from "../domain/drafting.js";
import { cannotHave } from "../domain/profile.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { NOTHING_HELD } from "./employee-policy.js";

const heldFirst = <T extends { reads: boolean }>(of: T[]): T[] => [...of].sort((a, b) => Number(b.reads) - Number(a.reads));
const CHAT = "teams:chat:";

@Injectable()
export class WhatIsHere {
  constructor(
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(ReadingRights) private readonly rights: ReadingRights,
    @Inject(ReadableConversations) private readonly conversations: ReadableConversations,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async of(orbitId: string, e: EmployeeOfProfile): Promise<Here> {
    const [profile, zone, access, employees, departments, sources, chats] = await Promise.all([
      this.profiles.get(orbitId, e.id), this.profiles.accountZone(orbitId), this.access.ofEmployee(orbitId, e.id), this.profiles.employees(orbitId), this.profiles.departments(orbitId), this.sourcesOf(orbitId, e), this.chatsOf(orbitId, e.id),
    ]);
    const m = access?.map ?? NOTHING_HELD;
    const held = (id: string, name: string, x: Parameters<typeof readable>[0]): HeldHere => ({ id, name, reads: readable(x) });
    return {
      employee: { id: e.id, name: e.name, timezone: profile?.settings.timezone ?? zone },
      repositories: heldFirst(m.repositories.map(({ entry: r, access: x }) => ({ id: r.id, source: r.source, fullName: r.fullName, owner: r.owner, project: r.source === "azure" ? r.project : null, name: r.name, reads: readable(x) }))),
      sources,
      // (Whoever could check somebody's work: that it is its own is said where it stands in the way.)
      people: employees.filter((x) => cannotHave(x) === null).map(({ id, name }) => ({ id, name })),
      departments,
      mcpServers: heldFirst(m.mcpServers.map((x) => held(x.server.id, x.server.name, x.access))),
      databases: heldFirst((m.databases ?? []).map((x) => held(x.database.id, x.database.name, x.access))),
      mailboxes: heldFirst(m.mailboxes.map((x) => held(x.connection.id, x.connection.mailbox, x.access))),
      teamsAccounts: heldFirst(m.teams.map((x) => held(x.connection.id, x.connection.account, x.access))),
      chats,
    };
  }

  // The event sources that are not retired, by what they hear as well. (A mailbox and a conversation are somebody's own: who
  // reads what is in them is asked of whose they are.)
  private async sourcesOf(orbitId: string, e: EmployeeOfProfile): Promise<Here["sources"]> {
    const all = (await this.sources.list(orbitId, this.clock.now().toISOString())).filter((s) => s.kind !== "internal" && s.state !== "retired");
    return heldFirst(await Promise.all(all.map(async ({ id, name, kind, mailbox, conversation }) => ({
      id, name, kind, reads: (await this.rights.unread(orbitId, { id, kind }, e)) === null,
      also: mailbox !== null ? [mailbox.mailbox, mailbox.folderName] : conversation !== null ? [conversation.name] : [],
      connectionId: mailbox?.connectionId ?? conversation?.connectionId ?? null,
    }))));
  }

  // The chats it may propose messages to, each with an account that writes there -- one that can send, where there is any.
  private async chatsOf(orbitId: string, employeeId: string): Promise<ChatHere[]> {
    const grants = (await this.conversations.of(orbitId, employeeId)).filter((g) => g.propose).sort((a, b) => Number(b.canSend) - Number(a.canSend));
    const chats = grants.flatMap((g) => g.conversations.filter((c) => c.key.startsWith(CHAT)).map((c) => ({ id: c.key, name: c.name, accountId: g.connectionId })));
    return chats.filter((c, i) => chats.findIndex((x) => x.id === c.id) === i);
  }
}

// What each of these is called.
export const namesOf = (h: Here): Record<string, string> =>
  Object.fromEntries([...h.repositories.map((r) => [r.id, r.fullName]), ...[h.sources, h.people, h.departments, h.mcpServers, h.databases, h.mailboxes, h.teamsAccounts, h.chats].flatMap((of: { id: string; name: string }[]) => of.map((x) => [x.id, x.name]))]);
