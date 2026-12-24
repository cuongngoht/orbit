// WHAT THIS MACHINE WOULD NOT DO (0.7.0, ADR 0066): a disk with no room left, a folder this user may not write to, a file
// another program took away. It is no defect of Orbit's and nothing the request got wrong, so it ends as BLOCKED, in one
// line that says what to see to. As the system throws it, it would be a stack trace and an exit code that says something
// failed the check.
//
// No folder of this machine's is said: where a store or a home lies names whose it is, and an error is the first thing
// somebody pastes into a ticket. Of a file the system names, its last part is; of one in the store, where it is in there.
import { basename, sep } from "node:path";
import { Blocked } from "../errors.mjs";
import { quote } from "../quote.mjs";

const NOT_ALLOWED = "a sandbox or the file's permissions refuse it";
const NO_HANDLES = "too many files are open on this machine";

const SAYS = {
  ENOSPC: "there is no room left on the disk",
  EDQUOT: "this user has no room left on the disk",
  EFBIG: "this user may not write a file that large",
  EROFS: "the disk can only be read",
  EACCES: NOT_ALLOWED,
  EPERM: NOT_ALLOWED,
  EMFILE: NO_HANDLES,
  ENFILE: NO_HANDLES,
  ENOENT: "something it was working on is not there any more",
  EIO: "the disk could not read it or write it",
};

// The system names the call that failed. An error of the engine's own does not, and is somebody's to find by its trace.
const isSystems = (e) => typeof e?.code === "string" && typeof e.syscall === "string";

const at = (e) => (typeof e.path === "string" ? `, at ${quote(basename(e.path), 80)}` : "");

export const blockedBy = (e) => (isSystems(e) ? new Blocked(`${SAYS[e.code] ?? "this machine would not do it"} (${e.code}${at(e)})`, { cause: e }) : e);

// The store's own primitives name a file by its whole path, whichever command they serve.
export const insideStore = (e, folders) => (e instanceof Error ? Object.assign(e, { message: folders.reduce((text, folder) => text.replaceAll(`${folder}${sep}`, "").replaceAll(folder, "Orbit's store"), e.message) }) : e);
