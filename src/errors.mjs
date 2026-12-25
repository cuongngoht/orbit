// The three ways a run stops early, each with its own exit code, because a
// reader must be able to tell "the product is wrong" from "we never got to ask".
//
// A LEAF, with no imports of its own, because the ports need it: a child process
// that had to be killed is Blocked, not a product failure, and src/browser and
// src/database must not import from src/run. src/run/errors.mjs re-exports these
// alongside the exit codes and the defaults, so no call site had to move.
export class StepError extends Error {}   // FAIL    exit 1: a step said the product misbehaved
export class Refused extends Error {}     // REFUSED exit 2: stopped before touching the browser
export class Blocked extends Error {}     // BLOCKED exit 3: a precondition could not be established

// A disk with no room left is such a precondition, whichever write came upon it and however deep. It is said where a
// command ENDS and nowhere before: on its way there it is still the failure of one write, which a caller may have to look
// at as that. Anything else the system refused stays what was thrown, because it can be a defect, and needs its trace.
export const NO_ROOM = { ENOSPC: "there is no room left on the disk", EDQUOT: "this user has no room left on the disk" };

const roomless = (e) => !(e instanceof Blocked) && Object.hasOwn(NO_ROOM, String(e?.code));

export const outcomeOf = (e) => (roomless(e) ? new Blocked(`${NO_ROOM[e.code]} (${e.code}), and this stopped before it was done`, { cause: e }) : e);
