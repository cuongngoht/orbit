// DELIVERY DESTINATIONS (0.8.2, Automation › Destinations): where an account's accepted results are delivered outside a
// mission's own page. Only a person changes them (`delivery.configure`, whose ceiling is people), and an employee never
// names one: a template names the destinations its missions' results go to, a person chose them.
//
//   inbox    people of the account, by their verified address: each gets the result in their Needs me;
//   webhook  an https address, kept SEALED (many receivers take a secret in the address) and shown only by its origin;
//            what is delivered is signed with a secret Orbit Web made for it -- shown once -- or one a person gave (the
//            receiver's own: another Orbit Web's event source takes the secret IT made), kept sealed either way; a new
//            secret may replace it while the one it replaces still signs beside it for a while. An address on an internal
//            network is reached only when the installation names its range AND a person said this one is internal;
//            this host, loopback and the cloud metadata service never;
//   email    exact addresses, mailed from a mailbox the account connected whose sign-in may send.
//
// Every change of where it delivers to is a new revision that never changes -- a delivery names the revision it was
// decided for -- and a destination is turned off or retired (for ever: its secrets are forgotten), never deleted.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkCreateDestination,
  checkRotateDestinationSecret,
  checkUpdateDestination,
  DELIVERY_LIMITS,
  isWorkforceId,
  type DestinationRevisionView,
  type DestinationSettings,
  type DestinationSettingsChange,
  type DestinationView,
  type DestinationWithSecret,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { isIP, type BlockList } from "node:net";
import { accepted } from "../../../common/errors.js";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { destinationPolicy } from "../../../infra/egress/pinned-request.js";
import { allowedPrivate } from "../../../infra/egress/proxy.js";
import { SecretBox } from "../../../infra/security/secret-box.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { DestinationCheck } from "../../work/application/destination-check.port.js";
import { destinationSecretBinding, newDestinationSecret, webhookUrlBinding } from "../infrastructure/destination-secrets.js";
import { DestinationRepository, type StoredRevision } from "../infrastructure/destinations.repository.js";

const DESTINATION = "Destination";
const HOUR_MS = 3_600_000;
const now = (): string => new Date().toISOString();
const RETIRED = "This destination is retired: nothing is delivered to it again. Add a new one.";
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
// A set of addresses, whatever order a person wrote it in.
const sorted = (v: readonly string[]): string[] => [...v].sort();

// A webhook's address as the person sent it, or as it is kept (when a change leaves it as it is).
interface Webhook {
  href: string;
  private: boolean;
}

@Injectable()
export class DestinationsService implements DestinationCheck {
  // The internal ranges the installation lets a delivery reach (ORBIT_WEB_DELIVERY_PRIVATE_ALLOW); null: none.
  private readonly internal: BlockList | null;

  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(DestinationRepository) private readonly destinations: DestinationRepository,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.internal = config.delivery.privateAllow.length === 0 ? null : allowedPrivate(config.delivery.privateAllow);
  }

  // ---- reading ------------------------------------------------------------------------------------------------------

  list(orbitId: string): Promise<DestinationView[]> {
    return this.destinations.list(orbitId, now());
  }

  async get(orbitId: string, id: string): Promise<DestinationView> {
    const d = isWorkforceId(id) ? await this.destinations.get(orbitId, id, now()) : null;
    if (d === null) throw missing(DESTINATION);
    return d;
  }

  async revisions(orbitId: string, id: string): Promise<DestinationRevisionView[]> {
    await this.get(orbitId, id);
    return this.destinations.revisions(orbitId, id);
  }

  // ---- a template's destinations -------------------------------------------------------------------------------------

  async assertDestinations(orbitId: string, ids: readonly string[], named: readonly string[] = []): Promise<void> {
    const unknown = ids.filter((id) => !isWorkforceId(id));
    const held = await this.destinations.heldStates(orbitId, ids.filter(isWorkforceId));
    const absent = [...unknown, ...ids.filter((id) => isWorkforceId(id) && !held.has(id))];
    if (absent.length > 0) throw unprocessable("destination_unknown", `document.destinationIds: ${absent.join(", ")} ${absent.length === 1 ? "is not a destination" : "are not destinations"} of this account.`, { destinationIds: absent });
    const retired = ids.filter((id) => held.get(id) === "retired" && !named.includes(id));
    if (retired.length > 0) throw unprocessable("destination_retired", `document.destinationIds: ${retired.join(", ")} ${retired.length === 1 ? "is retired" : "are retired"}: nothing is delivered to a retired destination.`, { destinationIds: retired });
  }

  // ---- changing (a person's) -----------------------------------------------------------------------------------------

  // A new destination, at revision 1 -- a webhook's with its signing secret: one a person gave, or one Orbit Web makes,
  // shown only in this answer.
  async create(actor: Actor, body: unknown): Promise<DestinationWithSecret> {
    const req = accepted(checkCreateDestination(body));
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    const secret = await this.governance.command(actor, "destination.create", id, async () => {
      await this.governance.authorize(actor, "delivery.configure", id, { destination: id });
      if ((await this.destinations.countLocked(orbitId)) >= DELIVERY_LIMITS.destinations) throw conflictWith("destination_limit", `An account has at most ${DELIVERY_LIMITS.destinations} destinations: retire one it no longer needs first.`);
      const revision = await this.stored(orbitId, id, 1, req.settings);
      // A secret a person gave signs as it is (the receiver's own, say), and is never shown back; one Orbit Web makes is
      // shown this once.
      const signing = req.settings.kind === "webhook" ? (req.secret ?? newDestinationSecret()) : null;
      const sealed = signing === null ? null : this.box.seal(signing, destinationSecretBinding(orbitId, id));
      await this.destinations.insert(orbitId, id, { name: req.name, description: req.description, kind: req.settings.kind }, revision, sealed, actor.command.actor, now());
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "destination.create", "destination", id, 1, `${req.settings.kind}, revision 1${req.secret !== undefined ? ", a secret a person gave" : ""}`);
      return req.secret !== undefined ? null : signing;
    });
    return { destination: await this.get(orbitId, id), secret };
  }

  // A new name or description, turned off, on again or retired (for ever), a new revision of where it delivers to (only
  // when that changed). Its kind never changes.
  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<DestinationView> {
    const orbitId = actor.command.orbitId;
    const req = accepted(checkUpdateDestination(body, (await this.get(orbitId, id)).kind));
    await this.governance.command(actor, "destination.update", id, async () => {
      // The chain before the row: a delivery decided meanwhile holds the chain, then shares this row.
      await this.governance.holdChain(actor);
      const cur = await this.locked(orbitId, id);
      if (cur.version !== expectedVersion) throw stale("This destination changed since you read it: load the latest.", { version: cur.version });
      await this.governance.authorize(actor, "delivery.configure", id, { destination: id });
      if (cur.state === "retired") throw conflictWith("destination_retired", RETIRED);
      const revision = req.settings === undefined ? null : await this.changed(orbitId, cur, req.settings);
      const change = { name: req.name ?? cur.name, description: req.description ?? cur.description, state: req.state ?? cur.state, revision };
      const at = await this.destinations.update(cur, orbitId, change, actor.command.actor, now());
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "destination.update", "destination", id, cur.version + 1, `${change.state}, revision ${at}`);
    });
    return this.get(orbitId, id);
  }

  // A new signing secret for a webhook destination -- one Orbit Web makes (the one answer that holds it) or one a person
  // gives (never shown back). The secret it replaces still signs beside it for `keepPreviousHours` (0: from now on only
  // the new one does) -- one replaced secret at a time.
  async rotateSecret(actor: Actor, id: string, body: unknown): Promise<DestinationWithSecret> {
    const req = accepted(checkRotateDestinationSecret(body));
    const orbitId = actor.command.orbitId;
    const secret = await this.governance.command(actor, "destination.secret.rotate", id, async () => {
      await this.governance.holdChain(actor);
      const cur = await this.locked(orbitId, id);
      await this.governance.authorize(actor, "delivery.configure", id, { destination: id });
      if (cur.kind !== "webhook") throw conflictWith("destination_no_secret", "Only a webhook signs what it is delivered: this destination has no secret.");
      if (cur.state === "retired") throw conflictWith("destination_retired", RETIRED);
      const kept = await this.destinations.secretSealed(orbitId, id);
      const at = now();
      const signing = req.secret ?? newDestinationSecret();
      const previous = req.keepPreviousHours > 0 && kept !== null ? { sealed: kept, until: new Date(Date.parse(at) + req.keepPreviousHours * HOUR_MS).toISOString() } : null;
      await this.destinations.rotate(orbitId, id, this.box.seal(signing, destinationSecretBinding(orbitId, id)), previous, at);
      await this.outbox.touched(orbitId, ["automation"]);
      const whose = req.secret !== undefined ? "a secret a person gave; " : "";
      await this.governance.recorded(actor, "destination.secret.rotate", "destination", id, cur.version + 1, `${whose}${previous === null ? "the previous secret no longer signs" : `the previous secret signs until ${previous.until}`}`);
      return req.secret !== undefined ? null : signing;
    });
    return { destination: await this.get(orbitId, id), secret };
  }

  // ---- where it delivers to ------------------------------------------------------------------------------------------

  // The revision a change makes (null: it delivers where it did -- the same addresses in another order included). A
  // webhook's address left out is kept: opened from the revision in force and sealed again for the new one; whether it
  // is internal, left out, is kept as a person last said.
  private async changed(orbitId: string, cur: DestinationView, change: DestinationSettingsChange): Promise<StoredRevision | null> {
    const next = cur.revision + 1;
    if (change.kind === "webhook" && cur.settings.kind === "webhook") {
      const kept: Webhook = { href: this.addressOf(orbitId, cur.id, cur.revision, await this.destinations.urlSealed(orbitId, cur.id, cur.revision)), private: cur.settings.private };
      const hook: Webhook = { href: change.url ?? kept.href, private: change.private ?? kept.private };
      return same(hook, kept) ? null : this.stored(orbitId, cur.id, next, { kind: "webhook", url: hook.href, private: hook.private });
    }
    if (change.kind === "inbox" && cur.settings.kind === "inbox") return same(sorted(change.addresses), sorted(cur.settings.addresses)) ? null : this.stored(orbitId, cur.id, next, change);
    if (change.kind === "email" && cur.settings.kind === "email") return same([change.connectionId, sorted(change.recipients)], [cur.settings.connectionId, sorted(cur.settings.recipients)]) ? null : this.stored(orbitId, cur.id, next, change);
    throw conflictWith("destination_kind", "A destination's kind never changes.");
  }

  // Where a revision delivers to, held to what it must be when it is written: an inbox's addresses are people of the
  // account; an email destination's mailbox is the account's and may send; a webhook's address may be reached.
  private async stored(orbitId: string, id: string, revision: number, settings: DestinationSettings): Promise<StoredRevision> {
    if (settings.kind === "inbox") {
      await this.assertPeople(orbitId, settings.addresses);
      return { settings: { kind: "inbox", addresses: settings.addresses }, urlSealed: null, connectionId: null };
    }
    if (settings.kind === "email") {
      await this.assertSender(orbitId, settings.connectionId);
      return { settings: { kind: "email", recipients: settings.recipients }, urlSealed: null, connectionId: settings.connectionId };
    }
    const url = this.reachable(settings.url, settings.private);
    return { settings: { kind: "webhook", origin: url.origin, private: settings.private }, urlSealed: this.box.seal(url.href, webhookUrlBinding(orbitId, id, revision)), connectionId: null };
  }

  private async assertPeople(orbitId: string, addresses: readonly string[]): Promise<void> {
    const people = await this.destinations.verifiedPeople(orbitId, addresses);
    const others = addresses.filter((a) => !people.has(a));
    if (others.length > 0) throw unprocessable("destination_not_people", `settings.addresses: ${others.join(", ")} ${others.length === 1 ? "is not the verified email of a person" : "are not the verified emails of people"} of this account. An inbox destination delivers only into the account's own Needs me.`, { addresses: others });
  }

  private async assertSender(orbitId: string, connectionId: string): Promise<void> {
    const c = await this.destinations.heldConnection(orbitId, connectionId);
    if (c === null) throw unprocessable("connection_unknown", "settings.connectionId names no mailbox connection of this account.");
    if (c.state === "disconnected") throw conflictWith("connection_disconnected", "This mailbox is disconnected: connect it again, allowing sending, first.");
    if (!c.canSend) throw conflictWith("connection_cannot_send", "This mailbox's sign-in may not send: sign in to it again, allowing sending, first.");
  }

  // A webhook's address, refused when it could never be reached: an internal one when the installation names no internal
  // range, and a literal address (or localhost) no delivery may reach whatever is said. A name is resolved only when
  // something is delivered to it -- and held to the same rules then, on every address it resolves to.
  private reachable(href: string, internal: boolean): URL {
    const url = new URL(href);
    if (internal && this.internal === null) throw unprocessable("destination_private_not_allowed", "This installation names no internal network a delivery may reach (ORBIT_WEB_DELIVERY_PRIVATE_ALLOW): a webhook here must be on the public internet.");
    // A name's one trailing dot (`localhost.`) names the same host.
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    const port = url.port === "" ? 443 : Number(url.port);
    const policy = destinationPolicy({ installationAllows: this.internal, ownerAllowsPrivate: internal });
    const literal = isIP(host) !== 0 && !policy.allows(host, port);
    if (literal || host === "localhost" || host.endsWith(".localhost")) throw unprocessable("destination_unreachable", `settings.url: ${host} is never reached by a delivery -- this host, loopback, the cloud metadata service, or an internal address ${internal ? "outside the ranges the installation names" : "not marked internal"}.`);
    return url;
  }

  // The address a webhook revision keeps, opened from its seal.
  private addressOf(orbitId: string, id: string, revision: number, sealed: string | null): string {
    if (sealed === null) throw conflictWith("destination_kind", "This destination's revision keeps no webhook address.");
    return this.box.open(sealed, webhookUrlBinding(orbitId, id, revision));
  }

  private async locked(orbitId: string, id: string): Promise<DestinationView> {
    const d = isWorkforceId(id) ? await this.destinations.get(orbitId, id, now(), "update") : null;
    if (d === null) throw missing(DESTINATION);
    return d;
  }
}
