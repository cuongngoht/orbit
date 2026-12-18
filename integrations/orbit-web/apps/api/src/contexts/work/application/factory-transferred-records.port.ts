// FACTORY TRANSFERRED RECORDS PORT (Work context, application; ADR 0065 §6, ADR 0061 §9):
// Lets AttemptDataService stage accepted Company Records explicitly transferred with a Software Work Order
// read-only into the Software Factory sandbox `/input/` without Work importing Factory internals.
import type { GrantedHandoffInput } from "../../execution/application/run-outcomes.port.js";

export const FACTORY_TRANSFERRED_RECORDS = Symbol("FACTORY_TRANSFERRED_RECORDS");

export interface FactoryTransferredRecordsPort {
  recordsForAssignment(orbitId: string, assignmentId: string): Promise<GrantedHandoffInput[]>;
}
