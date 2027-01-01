// WHAT A PERSON SAYS YES TO, IN ONE NAME: whose responsibility it is, and every part of its document a yes covers
// (domain/responsibility.ts). Two documents with one digest let an employee do the same; anything else has another.
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import { canonicalJson } from "@orbit-web/governance-core";
import { createHash } from "node:crypto";
import { covered } from "../domain/responsibility.js";

export const digestOf = (employeeId: string, document: ResponsibilityDocument): string => createHash("sha256").update(canonicalJson({ employeeId, covered: covered(document) })).digest("hex");
