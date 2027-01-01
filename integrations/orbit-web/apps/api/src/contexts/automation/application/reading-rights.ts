// WORK GOES TO SOMEBODY WHO MAY READ WHAT IT IS ABOUT. What a mailbox's folder receives (0.8.2) and what is written in a Teams
// conversation (0.9.0) are a person's own: an event says who and when, and never what, so whoever a rule gives the work to
// has to be let read the rest. Each kind's own context says who is. Asked when a rule is written and simulated, when an
// event would start work, and when an approval of that is carried out.
import { Inject, Injectable } from "@nestjs/common";
import type { EventSourceKind, MissionTarget } from "@orbit-web/contracts";
import { EMAIL_SOURCES, mailboxGap, type EmailSources } from "./email-sources.port.js";
import { TEAMS_SOURCES, type TeamsSources } from "./teams-sources.port.js";

export interface ReadingGap {
  code: string;
  // As a clause.
  words: string;
  // What it is that would start the work.
  what: "mail" | "messages";
}

@Injectable()
export class ReadingRights {
  constructor(
    @Inject(EMAIL_SOURCES) private readonly mail: EmailSources,
    @Inject(TEAMS_SOURCES) private readonly teams: TeamsSources,
  ) {}

  // Null: they may, or there is nothing of anybody's to read.
  async gap(orbitId: string, source: { id: string; kind: EventSourceKind }, target: MissionTarget): Promise<ReadingGap | null> {
    if (source.kind !== "email" && source.kind !== "microsoft_teams") return null;
    const [what, gap] = source.kind === "email" ? (["mail", await mailboxGap(this.mail, orbitId, source.id, target)] as const) : (["messages", await this.teams.gap(orbitId, source.id, target)] as const);
    return gap === null ? null : { ...gap, what };
  }

  // Why one employee may not read what a source hears of, as a clause that names them (null: they may, or there is nothing
  // of anybody's to read).
  async unread(orbitId: string, source: { id: string; kind: EventSourceKind }, e: { id: string; name: string }): Promise<string | null> {
    if (source.kind === "microsoft_teams") return (await this.teams.gap(orbitId, source.id, { kind: "employee", employeeId: e.id }))?.words ?? null;
    const w = source.kind === "email" ? await this.mail.standing(orbitId, source.id, e.id) : undefined;
    if (w === undefined || w?.granted === true) return null;
    return w === null ? "the event source watches no mailbox folder" : `${e.name} may not read ${JSON.stringify(w.folderName)} of ${w.mailbox} (a person lets them, on their Access page)`;
  }
}
