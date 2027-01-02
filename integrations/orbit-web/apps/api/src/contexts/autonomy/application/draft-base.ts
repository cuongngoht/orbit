// Whether words can change this responsibility (0.9.1, ADR 0069): it is there, it is this employee's, it is not over, and what it
// says can be read.
import type { Responsibility } from "../domain/responsibility.js";

export const changeable = (r: Responsibility | null, employeeId: string): r is Responsibility => r !== null && r.employeeId === employeeId && r.state !== "retired" && r.problems.length === 0;
