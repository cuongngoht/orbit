// THE CEO IT WAS ASKED OF (Executive, application; ADR 0062, ADR 0067): what every errand of theirs has in common, whatever
// it is for. The CEO in office is still the one it was asked of, as their appointment stood then -- else nobody answers for
// them -- and may work; they are told the CEO's fixed words first, in their owner's name, and have ten minutes.
import { Inject, Injectable } from "@nestjs/common";
import { OrgReader } from "../../work/infrastructure/org.reader.js";
import { EmployeeEligibility, type Eligibility } from "../../workforce/application/eligibility.js";
import { TURN_FAILURES } from "../domain/conversation.js";
import { EXECUTIVE_SCRIPT } from "../infrastructure/executive-runtimes.js";
import { NotStarted, type ToollessErrand } from "./toolless-runs.js";

const MINUTES = 10;

export interface AskedCeo {
  employeeId: string;
  name: string;
  appointmentId: string;
  appointmentRevision: number;
}

@Injectable()
export class CeoInOffice {
  constructor(
    @Inject(OrgReader) private readonly org: OrgReader,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
  ) {}

  asked(orbitId: string, ceo: AskedCeo): Pick<ToollessErrand, "who" | "stands" | "script" | "minutes" | "startedBy" | "words"> {
    return { who: { employeeId: ceo.employeeId, name: ceo.name }, stands: () => this.stands(orbitId, ceo), script: EXECUTIVE_SCRIPT, minutes: MINUTES, startedBy: `owner:${orbitId}`, words: TURN_FAILURES };
  }

  private async stands(orbitId: string, asked: AskedCeo): Promise<Eligibility> {
    const ceo = (await this.org.slot(orbitId, { kind: "ceo" }, false)).incumbent;
    if (ceo === null || ceo.appointmentId !== asked.appointmentId || ceo.slotRevision !== asked.appointmentRevision || ceo.employeeId !== asked.employeeId) throw new NotStarted("ceo_changed");
    if (ceo.state === "suspended") throw new NotStarted("ceo_unavailable", `${ceo.employeeName}'s appointment as CEO is suspended.`);
    const el = await this.eligibility.of(orbitId, asked.employeeId, false);
    if (el === null || !el.eligible) throw new NotStarted("ceo_unavailable", el?.reason ?? "The employee no longer exists.");
    return el;
  }
}
