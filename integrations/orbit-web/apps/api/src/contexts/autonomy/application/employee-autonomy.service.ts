// WHETHER AN EMPLOYEE MAY BEGIN WORK BY ITSELF, AS A PERSON SETS IT (0.9.1, ADR 0069). One employee at a time, by name, by a
// person: no command here reaches a second employee, and none is anybody's but the account's owner's -- the CEO's, a
// manager's, an employee's, an external system's and Orbit Web's own are refused before anything is looked at.
//
//   SAVING      changes what it is set to, never whether it is on.
//   ENABLING    switches the employee on, and none of its responsibilities with it: each of those is a yes of its own.
//   DISABLING   begins nothing more. What it is set to stays, and so does the work going on: that is a mission like any
//               other, to be cancelled like one.
//   A PAUSE     holds what an employee who is on would begin, until a time or until somebody resumes it.
//
// Every command names the version it read, and holds the profile's row while it changes it -- as whoever begins work of that
// employee does, so a switch and a start never pass each other unseen. (Rows are held in this order: the account's audit
// chain, a profile, its responsibilities, what they found.)
import { Inject, Injectable } from "@nestjs/common";
import {
  AUTONOMY_ACTIVITY_FILTERS, AUTONOMY_LIMITS, checkAutonomySettings, checkNothing, checkPauseAutonomy, isOutsideAction, isWorkforceId, modeReaches, RESPONSIBILITY_ACTIONS, usualAutonomySettings,
  type AutonomyAct, type AutonomyHistory, type AutonomyOccurrencePage, type AutonomySettings, type EffectiveAutonomyView, type EmployeeAutonomyView, type ResponsibilityAction,
} from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { EffectiveAccessService, readable, viewsOf, writable, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { idFilter, pageOf, stateFilter } from "../../shared/application/paging.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { cannotHave, CANNOT_WORDS, standingOf, type AutonomyProfile } from "../domain/profile.js";
import { dayBegan } from "../domain/working-time.js";
import { AutonomyReader } from "../infrastructure/autonomy.reader.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile, type ProfileWrite } from "../infrastructure/profiles.repository.js";
import { EmployeePolicy } from "./employee-policy.js";

// What an action of its work needs the employee to hold (not named here: nothing of the kind).
const HOLDS: Partial<Record<ResponsibilityAction, (m: AccessMap, e: EmployeeOfProfile) => boolean>> = {
  "repository.read": (m) => m.repositories.some((r) => readable(r.access)),
  "tool.connector": (m) => m.repositories.some((r) => readable(r.access)) || m.mcpServers.some((s) => readable(s.access)),
  "connector.write": (m) => m.repositories.some((r) => writable(r.access)),
  "email.read": (m) => m.mailboxes.some((x) => readable(x.access)),
  "email.send": (m) => m.mailboxes.some((x) => writable(x.access)),
  "teams.read": (m) => m.teams.some((t) => readable(t.access)),
  "teams.send": (m) => m.teams.some((t) => writable(t.access)),
  "work.delegate": (_, e) => e.role !== null,
};
// What an action is asked of when nobody says of what: a host nobody named, for a connection; the employee, for the rest.
const ANY_HOST = "example.com:443";

const VERBS = {
  save: "sets how an employee works by itself",
  enable: "switches an employee's autonomy on",
  disable: "switches an employee's autonomy off",
  pause: "pauses an employee's autonomy",
  resume: "resumes an employee's autonomy",
} as const;
type Verb = keyof typeof VERBS;
interface Change {
  act: AutonomyAct;
  enabled: boolean;
  settings: AutonomySettings;
  pause: ProfileWrite["pause"];
  reason?: string;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

@Injectable()
export class EmployeeAutonomyService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(AutonomyReader) private readonly reader: AutonomyReader,
    @Inject(EmployeePolicy) private readonly policy: EmployeePolicy,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- reads ---------------------------------------------------------------------------------------------------------

  async view(orbitId: string, employeeId: string): Promise<EmployeeAutonomyView> {
    const e = await this.known(orbitId, employeeId);
    const p = await this.profiles.get(orbitId, e.id);
    return (await this.viewsOf(orbitId, [e], new Map(p === null ? [] : [[e.id, p]])))[0] as EmployeeAutonomyView;
  }

  // How each of these employees stands, as of now.
  async viewsOf(orbitId: string, employees: readonly EmployeeOfProfile[], profiles: ReadonlyMap<string, AutonomyProfile>): Promise<EmployeeAutonomyView[]> {
    const now = this.clock.now();
    const [stop, zone] = await Promise.all([this.profiles.stop(orbitId), this.profiles.accountZone(orbitId)]);
    const of = employees.map((e) => ({ e, p: profiles.get(e.id) ?? null }));
    const facts = await this.reader.of(orbitId, of.map(({ e, p }) => ({ id: e.id, dayBegan: new Date(dayBegan(p?.settings.timezone ?? zone, now.getTime())).toISOString() })), now.toISOString());
    return of.map(({ e, p }) => {
      const { nextLookAt, ...counted } = facts.get(e.id) as NonNullable<ReturnType<typeof facts.get>>;
      const standing = standingOf(p, e, stop.since !== null, now.getTime());
      return {
        employeeId: e.id,
        employeeName: e.name,
        role: e.role,
        cannot: cannotHave(e),
        configured: p !== null,
        enabled: p?.enabled ?? false,
        settings: p?.settings ?? usualAutonomySettings(zone),
        problems: p?.problems ?? [],
        pause: p?.pause ?? null,
        standing,
        ...counted,
        nextLookAt: standing.state === "off" || standing.state === "stopped" || standing.state === "expired" ? null : nextLookAt,
        version: p?.version ?? 0,
        updatedAt: p?.updatedAt ?? null,
        updatedBy: p?.updatedBy ?? null,
      };
    });
  }

  // What its responsibilities found, and what became of it: what waits, what goes on, what was done and what was not, newest
  // first.
  async activity(orbitId: string, employeeId: string, q: Record<string, unknown>): Promise<AutonomyOccurrencePage> {
    const e = await this.known(orbitId, employeeId);
    const responsibilityId = idFilter(q.responsibilityId);
    const state = stateFilter(q.state, AUTONOMY_ACTIVITY_FILTERS);
    const page = pageOf(q);
    const asOf = this.clock.now().toISOString();
    return { ...(responsibilityId === false ? { items: [], nextCursor: null } : await this.reader.occurrences(orbitId, { employeeId: e.id, responsibilityId, state }, page)), asOf };
  }

  async history(orbitId: string, employeeId: string): Promise<AutonomyHistory> {
    const e = await this.known(orbitId, employeeId);
    return { employeeId: e.id, items: await this.profiles.history(orbitId, e.id, AUTONOMY_LIMITS.historyPage) };
  }

  // What it could do by itself now, and what says so -- the same answers its work would get, asked without deciding.
  async effective(orbitId: string, employeeId: string): Promise<EffectiveAutonomyView> {
    const e = await this.known(orbitId, employeeId);
    const [profile, resolved, begins, byResource] = await Promise.all([this.profiles.get(orbitId, e.id), this.access.ofEmployee(orbitId, e.id), this.policy.begins(orbitId, e), this.policy.byResource(orbitId, e)]);
    const mode = profile?.enabled === true ? profile.settings.mode : null;
    const map = resolved?.map ?? { repositories: [], mcpServers: [], mailboxes: [], teams: [] };
    const actions = await Promise.all(
      RESPONSIBILITY_ACTIONS.map(async (action) => {
        const holds = HOLDS[action]?.(map, e) ?? null;
        const says = await this.policy.atWork(orbitId, e, action, action === "network.egress" ? ANY_HOST : e.id, holds);
        return { action, external: isOutsideAction(action), inMode: modeReaches(mode, action), holds, ...says, byResource: byResource.has(action) };
      }),
    );
    return { employeeId: e.id, mode, begins, actions, resources: viewsOf(map) };
  }

  // ---- a person's commands -------------------------------------------------------------------------------------------

  save(actor: Actor, employeeId: string, body: unknown, expected: number): Promise<EmployeeAutonomyView> {
    const settings = accepted(checkAutonomySettings(body));
    return this.change(actor, "save", employeeId, expected, (kept) =>
      kept !== null && kept.problems.length === 0 && same(kept.settings, settings) ? null : { act: "saved", enabled: kept?.enabled ?? false, settings, pause: kept?.pause ?? null });
  }

  enable(actor: Actor, employeeId: string, body: unknown, expected: number): Promise<EmployeeAutonomyView> {
    accepted(checkNothing(body));
    return this.change(actor, "enable", employeeId, expected, (kept, usual) => {
      if (kept?.enabled === true) return null;
      if (kept !== null && kept.problems.length > 0) throw unprocessable("autonomy_unreadable", `What this employee is set to cannot be read (${kept.problems.slice(0, 3).join("; ")}): save its settings again, then switch it on.`);
      return { act: "enabled", enabled: true, settings: kept?.settings ?? usual, pause: null };
    });
  }

  disable(actor: Actor, employeeId: string, body: unknown, expected: number): Promise<EmployeeAutonomyView> {
    accepted(checkNothing(body));
    return this.change(actor, "disable", employeeId, expected, (kept) => (kept?.enabled === true ? { act: "disabled", enabled: false, settings: kept.settings, pause: null } : null));
  }

  pause(actor: Actor, employeeId: string, body: unknown, expected: number): Promise<EmployeeAutonomyView> {
    const now = this.clock.now();
    const asked = accepted(checkPauseAutonomy(body, now.getTime()));
    return this.change(actor, "pause", employeeId, expected, (kept) => {
      if (kept?.enabled !== true) throw conflictWith("invalid_transition", "This employee's autonomy is off: there is nothing to pause.");
      const held = kept.pause !== null && (kept.pause.until === null || Date.parse(kept.pause.until) > now.getTime());
      return { act: "paused", enabled: true, settings: kept.settings, pause: { since: held ? (kept.pause as { since: string }).since : now.toISOString(), ...asked }, reason: asked.reason };
    });
  }

  resume(actor: Actor, employeeId: string, body: unknown, expected: number): Promise<EmployeeAutonomyView> {
    accepted(checkNothing(body));
    return this.change(actor, "resume", employeeId, expected, (kept) => {
      if (kept?.enabled !== true || kept.pause === null) throw conflictWith("invalid_transition", "This employee's autonomy is not paused.");
      return { act: "resumed", enabled: true, settings: kept.settings, pause: null };
    });
  }

  // ---- inside --------------------------------------------------------------------------------------------------------

  // One command on one employee, decided, compared with what was read, written and recorded together (`to`: what it becomes;
  // null: it is that already, and nothing is written).
  private async change(actor: Actor, verb: Verb, employeeId: string, expected: number, to: (kept: AutonomyProfile | null, usual: AutonomySettings) => Change | null): Promise<EmployeeAutonomyView> {
    assertPerson(actor, VERBS[verb]);
    const { orbitId } = actor.command;
    const e = await this.known(orbitId, employeeId);
    await this.governance.command(actor, `autonomy.${verb}`, e.id, async () => {
      await this.governance.authorize(actor, "autonomy.configure", e.id, { subject: e.id });
      const employee = await this.known(orbitId, e.id);
      const kept = await this.profiles.get(orbitId, e.id, true);
      const version = kept?.version ?? 0;
      if (version !== expected) throw stale("This employee's autonomy was changed since you read it: look at it as it is now.", { version });
      const cannot = cannotHave(employee);
      if (cannot !== null) throw unprocessable("autonomy_not_possible", CANNOT_WORDS[cannot], { reason: cannot });
      const next = to(kept, usualAutonomySettings(await this.profiles.accountZone(orbitId)));
      if (next === null) return;
      const { act, reason = "", ...write } = next;
      const saved = await this.profiles.save(orbitId, { employeeId: e.id, ...write, version }, { act, reason, by: actor.command.actor, at: this.clock.now().toISOString() });
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, `autonomy.${verb}`, "employee", e.id, saved.version, `${saved.enabled ? "on" : "off"}, mode ${saved.settings.mode}`);
    });
    return this.view(orbitId, e.id);
  }

  private async known(orbitId: string, employeeId: string): Promise<EmployeeOfProfile> {
    const e = isWorkforceId(employeeId) ? await this.profiles.employee(orbitId, employeeId) : null;
    if (e === null) throw missing("Employee");
    return e;
  }
}
