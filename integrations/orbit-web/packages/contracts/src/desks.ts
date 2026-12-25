// AN EMPLOYEE'S DESK, AS A PERSON LOOKS INTO IT AND CLEANS IT UP (Governance → Employee desks, ADR 0061). The desk is the
// directory the account owns for an employee's work: what its accepted work left there, and the toolbox it wrote for
// itself. The account's owner may look into it -- one folder at a time, or one file's text, read only, each look decided
// by the account's policy (`employee.desk.read`) and recorded with what was looked at, never what it holds -- and clean
// it up when it fills (`employee.desk.clean`): named paths, everything but the toolbox, and the dependency cache. A
// clean happens only while the employee holds no work, so nothing it is doing is disturbed and no later publish of an
// older work tree puts back what was removed; an employee that left keeps its desk read only.
//
// Orbit Web's own names at the top of a desk -- its publishing's stage, what a publish keeps of what it found in the desk
// (`.orbit`, so that the digest it answers with reads only what changed), the file system's lost+found, the marker an
// isolation check plants for a moment -- are never shown, read or removed. Only those: Orbit Web never seeds or
// publishes such a name, so nothing an employee wrote is ever hidden from the person reviewing its desk.
//
// ACCEPTED WORK ITS DESK COULD NOT TAKE (0.8.2) is kept, never dropped: an accepted assignment's work tree that the desk
// cannot hold (its quota), or that was made from the desk as it was before later accepted work changed it (published, it
// would put back what that work changed), stays in its workspace, and the owner is asked in Needs me. The employee's
// next work waits for it -- started, it would begin from a desk without what was accepted. The owner sees it apart from
// the desk's listing (GET …/desk/kept), and publishes it once the desk can hold it (POST …/desk/kept/:assignmentId/publish:
// 202 while the desk has not answered, Orbit asking on), or lets it go (…/let-go); each names the kept tree's version
// (If-Match).
import type { Checked } from "./validate.js";

export const DESK_LIMITS = {
  // A path's length, and how many paths one clean may name.
  pathLength: 1024,
  removePaths: 500,
  // The entries one folder's listing shows (the biggest first), and how much of a file's text is shown.
  entries: 2000,
  readBytes: 512 * 1024,
} as const;

// The toolbox's folders stay: what is in them may be removed, one by one.
export const DESK_TOOLBOX_DIRS = ["toolbox", "toolbox/skills", "toolbox/scripts"] as const;

const CANARY = /^\.orbit-canary-[0-9a-f]+$/;
const RESERVED = new Set([".orbit", ".orbit-publish", "lost+found"]);

// A name at the top of a desk that is Orbit Web's own, never the employee's.
export const isDeskReserved = (name: string): boolean => RESERVED.has(name) || CANARY.test(name);

// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;

// A path inside the desk, from its root, "/"-separated: relative, no "." or ".." segment, no empty segment, no control
// character, never one of Orbit Web's own names at the top. Null when it is not one.
function deskPath(v: unknown, root: boolean): string | null {
  if (typeof v !== "string" || v.length > DESK_LIMITS.pathLength || CONTROL.test(v)) return null;
  if (v === "") return root ? "" : null;
  const segments = v.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return isDeskReserved(segments[0] as string) ? null : v;
}

// A file, or a folder to remove.
export const checkDeskPath = (v: unknown): string | null => deskPath(v, false);
// A folder to list: "" is the desk's root.
export const checkDeskDir = (v: unknown): string | null => deskPath(v, true);

// What is in one folder of the desk: its files, folders and links, never followed.
export interface DeskEntry {
  name: string;
  // From the desk's root. Null when the name cannot be addressed (not valid UTF-8): it is shown, and only "empty"
  // removes it.
  path: string | null;
  type: "file" | "dir" | "link" | "other";
  // A file's size; a folder's: what everything under it holds.
  bytes: number;
  // A folder's: how many files are under it.
  files: number;
  modifiedAt: string;
  // A link's target as written (never followed).
  target: string | null;
}

// GET /api/employees/:id/desk?dir= -- one folder of the desk, read now.
export interface DeskTree {
  employee: { id: string; name: string; employment: string };
  dir: string;
  // The desk's version: how many accepted results changed it. A clean names the version it was chosen at (If-Match).
  deskVersion: number;
  // The folder's entries, the biggest first; more than DESK_LIMITS.entries is `truncated`.
  entries: DeskEntry[];
  truncated: boolean;
  // What everything under the folder holds.
  bytes: number;
  files: number;
  // The desk's and the cache's quota and what was measured in them (null: not measured).
  storage: { deskQuotaMiB: number; cacheQuotaMiB: number; deskUsedMiB: number | null; cacheUsedMiB: number | null; measuredAt: string | null };
  // Whether the desk may be cleaned now, and why not.
  clean: { allowed: boolean; why: string | null };
  asOf: string;
}

// Why the desk could not take a tree: its quota cannot hold it (`quota`: publishable once the desk has room), the desk
// moved since the tree was made from it (`moved`: published, it would put back what later accepted work changed), the
// tree holds what its own employee cannot read (`unreadable`), or its publish failed before it wrote the desk -- or the
// desk is frozen, its employee archived (`failed`). A tree kept for the quota or a failure can be published again while
// its employee is in the office; the others can only be let go.
export const DESK_KEPT_REFUSALS = ["quota", "moved", "unreadable", "failed"] as const;
export type DeskKeptRefusal = (typeof DESK_KEPT_REFUSALS)[number];

// GET /api/employees/:id/desk/kept[?asked=<assignmentId>] -- accepted work not on the desk that its owner sees, read
// apart from the desk's listing (a desk that cannot be listed still shows what its employee's next work waits for): the
// oldest first.
export interface DeskKept {
  employee: { id: string; name: string; employment: string };
  kept: DeskKeptTree[];
  // How the tree named by `asked` stands now; null when the read asked about none, or this employee has no accepted work
  // by that id.
  asked: DeskKeptAsked | null;
  asOf: string;
}

// How one accepted tree of the employee stands, read from its publication's own record -- so a page answered 202 says how
// the publish it asked for ended, never guesses it from the tree leaving the list: still being published, published (at
// the desk version it made), refused again and kept, let go, or not published (its work tree was gone).
export const DESK_ASKED_STATES = ["publishing", "published", "kept", "let_go", "not_published"] as const;
export type DeskAskedState = (typeof DESK_ASKED_STATES)[number];
export interface DeskKeptAsked {
  assignmentId: string;
  state: DeskAskedState;
  // The desk's version: the one it made, once published; otherwise as it was when the tree was last answered.
  deskVersion: number;
  // What the desk said when it did not take it (kept, not published); null otherwise.
  reason: string | null;
}

export interface DeskKeptTree {
  assignmentId: string;
  missionId: string;
  missionTitle: string;
  // kept: refused by the desk, waiting for the owner. publishing: being published -- asked by the owner, or by Orbit on
  // its own (refusal null) -- and the desk has not answered yet; nothing can be done to it meanwhile.
  state: "kept" | "publishing";
  // Why the desk refused it; null for accepted work Orbit is publishing on its own, which the desk has not refused.
  refusal: DeskKeptRefusal | null;
  // What the desk said (empty while it has not refused it).
  reason: string;
  // When it was kept (or claimed for publishing, for work Orbit publishes on its own).
  keptAt: string;
  // The desk's version then.
  deskVersion: number;
  // Whether publishing it may be tried now: it is kept for the quota or a failure, and its employee is in the office with
  // a ready sandbox. Letting it go is possible while it is kept.
  canPublish: boolean;
  // While it is being published: why the last try got no answer (Orbit asks again), or null.
  lastError: string | null;
  // The kept tree's version: publishing it or letting it go names it (If-Match).
  version: number;
}

// POST /api/employees/:id/desk/kept/:assignmentId/publish | /let-go (If-Match: the kept tree's version). A publish asked
// of a desk that has not answered within a few seconds is `publishing` (202): Orbit keeps asking, and the kept read asked
// about it (`?asked=`) says how it ends.
export interface DeskKeptResult {
  assignmentId: string;
  state: "published" | "let_go" | "publishing";
  // The desk's version after it: one more when it was published.
  deskVersion: number;
  // What the desk holds now, as the publish named it (null: not published yet, or let go).
  digest: string | null;
  version: number;
}

// GET /api/employees/:id/desk/file?path= -- one file's text, read now: the first DESK_LIMITS.readBytes of it. A file
// that is not text (a NUL byte, or not UTF-8) is named and sized; its bytes are not sent.
export interface DeskFile {
  path: string;
  bytes: number;
  text: string | null;
  truncated: boolean;
  deskVersion: number;
  modifiedAt: string;
}

// POST /api/employees/:id/desk/clean (If-Match: the desk's version): named paths, or everything but the toolbox
// ("empty"), and/or the dependency cache.
export interface DeskCleanRequest {
  remove?: string[];
  empty?: boolean;
  cache?: boolean;
}

export interface DeskCleanResult {
  // How many entries went, and the first of them by path.
  removed: number;
  paths: string[];
  // A named path that was not there (already gone).
  missing: string[];
  cacheEmptied: boolean;
  deskVersion: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const CLEAN_FIELDS = ["remove", "empty", "cache"];
const flag = (v: unknown, name: string, errors: string[]): boolean => {
  if (v === undefined) return false;
  if (typeof v !== "boolean") errors.push(`${name} must be true or false`);
  return v === true;
};

// The paths to remove, each once, and none inside another one named.
function removals(v: unknown, errors: string[]): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return (errors.push("remove must be a list of paths in the desk"), []);
  if (v.length > DESK_LIMITS.removePaths) return (errors.push(`remove names at most ${DESK_LIMITS.removePaths} paths`), []);
  const paths: string[] = [];
  for (const p of v) {
    const path = checkDeskPath(p);
    if (path === null) errors.push(`${JSON.stringify(p)} is not a path in the desk`);
    else if ((DESK_TOOLBOX_DIRS as readonly string[]).includes(path)) errors.push(`${path} is kept: remove what is in it instead`);
    else if (!paths.includes(path)) paths.push(path);
  }
  return paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)));
}

export function checkDeskClean(body: unknown): Checked<Required<DeskCleanRequest>> {
  if (!isRecord(body)) return { ok: false, errors: ["the body must be a JSON object"] };
  const errors = Object.keys(body)
    .filter((k) => !CLEAN_FIELDS.includes(k))
    .map((k) => `${k} is not a field of this request`);
  const remove = removals(body.remove, errors);
  const empty = flag(body.empty, "empty", errors);
  const cache = flag(body.cache, "cache", errors);
  if (empty && remove.length > 0) errors.push("empty removes everything but the toolbox: name no paths with it");
  if (errors.length === 0 && remove.length === 0 && !empty && !cache) errors.push("name what to remove: paths (remove), everything but the toolbox (empty), or the cache (cache)");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { remove, empty, cache } };
}
