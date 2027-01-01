// A COMPANY DELETED BY ITS OWNER (0.9.1, ADR 0068), so that another can be made in its place: everybody in it, their
// desks, its work and its records go; the account, its chats and research, its sign-ins, its policy and its audit log
// stay. What the owner is asked before (the company's own name typed back), and what the page says while it goes on. It
// is never taken back once it began, and never said to be over before nothing is left.
import type { Checked } from "./validate.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// What is being done now: the company's work is stopped, its employees' desks are removed from the storage, then its
// files, then its records.
export const COMPANY_DELETION_STEPS = ["stopping", "volumes", "files", "records"] as const;
export type CompanyDeletionStep = (typeof COMPANY_DELETION_STEPS)[number];

export interface CompanyDeletion {
  step: CompanyDeletionStep;
  requestedAt: string;
  requestedBy: string;
  // What the step waits for, or what went wrong the last time it was tried -- it is tried again by itself. Null: it goes on.
  waiting: string | null;
}

// What goes with the company, counted.
export interface CompanyHolds {
  departments: number;
  employees: number;
  missions: number;
  openMissions: number;
  records: number;
  repositories: number;
  databases: number;
  // Trigger rules and mission schedules.
  automations: number;
  // What its employees' desks, its teams' rooms and its files take.
  storageMiB: number;
}

export interface CompanyDeletionView {
  // Null: the account has no company.
  company: { id: string; name: string; version: number } | null;
  holds: CompanyHolds | null;
  // Null: nobody is deleting it.
  deletion: CompanyDeletion | null;
}

export interface DeleteCompanyRequest {
  confirmName: string;
}

// One name however it was typed: the spaces around and between its words, and how a keyboard composes its accents.
export const companyNameKey = (name: string): string => name.normalize("NFC").trim().replace(/\s+/g, " ");

export function checkDeleteCompany(body: unknown): Checked<DeleteCompanyRequest> {
  const ask = "type the company's name back as confirmName to delete it";
  if (!isRecord(body)) return { ok: false, errors: [ask] };
  const errors = Object.keys(body).filter((k) => k !== "confirmName").map((k) => `${k} is not a field of this request`);
  if (typeof body.confirmName !== "string" || companyNameKey(body.confirmName) === "") errors.push(ask);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { confirmName: companyNameKey(body.confirmName as string) } };
}
