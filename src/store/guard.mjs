// Wrap mutations as well as path resolution: a child symlink can change later.
import { Refused } from "../errors.mjs";
import { contained, outsideRepositories } from "../project/boundary.mjs";

export const storePath = (root, path) => outsideRepositories(contained(root, path));

export function guardedIo(root, io) {
  const guard = (path) => storePath(root, path);
  return { ...io, ...singlePaths(io, guard), copy: (a, b) => io.copy(guard(a), guard(b)), rename: (a, b) => io.rename(guard(a), guard(b)) };
}

function singlePaths(io, guard) {
  const names = ["write", "writePrivate", "append", "flush", "mkdir", "ensureDir", "remove", "removeFile"];
  return Object.fromEntries(names.map((name) => [name, (path, ...args) => io[name](guard(path), ...args)]));
}

// The io of a PREVIEW: it reads, and everything else is refused -- an allow-list of what reading is, so a writer added
// to the port later is refused here from its first day. Refused, and never quietly dropped: a preview that would have
// written is a bug to hear about, not one to hide. `note` is where a store reports a damaged file as it reads one, which
// a store's own binding logs in its room; a preview's caller collects it instead.
const READS = new Set(["exists", "read", "mtime", "size", "list", "bytes", "kind", "readFrom", "now", "nowMs", "sleep"]);

const writesNothing = () => {
  throw new Refused("a preview writes nothing");
};

export const readOnlyIo = (io, note = () => {}) => ({ ...Object.fromEntries(Object.entries(io).map(([name, does]) => [name, typeof does !== "function" || READS.has(name) ? does : writesNothing])), note });

// What nobody here can read, every file of it once, for whoever ends by saying so: `note` is what a port is handed. A file
// that was mended since, or taken out, is none of it by then: whoever told of it says how to ask (`stands`, by `unreadable`
// in src/store/atomic.mjs). A lock tells its own news the same way, and that is no damage.
export function damageHeard() {
  const heard = new Map();
  return { note: (n) => void (n.kind.startsWith("unreadable") && heard.set(n.say, n)), says: () => [...heard.values()].filter((n) => n.stands?.() ?? true).map((n) => n.say) };
}
