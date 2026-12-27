// WHAT WHOEVER RECEIVES A PIECE OF WORK MAY REACH, before it is given: work about something is only given to somebody who is let
// read it. Who that is, is found as giving the work finds it -- an employee by name; a department's manager, or the
// department itself while nobody can lead it -- and what they may reach is the access resolver's word on them now.
import { Inject, Injectable } from "@nestjs/common";
import type { MissionTarget } from "@orbit-web/contracts";
import { EffectiveAccessService, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { resolveMissionTarget } from "../domain/target.js";
import { OrgReader } from "../infrastructure/org.reader.js";

export interface Receiver {
  name: string;
  map: AccessMap;
}

@Injectable()
export class ReceiverAccess {
  constructor(
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(OrgReader) private readonly org: OrgReader,
  ) {}

  // Null: they are not here any more. (The CEO reads nothing: what is about something goes to a department, or to somebody.)
  async of(orbitId: string, target: Exclude<MissionTarget, { kind: "ceo" }>): Promise<Receiver | null> {
    if (target.kind === "employee") return this.employee(orbitId, target.employeeId);
    const slot = await this.org.slot(orbitId, target, false);
    const to = resolveMissionTarget(target, slot);
    if (!("code" in to)) return this.employee(orbitId, to.employeeId);
    const map = await this.access.ofDepartment(orbitId, target.departmentId);
    return map === null ? null : { name: slot.departmentName ?? "The department", map };
  }

  async employee(orbitId: string, employeeId: string): Promise<Receiver | null> {
    const held = await this.access.ofEmployee(orbitId, employeeId);
    return held === null ? null : { name: held.holder.name, map: held.map };
  }
}
