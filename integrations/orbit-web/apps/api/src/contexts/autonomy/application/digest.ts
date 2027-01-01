// WHAT A PERSON SAYS YES TO, IN ONE NAME: whose responsibility it is, and every part of its document a yes covers
// (domain/responsibility.ts). Two documents with one digest let an employee do the same; anything else has another.
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import { canonicalJson } from "@orbit-web/governance-core";
import { createHash } from "node:crypto";
import { askedOf } from "../domain/reading.js";
import { covered } from "../domain/responsibility.js";

const sha256 = (v: unknown): string => createHash("sha256").update(canonicalJson(v)).digest("hex");

export const digestOf = (employeeId: string, document: ResponsibilityDocument): string => sha256({ employeeId, covered: covered(document) });

// What an AI is asked about one thing, in one name: the same again is the same question.
export const readingKeyOf = (...of: Parameters<typeof askedOf>): string => sha256(askedOf(...of));
