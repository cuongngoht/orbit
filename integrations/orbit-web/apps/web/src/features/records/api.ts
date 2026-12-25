// THE COMPANY'S RECORDS, as the CEO Desk asks for them (0.8.2, P10): a page of records with its filters, one record, a
// file's bytes, and a person's two changes -- a record's classification and retention, and publishing again one whose
// publication failed -- each against the version read (`If-Match`). Every read is the owner's and is audited by the API;
// the page reads again when the office says its records changed.
import type { MissionOriginKind, RecordDetail, RecordList, RecordPublicationState, RecordScope, UpdateRecordRequest } from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";
import { useOfficeRead } from "../office/api";
import type { Loader } from "../../hooks/useResource";

const id = (v: string): string => encodeURIComponent(v);

export interface RecordFilters {
  scope?: RecordScope | null;
  departmentId?: string | null;
  missionId?: string | null;
  origin?: MissionOriginKind | null;
  publication?: RecordPublicationState | null;
  from?: string | null;
  to?: string | null;
  q?: string | null;
}

// The query string of a list: a filter left empty is not sent.
export function recordsQuery(f: RecordFilters, cursor: string | null = null): string {
  const q = new URLSearchParams();
  const put = (k: string, v: string | null | undefined): void => {
    if (v !== undefined && v !== null && v.trim() !== "") q.set(k, v.trim());
  };
  put("scope", f.scope);
  put("departmentId", f.departmentId);
  put("missionId", f.missionId);
  put("origin", f.origin);
  put("publication", f.publication);
  put("from", f.from);
  put("to", f.to);
  put("q", f.q);
  put("cursor", cursor);
  const s = q.toString();
  return s === "" ? "" : `?${s}`;
}

export const records = {
  list: (f: RecordFilters, cursor: string | null = null, signal?: AbortSignal) => get<RecordList>(`/api/records${recordsQuery(f, cursor)}`, signal),
  detail: (recordId: string, signal?: AbortSignal) => get<RecordDetail>(`/api/records/${id(recordId)}`, signal),
  // A file's bytes, read back and verified against their hash by the API: shown in the browser (sandboxed) when it is a
  // type a browser may show, downloaded otherwise.
  fileHref: (recordId: string, fileId: string) => `/api/records/${id(recordId)}/files/${id(fileId)}/content`,
  update: (r: Pick<RecordDetail, "id" | "version">, body: UpdateRecordRequest) => send<RecordDetail>("PATCH", `/api/records/${id(r.id)}`, body, ifMatch(r.version)),
  publishAgain: (r: Pick<RecordDetail, "id" | "version">) => send<RecordDetail>("POST", `/api/records/${id(r.id)}/publish`, {}, ifMatch(r.version)),
};

// A read of the records, read again when the office says they changed.
export function useRecordsRead<T>(load: Loader<T> | null, deps: unknown[]) {
  return useOfficeRead<T>(load, deps, ["records"], null, { keepPrevious: false });
}

// The types a browser may show as they are (sent sandboxed by the API); anything else is only downloaded.
export const PREVIEWABLE: readonly string[] = ["text/markdown", "text/plain", "text/csv", "application/json", "image/png", "image/jpeg", "application/pdf"];

export const sizeText = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
};
