// MISSION TEMPLATES (0.8.2): what automation makes missions from. A template is the owner's words, configured by a
// person only (`automation.configure`, whose ceiling is people), kept as revisions that never change -- a mission and an
// approval name the revision they were made from -- and retired, never deleted.
//
// A mission is made from ONE revision of an ACTIVE template through the one command every mission is made by
// (MissionsService.create), with the input it was given held to that revision's schema and kept beside the mission: the
// mission's words are the revision's, never the input's (domain/template.ts). Whoever asks for such a mission (an
// external system's request, a trigger) is decided under its own action first, and keeps its own record of having asked,
// so it asks once.
import { Inject, Injectable } from "@nestjs/common";
import { checkCreateMissionTemplate, checkTemplateInput, checkUpdateMissionTemplate, isWorkforceId, type MissionTemplateDocument, type MissionTemplateRevisionView, type MissionTemplateView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused, stale, unprocessable } from "../../shared/domain.js";
import type { StoredAnswer } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { isFactoryDestination } from "../domain/factory-guard.js";
import type { MissionOrigin, TemplatePin } from "../domain/origin.js";
import { instantiate } from "../domain/template.js";
import { documentDigest, MissionTemplateRepository } from "../infrastructure/mission-templates.repository.js";
import { DESTINATION_CHECK, type DestinationCheck } from "./destination-check.port.js";
import { OrgReader } from "../infrastructure/org.reader.js";
import { MissionsService, type GivenInput } from "./missions.service.js";

const TEMPLATE = "Mission template";

@Injectable()
export class MissionTemplatesService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(MissionTemplateRepository) private readonly templates: MissionTemplateRepository,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(OrgReader) private readonly org: OrgReader,
    @Inject(DESTINATION_CHECK) private readonly destinations: DestinationCheck,
  ) {}

  // ---- reading ------------------------------------------------------------------------------------------------------

  list(orbitId: string): Promise<MissionTemplateView[]> {
    return this.templates.list(orbitId);
  }

  async get(orbitId: string, id: string): Promise<MissionTemplateView> {
    const t = isWorkforceId(id) ? await this.templates.get(orbitId, id) : null;
    if (t === null) throw missing(TEMPLATE);
    return t;
  }

  async revisions(orbitId: string, id: string): Promise<MissionTemplateRevisionView[]> {
    await this.get(orbitId, id);
    return this.templates.revisions(orbitId, id);
  }

  // One revision of a template of this account (null: no such template or revision) -- what a trigger rule pins.
  async revision(orbitId: string, id: string, revision: number): Promise<MissionTemplateRevisionView | null> {
    return isWorkforceId(id) && Number.isInteger(revision) && revision >= 1 ? this.templates.revision(orbitId, id, revision) : null;
  }

  // ---- changing (a person's) -----------------------------------------------------------------------------------------

  async create(actor: Actor, body: unknown): Promise<MissionTemplateView> {
    const req = accepted(checkCreateMissionTemplate(body));
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    await this.governance.command(actor, "template.create", id, async () => {
      await this.governance.authorize(actor, "automation.configure", id, { subject: `template:${id}` });
      await this.assertDocument(orbitId, req.document);
      await this.templates.insert(orbitId, id, req.name, req.document, actor.command.actor, new Date().toISOString());
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "template.create", "mission_template", id, 1, `revision 1, ${documentDigest(req.document).slice(0, 12)}`);
    });
    return this.get(orbitId, id);
  }

  // A new name, a new revision of its document (only when the document changed), retired or active again.
  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<MissionTemplateView> {
    const req = accepted(checkUpdateMissionTemplate(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "template.update", id, async () => {
      // The chain before the row: a mission made from this template meanwhile (an intake, a trigger) holds the chain,
      // then shares this row.
      await this.governance.holdChain(actor);
      const t = isWorkforceId(id) ? await this.templates.get(orbitId, id, "update") : null;
      if (t === null) throw missing(TEMPLATE);
      if (t.version !== expectedVersion) throw stale("This template changed since you read it: load the latest.", { version: t.version });
      await this.governance.authorize(actor, "automation.configure", id, { subject: `template:${id}` });
      const document = req.document === undefined || documentDigest(req.document) === t.digest ? null : req.document;
      if (document !== null) await this.assertDocument(orbitId, document, t.document.destinationIds);
      const change = { name: req.name ?? t.name, state: req.state ?? t.state, document };
      await this.templates.update(t, orbitId, change, actor.command.actor, new Date().toISOString());
      await this.outbox.touched(orbitId, ["automation"]);
      const revision = document === null ? t.revision : t.revision + 1;
      await this.governance.recorded(actor, "template.update", "mission_template", id, t.version + 1, `revision ${revision}, ${change.state}`);
    });
    return this.get(orbitId, id);
  }

  // Whom its missions go to is someone of this account (who fills a slot is worked out when each mission is made), and
  // where their accepted results are delivered is the account's destinations, none retired -- but one the revision in
  // force already named (`named`), retired since, may stay until a person takes it out: a change of anything else is
  // never refused for it.
  private async assertDocument(orbitId: string, document: MissionTemplateDocument, named: readonly string[] = []): Promise<void> {
    if (!(await this.org.known(orbitId, document.target))) throw missing(document.target.kind === "department" ? "The department" : "The employee");
    const facts = await this.org.factoryDestination(
      orbitId,
      document.target.kind === "department" ? document.target.departmentId : null,
      document.target.kind === "employee" ? document.target.employeeId : null,
    );
    if (isFactoryDestination(facts)) {
      throw refused("factory_transfer_required", "Mission templates cannot target Software Factory; use an explicit owner-authorized requirement transfer.");
    }
    await this.destinations.assertDestinations(orbitId, document.destinationIds, named);
  }

  // ---- making a mission ----------------------------------------------------------------------------------------------

  // The revision a mission would be made from now (an active template's current one).
  async current(orbitId: string, id: string): Promise<TemplatePin> {
    const t = await this.get(orbitId, id);
    if (t.state !== "active") throw conflictWith("template_retired", "This mission template is retired: it makes no mission.");
    return { id: t.id, revision: t.revision };
  }

  // A mission made from the revision `pin` names -- of a template that is still active (held so until the mission is
  // made) -- with `input` held to that revision's schema (422 input_invalid, naming fields, never a value that was sent),
  // by the actor that asked for it, from `origin`. Inside the caller's transaction when there is one. A replay of its
  // key answers what the key was answered, even once the template is retired (a revision never changes, so its input
  // is held to the same schema again). `one`: what this one mission is that its template cannot say (GivenInput).
  async createMission(actor: Actor, pin: TemplatePin, input: unknown, key: unknown, origin: MissionOrigin, one: Pick<GivenInput, "title" | "confined"> = {}): Promise<StoredAnswer> {
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "mission.create", pin.id, async () => {
      const t = isWorkforceId(pin.id) ? await this.templates.get(orbitId, pin.id, "share") : null;
      if (t === null) throw missing(TEMPLATE);
      const revision = await this.templates.revision(orbitId, pin.id, pin.revision);
      if (revision === null) throw missing(`Revision ${pin.revision} of this mission template`);
      const checked = checkTemplateInput(revision.document.inputSchema, input);
      if (!checked.ok) throw unprocessable("input_invalid", `The input does not fit the template's schema: ${checked.errors.join("; ")}`, { errors: checked.errors });
      const whenFirst = async (): Promise<void> => {
        if (t.state !== "active") throw conflictWith("template_retired", "This mission template is retired: it makes no mission.");
      };
      return this.missions.create(actor, instantiate(revision.document, new Date().toISOString()), key, origin, { template: pin, input: checked.value, whenFirst, ...one });
    });
  }
}
