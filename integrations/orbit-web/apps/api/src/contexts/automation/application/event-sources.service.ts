// EVENT SOURCES (0.8.2, Automation › Event sources): where an account's events come from. Only a person changes them
// (`automation.configure`, whose ceiling is people). A webhook source's address takes events signed with a secret Orbit
// Web made for it -- shown once, kept sealed -- and a new secret may be made while the one it replaces still verifies for
// a while, so a sender is changed over without losing an event. An internal source takes one of Orbit Web's own facts
// of the account's own work. An email source takes the mail received in one folder of a mailbox the account connected,
// chosen when it is made (the email context keeps which, and reads it: EMAIL_SOURCES). A Teams source (0.9.0) listens to one
// conversation of a Teams account a person connected, chosen when it is made too (the Teams context keeps which, and reads
// it: TEAMS_SOURCES). Every change of what a source takes is a new revision that never changes; a source is paused (its
// events are recorded and start nothing) or retired (its address answers nothing, its folder or its conversation is no
// longer read for it), never deleted.
//
// Nothing here decides or starts work: what an event starts is its rules', under the account's grants and policy.
import { Inject, Injectable } from "@nestjs/common";
import {
  AUTOMATION_LIMITS,
  checkCreateEventSource,
  checkRotateSourceSecret,
  checkUpdateEventSource,
  INCOMING_EVENT_STATES,
  isWebhookKind,
  isWorkforceId,
  type EventSourceKind,
  type EventSourceRevisionView,
  type EventSourceSettings,
  type EventSourceView,
  type EventSourceWithSecret,
  type IncomingEventPage,
  type IncomingEventView,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { SecretBox } from "../../../infra/security/secret-box.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { IncomingEventRepository } from "../infrastructure/events.repository.js";
import { EMAIL_SOURCES, type EmailSources } from "./email-sources.port.js";
import { TEAMS_SOURCES, type TeamsSources } from "./teams-sources.port.js";
import { newSourceSecret, sourceSecretBinding } from "../infrastructure/source-secrets.js";
import { EventSourceRepository } from "../infrastructure/sources.repository.js";
import { idFilter, nextCursorOf, pageOf, stateFilter } from "../../shared/application/paging.js";

const SOURCE = "Event source";
const EVENT = "Event";
const HOUR_MS = 3_600_000;
const now = (): string => new Date().toISOString();
const sameSettings = (a: EventSourceSettings, b: EventSourceSettings): boolean => JSON.stringify(a) === JSON.stringify(b);
const NO_SECRET: Partial<Record<EventSourceKind, string>> = {
  internal: "An internal source takes Orbit Web's own facts: it has no secret.",
  email: "An email source's mail is read by Orbit Web, as its mailbox's own sign-in: it has no secret.",
  microsoft_teams: "A Teams source's conversation is read by Orbit Web, with its account's own sign-in: it has no secret.",
};
// What a source of somebody's own takes, that only a person of the account chooses.
const CHOSEN: Partial<Record<EventSourceKind, string>> = { email: "a mailbox folder a source watches", microsoft_teams: "a Teams conversation a source listens to" };

@Injectable()
export class EventSourcesService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(EMAIL_SOURCES) private readonly mail: EmailSources,
    @Inject(TEAMS_SOURCES) private readonly teams: TeamsSources,
  ) {}

  // ---- reading ------------------------------------------------------------------------------------------------------

  async list(orbitId: string): Promise<EventSourceView[]> {
    return this.described(orbitId, await this.sources.list(orbitId, now()));
  }

  async get(orbitId: string, id: string): Promise<EventSourceView> {
    const src = isWorkforceId(id) ? await this.sources.get(orbitId, id, now()) : null;
    if (src === null) throw missing(SOURCE);
    return (await this.described(orbitId, [src]))[0] as EventSourceView;
  }

  async revisions(orbitId: string, id: string): Promise<EventSourceRevisionView[]> {
    await this.get(orbitId, id);
    return this.sources.revisions(orbitId, id);
  }

  // The account's events, newest first, a page at a time -- of one source, or in one state. A list shows no event's
  // fields: they are read one event at a time.
  async eventPage(orbitId: string, q: { sourceId?: unknown; state?: unknown; cursor?: unknown; limit?: unknown }): Promise<IncomingEventPage> {
    const sourceId = idFilter(q.sourceId);
    const state = stateFilter(q.state, INCOMING_EVENT_STATES);
    const { limit, cursor } = pageOf(q);
    if (sourceId === false) return { items: [], nextCursor: null };
    const rows = await this.events.page(orbitId, { sourceId, state, cursor, limit: limit + 1 });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items, nextCursor: nextCursorOf(rows.length > limit, last === undefined ? undefined : { at: last.receivedAt, id: last.id }) };
  }

  async event(orbitId: string, id: string): Promise<IncomingEventView> {
    const e = isWorkforceId(id) ? await this.events.view(orbitId, id) : null;
    if (e === null) throw missing(EVENT);
    return e;
  }

  // ---- changing (a person's) -----------------------------------------------------------------------------------------

  // A new source, at revision 1 -- a webhook's with its secret, the one answer that holds it. An email source's folder is
  // held to what its mailbox's provider lists first (asked of the provider, so before the transaction), and watched
  // from there on: the source is made as of the moment its folder's sync was asked to start, so a mail received while
  // it is being made is its own. A Teams source's conversation likewise.
  async create(actor: Actor, body: unknown): Promise<EventSourceWithSecret> {
    const req = accepted(checkCreateEventSource(body));
    const orbitId = actor.command.orbitId;
    const chosen = CHOSEN[req.kind];
    if (chosen !== undefined && actor.owner === null) throw refused("person_only", `Only a person of the account chooses ${chosen}.`);
    const [mailbox, conversation] = [req.mailbox ?? null, req.conversation ?? null];
    const watch = mailbox === null ? null : await this.mail.prepare(orbitId, mailbox);
    const talk = conversation === null ? null : await this.teams.prepare(orbitId, conversation);
    const id = randomUUID();
    const secret = await this.governance.command(actor, "event_source.create", id, async () => {
      await this.governance.authorize(actor, "automation.configure", id, { subject: `event_source:${id}` });
      if ((await this.sources.countLocked(orbitId)) >= AUTOMATION_LIMITS.sources) throw conflictWith("event_source_limit", `An account has at most ${AUTOMATION_LIMITS.sources} event sources: retire one it no longer needs first.`);
      const made = isWebhookKind(req.kind) ? newSourceSecret() : null;
      const sealed = made === null ? null : this.box.seal(made, sourceSecretBinding(orbitId, id));
      const at = watch?.from ?? now();
      await this.sources.insert(orbitId, id, req, sealed, actor.command.actor, at);
      if (watch !== null) await this.mail.watch(orbitId, id, watch, at);
      if (talk !== null) await this.teams.listen(orbitId, id, talk, at);
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "event_source.create", "event_source", id, 1, `${req.kind}, revision 1`);
      return made;
    });
    return { source: await this.get(orbitId, id), secret };
  }

  // A new name or description, paused, active again or retired (for ever), a new revision of its settings (only when they
  // changed). Its kind never changes.
  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<EventSourceView> {
    const orbitId = actor.command.orbitId;
    const req = accepted(checkUpdateEventSource(body, (await this.get(orbitId, id)).kind));
    await this.governance.command(actor, "event_source.update", id, async () => {
      const src = await this.locked(orbitId, id);
      if (src.version !== expectedVersion) throw stale("This event source changed since you read it: load the latest.", { version: src.version });
      await this.governance.authorize(actor, "automation.configure", id, { subject: `event_source:${id}` });
      if (src.state === "retired") throw conflictWith("event_source_retired", "This event source is retired: it takes no event again. Add a new one.");
      const settings = req.settings === undefined || sameSettings(req.settings, src.settings) ? null : req.settings;
      const change = { name: req.name ?? src.name, description: req.description ?? src.description, state: req.state ?? src.state, settings };
      const revision = await this.sources.update(src, orbitId, change, actor.command.actor, now());
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "event_source.update", "event_source", id, src.version + 1, `${change.state}, revision ${revision}`);
    });
    return this.get(orbitId, id);
  }

  // A new signing secret for a webhook source: the one answer that holds it. The secret it replaces still verifies for
  // `keepPreviousHours` (0: from now on only the new one does) -- one replaced secret at a time.
  async rotateSecret(actor: Actor, id: string, body: unknown): Promise<EventSourceWithSecret> {
    const req = accepted(checkRotateSourceSecret(body));
    const orbitId = actor.command.orbitId;
    const secret = await this.governance.command(actor, "event_source.secret.rotate", id, async () => {
      const src = await this.locked(orbitId, id);
      await this.governance.authorize(actor, "automation.configure", id, { subject: `event_source:${id}` });
      if (!isWebhookKind(src.kind)) throw conflictWith("event_source_internal", NO_SECRET[src.kind] ?? "This source has no secret.");
      if (src.state === "retired") throw conflictWith("event_source_retired", "This event source is retired: it takes no event again.");
      const held = await this.sources.secrets(orbitId, id);
      const at = now();
      const made = newSourceSecret();
      const binding = sourceSecretBinding(orbitId, id);
      const kept = held?.secretSealed ?? null;
      const previous = req.keepPreviousHours > 0 && kept !== null ? { sealed: kept, until: new Date(Date.parse(at) + req.keepPreviousHours * HOUR_MS).toISOString() } : null;
      await this.sources.rotate(orbitId, id, this.box.seal(made, binding), previous, at);
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "event_source.secret.rotate", "event_source", id, src.version + 1, previous === null ? "the previous secret no longer verifies" : `the previous secret verifies until ${previous.until}`);
      return made;
    });
    return { source: await this.get(orbitId, id), secret };
  }

  // An email source's view says which folder it watches, and how its sync stands; a Teams source's which conversation it
  // listens to, and how.
  private async described(orbitId: string, list: EventSourceView[]): Promise<EventSourceView[]> {
    const of = (kind: EventSourceKind): string[] => list.filter((x) => x.kind === kind).map((x) => x.id);
    const [email, teams] = [of("email"), of("microsoft_teams")];
    const folders = email.length === 0 ? null : await this.mail.describe(orbitId, email);
    const talks = teams.length === 0 ? null : await this.teams.describe(orbitId, teams);
    return list.map((x) => ({ ...x, mailbox: folders?.get(x.id) ?? null, conversation: talks?.get(x.id) ?? null }));
  }

  private async locked(orbitId: string, id: string): Promise<EventSourceView> {
    const src = isWorkforceId(id) ? await this.sources.get(orbitId, id, now(), "update") : null;
    if (src === null) throw missing(SOURCE);
    return src;
  }
}
