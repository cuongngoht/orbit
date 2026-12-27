// WHAT AN EXPERIENCE NOTE RESTS ON THAT ITS EMPLOYEE MAY NO LONGER USE (0.8.2). A note records what it was learned with
// (`dependencies`: what its run was handed or asked under a grant) and stands only while its employee may still use each:
// held, every time, to the access resolver -- the company's rules, its department's, its own, its lead's -- never to a
// copy. A connector (`connector:<source>`) stands while the employee may read one of the company's repositories on it; a
// repository (`repository:<catalog entry>`) while it may read that repository; a knowledge base (`knowledge:<server>`), a
// mailbox (`mailbox:<connection>`) and a Teams account (`teams:<connection>`) while it may read them; a share of its
// mission's data (`share:<id>`) while it is not revoked. Anything else rests on nothing it can show, and does not stand.
import { Inject, Injectable } from "@nestjs/common";
import { EffectiveAccessService, readable, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { ExperienceRepository } from "../infrastructure/experiences.repository.js";

const CONNECTOR = /^connector:(github|azure)$/;
const REPOSITORY = /^repository:([0-9a-f-]{36})$/;
const KNOWLEDGE = /^knowledge:([0-9a-f-]{36})$/;
const MAILBOX = /^mailbox:([0-9a-f-]{36})$/;
const TEAMS = /^teams:([0-9a-f-]{36})$/;
const SHARE = /^share:[0-9a-f-]{36}$/;

// Whether the employee's access now still holds one dependency (a share is decided by the store).
function holds(map: AccessMap | null, d: string): boolean {
  if (map === null) return false;
  const c = CONNECTOR.exec(d);
  if (c !== null) return map.repositories.some((r) => r.entry.source === c[1] && readable(r.access));
  const r = REPOSITORY.exec(d);
  if (r !== null) return map.repositories.some((x) => x.entry.id === r[1] && readable(x.access));
  const k = KNOWLEDGE.exec(d);
  if (k !== null) return map.mcpServers.some((x) => x.server.id === k[1] && readable(x.access));
  const m = MAILBOX.exec(d);
  if (m !== null) return map.mailboxes.some((x) => x.connection.id === m[1] && readable(x.access));
  const t = TEAMS.exec(d);
  return t !== null && map.teams.some((x) => x.connection.id === t[1] && readable(x.access));
}

@Injectable()
export class ExperienceGrants {
  constructor(
    @Inject(ExperienceRepository) private readonly experiences: ExperienceRepository,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
  ) {}

  // The dependencies the employee may no longer use, in order (none: every one still stands).
  async ungranted(orbitId: string, employeeId: string, scopes: readonly string[]): Promise<string[]> {
    const asked = [...new Set(scopes)].sort();
    if (asked.length === 0) return [];
    const shares = asked.filter((d) => SHARE.test(d));
    const [map, revoked] = await Promise.all([
      // What its configuration lets it hold (a suspension takes nothing away for good; a departure retires its notes).
      asked.length > shares.length ? this.access.ofEmployee(orbitId, employeeId, true).then((x) => x?.map ?? null) : Promise.resolve(null),
      shares.length > 0 ? this.experiences.revokedShares(orbitId, shares) : Promise.resolve([]),
    ]);
    const gone = new Set(revoked);
    return asked.filter((d) => (SHARE.test(d) ? gone.has(d) : !holds(map, d)));
  }
}
