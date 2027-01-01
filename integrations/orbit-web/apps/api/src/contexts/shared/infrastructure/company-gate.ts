// INTO THE COMPANY (0.9.1, ADR 0068): what every change of something of a company passes first, inside its transaction.
// Whoever deletes the company waits for those transactions to end before it counts on nothing moving; and once it is being
// deleted, whoever asks for a change is refused. What Orbit Web begins by its own clock is held by infra/db/company-fence.ts.
import type { Db } from "../../../infra/db/db.js";
import { conflictWith } from "../domain.js";

// Inside: to the end of the caller's transaction. False when the company is being deleted already.
export const entered = async (db: Db, orbitId: string): Promise<boolean> => (await db.one("SELECT workforce.company_entered($1) AS ok", [orbitId]))?.ok === true;

export const companyDeleting = () => conflictWith("company_deleting", "This company is being deleted: nothing of it changes any more.");

// What a person changes of the company outside a command of the office: who may use what, a department's policy, what is
// decided about an employee's request.
export async function enterCompany(db: Db, orbitId: string): Promise<void> {
  if (!(await entered(db, orbitId))) throw companyDeleting();
}
