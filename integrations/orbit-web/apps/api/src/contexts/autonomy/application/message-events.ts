// A MAILBOX'S FOLDER AND A TEAMS CONVERSATION, AS SOMETHING A RESPONSIBILITY WATCHES (0.9.1, ADR 0069). What arrives there is a
// person's own. That a source listens there lets nobody read it: its employee has to be let read that very folder or that
// very conversation, by a person, and whether it is now is asked every time -- when it is switched on, at every look, and
// before every piece of work. Nobody else's is looked at, and never a word of what was written is kept here.
import { Inject, Injectable } from "@nestjs/common";
import { EMAIL_SOURCES, type EmailSources } from "../../automation/application/email-sources.port.js";
import { ReadingRights } from "../../automation/application/reading-rights.js";
import { TEAMS_SOURCES, type TeamsSources } from "../../automation/application/teams-sources.port.js";
import { IncomingEventRepository } from "../../automation/infrastructure/events.repository.js";
import type { Now } from "../domain/evaluation.js";
import type { ToDo } from "../domain/gathering.js";
import { ofMail, ofTurn } from "../domain/message-findings.js";
import type { Found } from "../domain/occurrence.js";
import { EVENTS, nothingBecomesSo, SINCE_THE_LAST, type EventReader, type OfAutomation, type SourceNamed } from "./event-sources.js";
import { readTo, type Between, type Read, type Watch } from "./work-sources.js";

// What is wrong with how it is heard: nothing is; or what came lately may not be known yet; or it is known later than it
// could be.
type Trouble = { words: string; means: "nothing" | "not_all" | "later" } | null;

const sentence = (clause: string): string => `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`.slice(0, 300);

@Injectable()
export class MessageEvents implements EventReader {
  readonly kinds = ["email", "microsoft_teams"] as const;

  constructor(
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
    @Inject(ReadingRights) private readonly rights: ReadingRights,
    @Inject(EMAIL_SOURCES) private readonly mail: EmailSources,
    @Inject(TEAMS_SOURCES) private readonly teams: TeamsSources,
  ) {}

  async happened(w: Watch, source: SourceNamed, _s: OfAutomation, b: Between): Promise<Read<Found>> {
    const read = await this.taken(w, source, b, EVENTS, ["nothing"]);
    return "failing" in read ? read : { ...read.to, found: read.found.map((f) => (w.replay === true ? { ...f.found, toldAt: f.at } : f.found)), missing: read.missing };
  }
  standing(_w: Watch, _source: SourceNamed, _s: OfAutomation, b: Between): Promise<Read<Found>> {
    return nothingBecomesSo(b);
  }
  async gathered(w: Watch, source: SourceNamed, _s: OfAutomation, b: Between): Promise<Read<ToDo>> {
    const read = await this.taken(w, source, b, SINCE_THE_LAST, ["nothing", "not_all"]);
    return "failing" in read ? read : { ...read.to, found: read.found.map(({ found: { correlationId: _c, ...item }, at }) => ({ item, newsAt: at })), missing: read.missing };
  }
  async now(w: Watch, source: SourceNamed): Promise<Now> {
    const unread = await this.rights.unread(w.orbitId, source, w.e);
    return unread === null ? { so: true } : { barred: sentence(unread) };
  }

  // `grave`: what has to be right for an answer to be one.
  private async taken(w: Watch, source: SourceNamed, b: Between, page: number, grave: readonly NonNullable<Trouble>["means"][]): Promise<{ found: { found: Found; at: string }[]; to: ReturnType<typeof readTo>; missing: string | null } | { failing: string }> {
    const unread = await this.rights.unread(w.orbitId, source, w.e);
    if (unread !== null) return { failing: sentence(unread) };
    const trouble = source.kind === "email" ? await this.ofMailbox(w.orbitId, source) : await this.ofConversation(w.orbitId, source);
    if (trouble !== null && grave.includes(trouble.means)) return { failing: trouble.words };
    const taken = await this.events.heard(w.orbitId, source.id, b.from, b.until, page);
    const of = source.kind === "email" ? ofMail : ofTurn;
    return { found: taken.map((e) => ({ found: of(e, source), at: e.receivedAt })), to: readTo(taken.map((e) => e.receivedAt), page, b), missing: trouble?.words ?? null };
  }

  private async ofMailbox(orbitId: string, source: SourceNamed): Promise<Trouble> {
    const v = (await this.mail.describe(orbitId, [source.id])).get(source.id);
    if (v === undefined || v.connectionState === "disconnected") return { words: `The mailbox of ${source.name} is not connected any more.`, means: "nothing" };
    if (v.connectionState !== "connected") return { words: `Nobody is signed in to ${v.mailbox} now: what arrives there is not read.`, means: "nothing" };
    if (v.failures > 0) return { words: `${v.mailbox} could not be read the last ${v.failures === 1 ? "time" : `${v.failures} times`}: what arrived since is not known yet.`, means: "not_all" };
    return v.lastSyncedAt === null ? { words: `${v.mailbox} was not read yet.`, means: "not_all" } : null;
  }

  private async ofConversation(orbitId: string, source: SourceNamed): Promise<Trouble> {
    const v = (await this.teams.describe(orbitId, [source.id])).get(source.id);
    if (v === undefined || v.connectionState === "ended") return { words: `The Teams account of ${source.name} is not connected any more.`, means: "nothing" };
    if (v.connectionState !== "connected") return { words: `Nobody is signed in to ${v.account} now: what is written there is not read.`, means: "nothing" };
    if (v.hearing.state === "off") return { words: `Reading ${v.account} is paused: what is written there is not read.`, means: "nothing" };
    if (v.lastError !== null) return { words: `${v.name} could not be read the last time: what was written since is not known yet.`.slice(0, 300), means: "not_all" };
    return v.hearing.state === "told" ? null : { words: `Microsoft does not tell Orbit Web at once what is written in ${v.account}: it is looked there once a day.`, means: "later" };
  }
}
