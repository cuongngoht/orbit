// THE COMPANY'S RECORDS, as rules (0.8.2 operational hardening, P10): which acceptance makes which records, what a record
// is called, which series it is a version in, and what text of it is kept to be searched -- nothing here reads a database.
import { RECORD_LIMITS, type RecordAcceptor, type RecordScope } from "@orbit-web/contracts";

// Who accepted a hand-in, and what the producer and the acceptor hold: read when the acceptance is handled.
export interface AcceptanceFacts {
  // The mission's final result, accepted by the owner (its root), or a part accepted by its lead.
  final: boolean;
  producer: {
    employeeId: string;
    // The department the producer belongs to, and the one whose manager it is (null: none).
    departmentId: string | null;
    managesDepartmentId: string | null;
  };
  // The lead who accepted a part (null for the final result, which only the owner accepts).
  lead: { employeeId: string; isCeo: boolean; managesDepartmentId: string | null } | null;
}

export interface PlannedRecord {
  scope: RecordScope;
  departmentId: string | null;
  acceptedByKind: RecordAcceptor;
  acceptedByEmployeeId: string | null;
}

// The records an acceptance makes:
//   - the owner accepting a mission's final result: a COMPANY record, whatever the mission's origin and whoever it was
//     given to; and a DEPARTMENT record too when its producer belongs to a department;
//   - a department's manager in office accepting a part one of its members handed in: a DEPARTMENT record;
//   - the CEO in office accepting the integrated result a department's manager handed in: a record of THAT department;
//   - any other lead accepting a part (an employee its assistant, a manager a member of another department): nothing --
//     intermediate work, kept by whoever accepted it.
export function recordsOfAcceptance(f: AcceptanceFacts): PlannedRecord[] {
  if (f.final) {
    const company: PlannedRecord = { scope: "company", departmentId: null, acceptedByKind: "owner", acceptedByEmployeeId: null };
    if (f.producer.departmentId === null) return [company];
    return [company, { scope: "department", departmentId: f.producer.departmentId, acceptedByKind: "owner", acceptedByEmployeeId: null }];
  }
  const lead = f.lead;
  if (lead === null) return [];
  if (f.producer.departmentId !== null && lead.managesDepartmentId === f.producer.departmentId) {
    return [{ scope: "department", departmentId: f.producer.departmentId, acceptedByKind: "manager", acceptedByEmployeeId: lead.employeeId }];
  }
  if (lead.isCeo && f.producer.managesDepartmentId !== null) {
    return [{ scope: "department", departmentId: f.producer.managesDepartmentId, acceptedByKind: "ceo", acceptedByEmployeeId: lead.employeeId }];
  }
  return [];
}

// The series a record is a version in: a template's or a schedule's results over time, else the mission's -- and, for a
// part, the part's own key within it.
export function seriesKeyOf(o: { missionId: string; templateId: string | null; scheduleId: string | null; unitKey: string | null }): string {
  const base = o.templateId !== null ? `template:${o.templateId}` : o.scheduleId !== null ? `schedule:${o.scheduleId}` : `mission:${o.missionId}`;
  return (o.unitKey === null ? base : `${base}:unit:${o.unitKey}`).slice(0, 200);
}

// eslint-disable-next-line no-control-regex -- control characters are what is removed from a title
const oneLine = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

// What a record is called: its mission's title, and the part's key for a part.
export function titleOf(missionTitle: string, unitKey: string | null): string {
  const t = oneLine(unitKey === null ? missionTitle : `${missionTitle} — ${unitKey}`);
  return (t.length > 0 ? t : "Accepted work").slice(0, RECORD_LIMITS.title);
}

// Text a person or the CEO may search and quote, as kept: no control characters but line breaks, bounded.
export function cleanText(s: string, max: number): string {
  return s
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex -- control characters (but line breaks) are what is removed
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

// The excerpt a record keeps: each file's text (bounded), in order, the whole bounded again.
export function excerptOf(parts: readonly { name: string; text: string }[]): string | null {
  const kept: string[] = [];
  let left = RECORD_LIMITS.excerpt;
  for (const p of parts) {
    const text = cleanText(p.text, RECORD_LIMITS.excerptPerFile);
    if (text.length === 0) continue;
    const piece = `# ${oneLine(p.name)}\n${text}`.slice(0, left);
    kept.push(piece);
    left -= piece.length + 2;
    if (left <= 0) break;
  }
  return kept.length === 0 ? null : kept.join("\n\n").slice(0, RECORD_LIMITS.excerpt);
}

// How a file's text is read for its excerpt: by its media type, else its name. Anything else keeps no excerpt (an image,
// an archive): it is still verified and kept.
export type TextReader = "text" | "markdown" | "docx" | "pdf" | null;

export function readerOf(mediaType: string, name: string): TextReader {
  const type = mediaType.toLowerCase().split(";")[0]?.trim() ?? "";
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (type === "text/markdown" || ext === "md") return "markdown";
  if (type.startsWith("text/") || type === "application/json" || ["txt", "csv", "json", "log"].includes(ext)) return "text";
  if (type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || ext === "docx") return "docx";
  if (type === "application/pdf" || ext === "pdf") return "pdf";
  return null;
}
