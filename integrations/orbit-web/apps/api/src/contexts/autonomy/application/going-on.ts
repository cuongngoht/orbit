// WHETHER MORE OF WHAT AN EMPLOYEE BEGAN BY ITSELF MAY BE DONE NOW (0.9.1, ADR 0069), where nobody but Orbit Web asks for it: a
// result that goes back to be mended, a colleague who is to look at one. Both are attempts its responsibility is held to, as the
// first one was: in its employee's hours, of its employee's minutes, under the yes it was begun under. Whoever asks holds its
// employee's profile until that is begun.
import { Inject, Injectable } from "@nestjs/common";
import { isByHand, type Occurrence } from "../domain/occurrence.js";
import { then, THEN, type Then } from "../domain/verification.js";
import { EmployeePolicy } from "./employee-policy.js";
import { OwnWork } from "./own-work.js";
import { Room } from "./room.js";
import type { Stand } from "./standings.js";

// `minutes`: what is left of today for it (null: nobody counts them). `until`: it may again from then on, and not before. `no`:
// it may not, and nobody can say when.
export type GoesOn = { minutes: number | null } | { until: string } | { no: Then };

const no = (code: "not_at_work" | "no_grant" | "no_minutes", words: string): GoesOn => ({ no: then("owner", code, `${THEN[code]} ${words}`) });

@Injectable()
export class GoingOn {
  constructor(
    @Inject(OwnWork) private readonly own: OwnWork,
    @Inject(EmployeePolicy) private readonly policy: EmployeePolicy,
    @Inject(Room) private readonly room: Room,
  ) {}

  // (What a person had it run once is theirs: neither its employee's switch nor its hours nor its minutes hold it up.)
  async of(orbitId: string, s: Stand | null, o: Pick<Occurrence, "what">, missionId: string, perAttempt: number, now: number): Promise<GoesOn> {
    if (s === null) return no("not_at_work", "There is nobody of that name.");
    const { state, words, until } = s.state;
    const asked = isByHand(o);
    if (asked ? s.e.employment !== "active" && s.e.employment !== "probation" : state !== "on" && state !== "resting") return no("not_at_work", asked ? `${s.e.name} does not work now.` : words);
    if (!asked && s.mode === "observe") return no("not_at_work", "It only observes.");
    if (!asked && state === "resting") return until === null ? no("not_at_work", words) : { until };
    const held = await this.own.heldUp(orbitId, missionId);
    if (held === "stopped") return no("not_at_work", "The company's emergency stop holds everybody.");
    if (held === "ended") return no("no_grant", "Say yes to its responsibility again for it to go on.");
    if ((await this.policy.begins(orbitId, s.e)).policy === "deny") return no("no_grant", "Your policy does not let its employee begin anything by itself.");
    if (asked) return { minutes: null };
    const { left, words: spent } = await this.room.forAnother(orbitId, s, perAttempt, now);
    return spent === null ? { minutes: left } : no("no_minutes", spent);
  }
}
