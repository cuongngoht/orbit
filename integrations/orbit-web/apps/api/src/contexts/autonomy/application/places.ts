// WHICH OF THE COMPANY'S REPOSITORIES AN EMPLOYEE MAY KNOW OF NOW (0.9.1, ADR 0069), by the one resolver of access there is. A
// responsibility names repositories; whether its employee may read them is asked again at every look and before every piece
// of work, and what it may not read is neither looked at nor passed over in silence.
import { Inject, Injectable } from "@nestjs/common";
import { EffectiveAccessService, readable } from "../../../modules/employee-access/effective-access.service.js";
import { namesOf, type Repository } from "../domain/places.js";
import type { EmployeeOfProfile } from "../infrastructure/profiles.repository.js";

export interface Known {
  watched: Repository[];
  // What of it may not be known, and why, in words (null: all of it may).
  lost: string | null;
}

@Injectable()
export class Places {
  constructor(@Inject(EffectiveAccessService) private readonly access: EffectiveAccessService) {}

  async of(orbitId: string, e: Pick<EmployeeOfProfile, "id" | "name">, ids: readonly string[]): Promise<Known> {
    const held = ((await this.access.ofEmployee(orbitId, e.id))?.map.repositories ?? []).filter((r) => ids.includes(r.entry.id));
    const barred = held.filter((r) => !readable(r.access)).map((r) => r.entry);
    const gone = new Set(ids).size - held.length;
    const words = [
      ...(barred.length === 0 ? [] : [`${e.name} may not read ${namesOf(barred)}.`]),
      ...(gone === 0 ? [] : [gone === 1 ? "One repository it names is not the company's any more." : `${gone} repositories it names are not the company's any more.`]),
    ];
    return { watched: held.filter((r) => readable(r.access)).map((r) => r.entry), lost: words.length === 0 ? null : words.join(" ").slice(0, 300) };
  }
}
