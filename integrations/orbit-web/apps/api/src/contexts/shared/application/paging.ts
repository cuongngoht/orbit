// HOW A LIST OF RECORDS IS READ A PAGE AT A TIME (0.8.2) -- automation's sources and executions, the mail employees
// proposed: newest first, each page ending where the next begins -- the time and id of its last item, said back exactly
// as the page gave it. A filter that names no record of the account is an empty page, never an error; one in no shape a
// filter takes is refused.
import { isWorkforceId } from "@orbit-web/contracts";
import { instantOf, invalid } from "../domain.js";

export const PAGE = 50;
export const PAGE_MAX = 100;

export interface PageQuery {
  limit: number;
  cursor: { at: string; id: string } | null;
}

// The page's size and where it starts.
export function pageOf(q: { cursor?: unknown; limit?: unknown }): PageQuery {
  const limit = q.limit === undefined || q.limit === "" ? PAGE : Number(q.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) throw invalid("invalid_request", `limit must be 1-${PAGE_MAX}`);
  return { limit, cursor: cursorOf(q.cursor) };
}

// A filter by a record's id: null when absent, `false` when it names no record that could be the account's.
export function idFilter(v: unknown): string | null | false {
  if (v === undefined || v === null || v === "") return null;
  const id = String(v);
  return isWorkforceId(id) ? id : false;
}

// A filter by one of `states` (null when absent), under the name the query gives it.
export function stateFilter<S extends string>(v: unknown, states: readonly S[], name = "state"): S | null {
  if (v === undefined || v === null || v === "") return null;
  const state = String(v);
  if (!(states as readonly string[]).includes(state)) throw invalid("invalid_request", `${name} must be one of ${states.join(", ")}`);
  return state as S;
}

// The cursor that ends a page when there is more: its last item's time and id (null: this is the last page).
export const nextCursorOf = (more: boolean, last: { at: string; id: string } | undefined): string | null => (more && last !== undefined ? `${last.at}|${last.id}` : null);

// A cursor is one a page gave: the time and id of its last item, exactly as said.
function cursorOf(v: unknown): { at: string; id: string } | null {
  if (v === undefined || v === null || v === "") return null;
  const [at, id, ...rest] = String(v).split("|");
  const instant = instantOf(at);
  if (instant === null || id === undefined || rest.length > 0 || !isWorkforceId(id)) throw invalid("invalid_request", "cursor must be one a page of this list gave");
  return { at: instant, id };
}
