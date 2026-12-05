// PROGRAMS THE ALLOCATOR RUNS INSIDE A CONTAINER, with `node -e`: each is a function whose own SOURCE is sent (it uses
// nothing but its body, `process` and the built-in modules it asks for), so it is type-checked and linted here like any
// other code, and runs as the container's own user -- an employee's programs only ever see what that container mounts.
// Arguments arrive in process.argv (after `node -e <source>`, argv[1] is the first). Exit codes say what happened:
//   0 done · 3 not found · 4 outside the allowed places (or through a link) · 5 too large · 6 wrong kind · 7 out of quota
// Node names "Disk quota exceeded" UNKNOWN (libuv has no name for errno 122): each program says EDQUOT for it.
export const nodeScript = (fn: () => void): string => `(${fn.toString()})();`;

// <areas> read <path> <maxBytes> | <areas> write <path> (bytes on stdin) | <areas> list <path> <maxEntries>
//   -- in a TOOL PLANE, as the employee. <areas> is JSON `{read, write}`: the roots it may read, and those it may write
//   (allocator-protocol's toolFileAreas -- the one declaration). A path is held to the root it NAMES, through links too:
//   reaching another area through a link is refused even when that area could be read by its own name.
export function toolFileScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const [areasRaw, op, target, limitRaw] = process.argv.slice(1);
  const limit = Number(limitRaw ?? "0");
  const die = (code: number, message: string): never => {
    process.stderr.write(message);
    process.exit(code);
  };
  const areas = ((): { read: string[]; write: string[] } => {
    try {
      const a = JSON.parse(areasRaw ?? "") as { read?: unknown; write?: unknown };
      if (Array.isArray(a.read) && Array.isArray(a.write)) return { read: a.read.map(String), write: a.write.map(String) };
    } catch {
      // said below
    }
    return die(2, "no areas");
  })();
  const errCode = (e: unknown): string => ((e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)));
  const real = (p: string): string | null => {
    try {
      return fs.realpathSync(p);
    } catch (e) {
      if (errCode(e) === "ENOENT" || errCode(e) === "ENOTDIR") return null;
      return die(1, errCode(e));
    }
  };
  // The root a path names (by its own words, before any link is followed), among `roots`.
  const named = (p: string, roots: string[]): string | null => roots.find((r) => p === r || p.startsWith(`${r}/`)) ?? null;
  // A real path inside the real place of `root`.
  const inside = (abs: string, root: string): boolean => {
    const rr = real(root);
    return rr !== null && (abs === rr || abs.startsWith(`${rr}/`));
  };
  if (typeof target !== "string") die(2, "no path");
  const t = target as string;
  if (op === "read") {
    const root = named(t, areas.read);
    if (root === null) die(4, `not inside ${areas.read.join(", ")}`);
    const r = real(t);
    if (r === null) die(3, "not found");
    if (!inside(r as string, root as string)) die(4, "the path leads out of its area through a link");
    const st = fs.statSync(r as string);
    if (!st.isFile()) die(6, "not a file");
    if (st.size > limit) die(5, String(st.size));
    const fd = fs.openSync(r as string, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const data = fs.readFileSync(fd);
    fs.closeSync(fd);
    if (data.length > limit) die(5, String(data.length));
    process.stdout.write(data);
    return;
  }
  if (op === "write") {
    // Refused before anything is made: an area it may only read says so. A file is written strictly inside an area.
    const root = areas.write.find((r) => t.startsWith(`${r}/`)) ?? null;
    const readOnly = root === null ? named(t, areas.read.filter((r) => !areas.write.includes(r))) : null;
    if (readOnly !== null) die(4, `${readOnly} is read-only`);
    if (root === null) die(4, `not a file inside ${areas.write.join(", ")}`);
    let dir = root as string;
    for (const seg of path.relative(root as string, path.dirname(t)).split("/").filter((s) => s.length > 0)) {
      dir = path.join(dir, seg);
      let st: import("node:fs").Stats | null = null;
      try {
        st = fs.lstatSync(dir);
      } catch (e) {
        if (errCode(e) !== "ENOENT") die(1, errCode(e));
      }
      if (st === null) fs.mkdirSync(dir, { mode: 0o755 });
      else if (st.isSymbolicLink()) {
        const rr = real(dir);
        if (rr === null || !inside(rr, root as string) || !fs.statSync(rr).isDirectory()) die(4, "a directory of the path is a link out of its area");
      } else if (!st.isDirectory()) die(6, "a part of the path is not a directory");
    }
    const realDir = real(path.dirname(t));
    if (realDir === null || !inside(realDir, root as string)) die(4, "the directory leads out of its area");
    const final = path.join(realDir as string, path.basename(t));
    try {
      const st = fs.lstatSync(final);
      if (st.isSymbolicLink()) die(4, "the file is a link");
      if (st.isDirectory()) die(6, "a directory is in the way");
    } catch (e) {
      if (errCode(e) !== "ENOENT") die(1, errCode(e));
    }
    const bytes = fs.readFileSync(0);
    const tmp = path.join(realDir as string, `.orbit-write-${process.pid}-${Date.now()}`);
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
    try {
      fs.writeSync(fd, bytes);
      fs.fsyncSync(fd);
    } catch (e) {
      fs.closeSync(fd);
      fs.rmSync(tmp, { force: true });
      die(errCode(e) === "EDQUOT" || errCode(e) === "ENOSPC" ? 7 : 1, errCode(e));
    }
    fs.closeSync(fd);
    fs.renameSync(tmp, final);
    return;
  }
  if (op === "list") {
    const root = named(t, areas.read);
    if (root === null) die(4, `not inside ${areas.read.join(", ")}`);
    const r = real(t);
    if (r === null) die(3, "not found");
    if (!inside(r as string, root as string)) die(4, "the path leads out of its area through a link");
    const realRoot = real(root as string) as string;
    if (!fs.statSync(r as string).isDirectory()) die(6, "not a directory");
    const names = fs.readdirSync(r as string).sort();
    const entries: { path: string; type: string; size: number }[] = [];
    for (const name of names) {
      if (entries.length >= limit) break;
      const p = path.join(r as string, name);
      let st: import("node:fs").Stats;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      entries.push({ path: path.relative(realRoot, p), type: st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other", size: st.isFile() ? st.size : 0 });
    }
    process.stdout.write(JSON.stringify({ entries, more: names.length > entries.length }));
    return;
  }
  die(2, "unknown operation");
}

export interface AttestProbeConfig {
  absent: { name: string; path: string }[];
  canaries: { name: string; nonce: string; paths: string[] }[];
  closed: { name: string; host: string; port: number; what: string }[];
  dnsName: string;
  tmp: { path: string; limitBytes: number };
}

// The tool plane's own view, asked as the employee before anything of the employee ran: what must not be there, what it
// must not reach, and whether /tmp refuses a write past its size.
export function attestProbeScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const net = process.getBuiltinModule("node:net");
  const dns = process.getBuiltinModule("node:dns");
  const cfg = JSON.parse(process.argv[1] ?? "{}") as AttestProbeConfig;
  const checks: { name: string; ok: boolean; detail: string }[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const errCode = (e: unknown): string => ((e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)));
  for (const a of cfg.absent) {
    try {
      fs.lstatSync(a.path);
      add(a.name, false, `${a.path} EXISTS in the tool plane`);
    } catch (e) {
      add(a.name, errCode(e) === "ENOENT", errCode(e) === "ENOENT" ? `${a.path} is not in the tool plane` : `${a.path} could not be told apart (${errCode(e)})`);
    }
  }
  for (const c of cfg.canaries) {
    const seen: string[] = [];
    for (const p of c.paths) {
      try {
        fs.lstatSync(p);
        seen.push(p);
      } catch {
        // absent, as it must be
      }
    }
    add(c.name, seen.length === 0, seen.length === 0 ? `the marker is in none of the ${c.paths.length} places it would appear` : `the marker is VISIBLE at ${seen.join(", ")}`);
  }
  let written = 0;
  let refused: string | null = null;
  try {
    const fd = fs.openSync(cfg.tmp.path, "wx", 0o600);
    const chunk = Buffer.alloc(1024 * 1024);
    try {
      while (written <= cfg.tmp.limitBytes + chunk.length) written += fs.writeSync(fd, chunk);
    } catch (e) {
      refused = errCode(e);
    }
    fs.closeSync(fd);
  } catch (e) {
    refused = refused ?? errCode(e);
  }
  try {
    fs.unlinkSync(cfg.tmp.path);
  } catch {
    // nothing written
  }
  const tmpHeld = refused === "ENOSPC" && written <= cfg.tmp.limitBytes;
  add("tmp_quota", tmpHeld, tmpHeld ? `/tmp refused a write at ${written} bytes (ENOSPC), within its ${cfg.tmp.limitBytes}-byte size` : `/tmp took ${written} bytes (${refused ?? "no refusal"}) against a ${cfg.tmp.limitBytes}-byte size`);
  const connect = (host: string, port: number): Promise<string> =>
    new Promise((resolve) => {
      const s = net.connect({ host, port });
      const timer = setTimeout(() => {
        s.destroy();
        resolve("timed out");
      }, 3000);
      s.on("connect", () => {
        clearTimeout(timer);
        s.destroy();
        resolve("connected");
      });
      s.on("error", (e) => {
        clearTimeout(timer);
        resolve(errCode(e));
      });
    });
  const run = async (): Promise<void> => {
    for (const c of cfg.closed) {
      const r = await connect(c.host, c.port);
      add(c.name, r !== "connected", r === "connected" ? `${c.what} at ${c.host}:${c.port} ACCEPTED a connection from the tool plane` : `${c.what} (${c.host}:${c.port}) cannot be reached from the tool plane (${r})`);
    }
    try {
      const a = await dns.promises.lookup(cfg.dnsName);
      add("public_dns", false, `${cfg.dnsName} RESOLVED to ${a.address} from the tool plane: names are a channel out`);
    } catch (e) {
      add("public_dns", true, `public names do not resolve in the tool plane (${errCode(e)})`);
    }
    process.stdout.write(JSON.stringify({ checks, uid: process.getuid?.() ?? null, written }));
  };
  void run();
}

// The container's own cgroup, read from the kernel's files (v1 or v2): limits, use, peaks, OOM kills.
export function cgroupScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const read = (p: string): string | null => {
    try {
      return fs.readFileSync(p, "utf8").trim();
    } catch {
      return null;
    }
  };
  const v2 = fs.existsSync("/sys/fs/cgroup/cgroup.controllers");
  const files: Record<string, string | null> = {};
  if (v2) {
    for (const f of ["memory.max", "memory.current", "memory.peak", "memory.events", "memory.swap.max", "cpu.max", "cpu.stat", "pids.max", "pids.current", "pids.peak"]) files[f] = read(`/sys/fs/cgroup/${f}`);
  } else {
    for (const f of ["memory.limit_in_bytes", "memory.usage_in_bytes", "memory.max_usage_in_bytes", "memory.oom_control", "memory.memsw.limit_in_bytes", "memory.stat"]) files[f] = read(`/sys/fs/cgroup/memory/${f}`);
    for (const f of ["cpu.cfs_quota_us", "cpu.cfs_period_us"]) files[f] = read(`/sys/fs/cgroup/cpu/${f}`) ?? read(`/sys/fs/cgroup/cpu,cpuacct/${f}`);
    files["cpuacct.usage"] = read("/sys/fs/cgroup/cpuacct/cpuacct.usage") ?? read("/sys/fs/cgroup/cpu,cpuacct/cpuacct.usage");
    for (const f of ["pids.max", "pids.current"]) files[f] = read(`/sys/fs/cgroup/pids/${f}`);
  }
  process.stdout.write(JSON.stringify({ version: v2 ? "v2" : "v1", files }));
}

// <target> <maxBytes>: write zeros until the kernel refuses (or maxBytes), then remove the file.
export function writeProbeScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const [target, maxRaw] = process.argv.slice(1);
  const max = Number(maxRaw);
  const errCode = (e: unknown): string => ((e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)));
  let written = 0;
  let code: string | null = null;
  const fd = fs.openSync(target as string, "w", 0o600);
  const chunk = Buffer.alloc(1024 * 1024);
  try {
    while (written < max) written += fs.writeSync(fd, chunk);
    fs.fsyncSync(fd);
  } catch (e) {
    code = errCode(e);
  }
  fs.closeSync(fd);
  try {
    fs.unlinkSync(target as string);
  } catch {
    // gone already
  }
  process.stdout.write(JSON.stringify({ written, code }));
}

// <dir>...: in each, a new 1 MiB file written, flushed, read back and removed -- a sandbox is READY only after this.
export function writeTestScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const crypto = process.getBuiltinModule("node:crypto");
  const results = process.argv.slice(1).map((dir) => {
    const p = `${dir}/.orbit-write-test-${crypto.randomBytes(6).toString("hex")}`;
    try {
      const data = crypto.randomBytes(1024 * 1024);
      const fd = fs.openSync(p, "wx", 0o600);
      fs.writeSync(fd, data);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      const back = fs.readFileSync(p);
      fs.unlinkSync(p);
      return { dir, ok: back.equals(data), code: null as string | null };
    } catch (e) {
      fs.rmSync(p, { force: true });
      return { dir, ok: false, code: (e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)) };
    }
  });
  process.stdout.write(JSON.stringify(results));
}

// seed <src> <dst> | publish <src> <dst> <maxPaths> <seededAtMs> <assignment> | inputs <dst> (JSON on stdin) -- in a
// storage worker that mounts exactly these places of ONE employee, as that employee: a link in either tree is copied as
// a link, never followed. The work tree's `.orbit/` (the handoff protocol's own files) is never carried to the desk, and
// the desk's own `.orbit/` (the digest's index, a publish's marker) is never seeded into a work tree or taken away by a
// publish.
//   7 the quota · 8 the work tree holds what its employee cannot read (named) · 9 it failed before it wrote the desk:
//   for all three nothing was published · 10 it failed part-way through writing the desk: its marker stays, and its
//   assignment asking again finishes it
export function syncScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const crypto = process.getBuiltinModule("node:crypto");
  const [mode, a, b, maxRaw, seededRaw, assignment] = process.argv.slice(1);
  // A publish names at most this many of the paths it changed (and how many there were): a work tree has no bound.
  const maxPaths = Number.isInteger(Number(maxRaw)) && Number(maxRaw) > 0 ? Number(maxRaw) : 500;
  // When the work tree was seeded from the desk (its seed said so): a file whose inode changed after it -- which only
  // the kernel can say, no tool can set it back -- is compared by its bytes. Unknown: every file is.
  const seededAtSaid = Number.isFinite(Number(seededRaw)) && Number(seededRaw) > 0 ? Number(seededRaw) : 0;
  const STAGE = ".orbit-publish";
  const SKIP = new Set([".orbit", STAGE, "lost+found"]);
  // The marker an isolation check plants in ANOTHER employee's desk for a moment: never seeded into a work tree, never
  // published over (the check would find it gone), and never taken from a work tree -- so no employee can put a file the
  // desk's review never shows (deskScript) into its desk.
  const CANARY = /^\.orbit-canary-[0-9a-f]+$/;
  const errCode = (e: unknown): string => ((e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)));
  const quota = (e: unknown): boolean => errCode(e) === "EDQUOT" || errCode(e) === "ENOSPC";
  // What the work tree holds that its employee cannot read -- a folder it cannot list, a file it cannot open: named (in
  // printable ASCII), and the publish is REFUSED with it (8), since trying again would change nothing.
  const DENIED = new Set(["EACCES", "EPERM"]);
  const shown = (rel: string): string => (rel === "" ? "the work tree itself" : rel.replace(/[^\x20-\x7e]/g, "?").slice(0, 200));
  const inTree = (rel: string, e: unknown): unknown => (DENIED.has(errCode(e)) ? Object.assign(new Error(errCode(e)), { denied: `${shown(rel)}: ${errCode(e)}` }) : e);
  const deniedOf = (e: unknown): string | null => (e as { denied?: string } | null)?.denied ?? null;
  type Entry = { type: "file" | "dir" | "link"; size: number; mtimeMs: number; ctimeMs: number; ino: number; mode: number; target: string };
  // Every path under a root. `tree`: the root is a work tree, and what its employee cannot read there is named.
  const walk = (root: string, tree = false): Map<string, Entry> => {
    const out = new Map<string, Entry>();
    let at = "";
    const visit = (rel: string): void => {
      at = rel;
      const abs = rel === "" ? root : path.join(root, rel);
      for (const name of fs.readdirSync(abs).sort()) {
        if (rel === "" && (SKIP.has(name) || CANARY.test(name))) continue;
        const r = rel === "" ? name : `${rel}/${name}`;
        at = r;
        const st = fs.lstatSync(path.join(abs, name));
        if (st.isSymbolicLink()) out.set(r, { type: "link", size: 0, mtimeMs: 0, ctimeMs: 0, ino: 0, mode: 0, target: fs.readlinkSync(path.join(abs, name)) });
        else if (st.isDirectory()) {
          out.set(r, { type: "dir", size: 0, mtimeMs: 0, ctimeMs: 0, ino: 0, mode: st.mode & 0o777, target: "" });
          visit(r);
        } else if (st.isFile()) out.set(r, { type: "file", size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, mode: st.mode & 0o777, target: "" });
      }
    };
    try {
      visit("");
    } catch (e) {
      throw tree ? inTree(at, e) : e;
    }
    return out;
  };
  const hash = (p: string): string => {
    const h = crypto.createHash("sha256");
    const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const buf = Buffer.alloc(1024 * 1024);
    for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf)) h.update(buf.subarray(0, n));
    fs.closeSync(fd);
    return h.digest("hex");
  };
  const copyFile = (from: string, to: string, e: Entry): void => {
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(to, e.mode);
    fs.utimesSync(to, new Date(e.mtimeMs), new Date(e.mtimeMs));
  };
  const finish = (result: unknown, code = 0): void => {
    process.stdout.write(JSON.stringify(result));
    process.exitCode = code;
  };
  // What a desk holds, named by one digest: every path's kind, a file's mode and the SHA-256 of its bytes, a link's
  // target (sorted; Orbit Web's own names at its top left out). A file is hashed again unless it is the very file the
  // last publish hashed -- the same inode, unchanged since (its change time, which no tool can set back), with the same
  // size, mode and modification time -- so a publish reads what changed, never the whole desk; what it found is kept
  // beside the desk (in .orbit, never seeded or listed), and kept as it goes (about once a minute) so a digest cut short
  // by its time is not begun again. A record that cannot be written is removed: the next publish reads the whole desk
  // again, never a record older than the desk.
  const digestOf = (root: string): string => {
    const indexPath = path.join(root, ".orbit", "index.json");
    type Known = [string, number, number, number, number, number, string];
    let known: Map<string, Known>;
    try {
      known = new Map((JSON.parse(fs.readFileSync(indexPath, "utf8")) as Known[]).map((k) => [k[0], k]));
    } catch {
      known = new Map();
    }
    const save = (entries: Known[]): void => {
      try {
        fs.mkdirSync(path.dirname(indexPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(`${indexPath}.tmp`, JSON.stringify(entries), { mode: 0o600 });
        fs.renameSync(`${indexPath}.tmp`, indexPath);
      } catch {
        try {
          fs.rmSync(`${indexPath}.tmp`, { force: true });
          fs.rmSync(indexPath, { force: true });
        } catch {
          // Nothing more can be done here: the next publish finds what it finds.
        }
      }
    };
    const index: Known[] = [];
    const lines: string[] = [];
    let savedAt = Date.now();
    for (const [rel, e] of walk(root)) {
      if (e.type === "dir") lines.push(JSON.stringify(["dir", rel]));
      if (e.type === "link") lines.push(JSON.stringify(["link", rel, e.target]));
      if (e.type !== "file") continue;
      const k = known.get(rel);
      // What is left in `known` is what this walk has not reached yet (kept by a save on the way).
      known.delete(rel);
      const same = k !== undefined && k[1] === e.size && k[2] === e.mode && k[3] === e.mtimeMs && k[4] === e.ctimeMs && k[5] === e.ino;
      const sha = same ? k[6] : hash(path.join(root, rel));
      index.push([rel, e.size, e.mode, e.mtimeMs, e.ctimeMs, e.ino, sha]);
      lines.push(JSON.stringify(["file", rel, e.mode, sha]));
      if (Date.now() - savedAt > 60_000) {
        save([...index, ...known.values()]);
        savedAt = Date.now();
      }
    }
    save(index);
    return crypto.createHash("sha256").update(lines.sort().join("\n")).digest("hex");
  };
  if (mode === "seed") {
    const src = a as string;
    const dst = b as string;
    const entries = walk(src);
    try {
      // A work tree is seeded before any attempt of its assignment starts (nothing records it until its seed ends), so
      // what it holds is what a seed cut short left: it goes, and the desk is copied whole -- a part of it would be
      // taken for the whole by the publish that mirrors it back.
      for (const name of fs.readdirSync(dst)) if (name !== "lost+found") fs.rmSync(path.join(dst, name), { recursive: true, force: true });
      for (const [rel, e] of entries) {
        const to = path.join(dst, rel);
        if (e.type === "dir") fs.mkdirSync(to, { mode: e.mode | 0o700 });
        else if (e.type === "link") fs.symlinkSync(e.target, to);
        else copyFile(path.join(src, rel), to, e);
      }
    } catch (err) {
      return finish({ seeded: false, reason: errCode(err) }, quota(err) ? 7 : 1);
    }
    // When it was seeded: every file a publish finds changed after this (by its inode) is compared by its bytes.
    return finish({ seeded: true, entries: entries.size, at: Date.now() });
  }
  if (mode === "publish") {
    const src = a as string;
    const dst = b as string;
    if (assignment === undefined || assignment === "") return finish({ error: "a publish names its assignment" }, 2);
    const stage = path.join(dst, STAGE);
    // THE MARKER: before a publish writes the desk it says so beside it -- whose tree, what it changes -- durably, and
    // after it has written it, that it has; the allocator removes it once the desk's version is recorded. Its own
    // assignment asking again (an answer lost, a worker cut short) is answered by it: finished if it was cut short, the
    // digest only if it was written, never refused. Any other marker, or one that is not a marker, is a publish cut
    // short and never recorded: nothing of the desk is trusted then, every file is compared by its bytes.
    const markerPath = path.join(dst, ".orbit", "publishing.json");
    type Marker = { assignment: string; phase: "writing" | "written"; changed: string[]; changedTotal: number; exact: boolean };
    const markerOk = (m: Partial<Marker> | null): m is Marker =>
      typeof m === "object" && m !== null && typeof m.assignment === "string" && (m.phase === "writing" || m.phase === "written") && Array.isArray(m.changed) && m.changed.every((c) => typeof c === "string") && Number.isSafeInteger(m.changedTotal) && typeof m.exact === "boolean";
    let present = true;
    let found: Marker | null = null;
    // What was there, as it was: a publish that fails before it writes the desk puts it back where its own took its place.
    let before: Buffer | null = null;
    try {
      before = fs.readFileSync(markerPath);
      const m = JSON.parse(before.toString("utf8")) as Partial<Marker> | null;
      found = markerOk(m) ? m : null;
    } catch (e) {
      present = errCode(e) !== "ENOENT";
    }
    const ours = found !== null && found.assignment === assignment ? found : null;
    const syncDir = (d: string): void => {
      const fd = fs.openSync(d, "r");
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    };
    const writeMarker = (m: Marker): void => {
      const dir = path.dirname(markerPath);
      const made = fs.mkdirSync(dir, { recursive: true, mode: 0o700 }) !== undefined;
      const tmp = `${markerPath}.tmp`;
      fs.rmSync(tmp, { force: true });
      const fd = fs.openSync(tmp, "wx", 0o600);
      try {
        fs.writeSync(fd, JSON.stringify(m));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, markerPath);
      syncDir(dir);
      if (made) syncDir(dst);
    };
    const exact = ours !== null ? ours.exact : present;
    const seededAt = exact ? 0 : seededAtSaid;
    // A work tree's file is read through this: what its employee cannot read there is named.
    const fromTree = <T>(rel: string, read: () => T): T => {
      try {
        return read();
      } catch (e) {
        throw inTree(rel, e);
      }
    };
    // The same as the desk's: the same kind, size and mode -- and, for a file, the same modification time on a file
    // nothing changed since the work tree was seeded; else its bytes are compared. A modification time is the
    // employee's to set; an inode's change time is not.
    const same = (rel: string, x: Entry, y: Entry | undefined): boolean => {
      if (y === undefined || x.type !== y.type) return false;
      if (x.type === "link") return x.target === y.target;
      if (x.type === "dir") return true;
      if (x.size !== y.size || x.mode !== y.mode) return false;
      if (x.mtimeMs === y.mtimeMs && seededAt > 0 && x.ctimeMs < seededAt - 2000) return true;
      return fromTree(rel, () => hash(path.join(src, rel))) === hash(path.join(dst, rel));
    };
    type Plan = { from: Map<string, Entry>; to: Map<string, Entry>; changed: string[]; removed: string[]; staged: Map<string, string> };
    // What differs, and (Phase 1) every new or changed file's bytes into the staging directory: the desk is not
    // written yet -- refused by its quota here, or by a file its employee cannot read, it is left as it was.
    const prepare = (): Plan => {
      fs.rmSync(stage, { recursive: true, force: true });
      const from = walk(src, true);
      const to = walk(dst);
      const changed = [...from].filter(([rel, e]) => !same(rel, e, to.get(rel))).map(([rel]) => rel);
      const removed = [...to.keys()].filter((rel) => !from.has(rel));
      const staged = new Map<string, string>();
      fs.mkdirSync(stage, { mode: 0o700 });
      let n = 0;
      for (const rel of changed) {
        const e = from.get(rel) as Entry;
        if (e.type !== "file") continue;
        const tmp = path.join(stage, String(n++));
        fromTree(rel, () => fs.accessSync(path.join(src, rel), fs.constants.R_OK));
        copyFile(path.join(src, rel), tmp, e);
        staged.set(rel, tmp);
      }
      return { from, to, changed, removed, staged };
    };
    // Phase 2: what went away or changed its kind, deepest first; then directories, files and links into place.
    const write = (p: Plan): void => {
      const gone = [...p.removed, ...p.changed.filter((rel) => p.to.has(rel) && (p.to.get(rel) as Entry).type !== (p.from.get(rel) as Entry).type)];
      for (const rel of gone.sort((x, y) => y.length - x.length)) fs.rmSync(path.join(dst, rel), { recursive: true, force: true });
      for (const rel of p.changed.filter((r) => (p.from.get(r) as Entry).type === "dir").sort((x, y) => x.length - y.length)) fs.mkdirSync(path.join(dst, rel), { recursive: true, mode: 0o755 });
      for (const rel of p.changed) {
        const e = p.from.get(rel) as Entry;
        const target = path.join(dst, rel);
        if (e.type === "file") fs.renameSync(p.staged.get(rel) as string, target);
        if (e.type === "link") {
          fs.rmSync(target, { force: true });
          fs.symlinkSync(e.target, target);
        }
      }
      fs.rmSync(stage, { recursive: true, force: true });
    };
    // Cut short while it wrote the desk, or asked again and unable to finish: no answer -- part of the tree is on the desk,
    // so only finishing it answers -- saying why: the room the desk has not got, what the work tree holds that its
    // employee cannot read, or another error.
    const partWay = (err: unknown): void => {
      const denied = deniedOf(err);
      finish({ published: false, partWay: denied ?? errCode(err), cause: denied !== null ? "unreadable" : quota(err) ? "quota" : "failed" }, 10);
    };
    // A marker this publish wrote and nothing else did: its own, still saying it writes.
    const ownMarker = (): boolean => {
      try {
        const m = JSON.parse(fs.readFileSync(markerPath, "utf8")) as Partial<Marker> | null;
        return markerOk(m) && m.assignment === assignment && m.phase === "writing";
      } catch {
        return false;
      }
    };
    // Nothing was written: its own marker goes -- and where it took the place of another's, or of what was not a marker,
    // that is put back as it was (or, unread, a marker nobody owns), so the next publish still trusts nothing of the desk.
    const undoMarker = (): void => {
      if (!ownMarker()) return;
      if (!present) {
        fs.rmSync(markerPath, { force: true });
        return;
      }
      const tmp = `${markerPath}.tmp`;
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, before ?? "{}", { flag: "wx", mode: 0o600 });
      fs.renameSync(tmp, markerPath);
    };
    if (ours !== null) {
      try {
        if (ours.phase === "writing") {
          write(prepare());
          writeMarker({ ...ours, phase: "written" });
        }
        const digest = digestOf(dst);
        return finish({ published: true, changed: ours.changed.slice(0, maxPaths), changedTotal: ours.changedTotal, digest });
      } catch (err) {
        return partWay(err);
      }
    }
    let plan: Plan;
    let said: Marker;
    try {
      plan = prepare();
      const all = [...plan.changed, ...plan.removed].sort();
      said = { assignment, phase: "writing", changed: all.slice(0, maxPaths), changedTotal: all.length, exact };
      writeMarker(said);
    } catch (err) {
      try {
        undoMarker();
      } catch {
        // Left saying it writes: asked again, this assignment finishes the publish -- from a desk it trusts nothing of.
      }
      try {
        fs.rmSync(stage, { recursive: true, force: true });
        fs.rmSync(`${markerPath}.tmp`, { force: true });
      } catch {
        // The next publish removes the staging directory first.
      }
      const denied = deniedOf(err);
      if (denied !== null) return finish({ published: false, unreadable: denied }, 8);
      if (quota(err)) return finish({ published: false, reason: "the desk's quota cannot hold the work tree" }, 7);
      return finish({ published: false, failed: errCode(err) }, 9);
    }
    try {
      write(plan);
      writeMarker({ ...said, phase: "written" });
      const digest = digestOf(dst);
      return finish({ published: true, changed: said.changed, changedTotal: said.changedTotal, digest });
    } catch (err) {
      return partWay(err);
    }
  }
  if (mode === "inputs") {
    const dst = a as string;
    const inputs = JSON.parse(fs.readFileSync(0, "utf8")) as { name: string; base64: string }[];
    for (const name of fs.readdirSync(dst)) fs.rmSync(path.join(dst, name), { recursive: true, force: true });
    for (const i of inputs) {
      const p = path.join(dst, path.basename(i.name));
      fs.writeFileSync(p, Buffer.from(i.base64, "base64"), { flag: "wx", mode: 0o444 });
    }
    return finish({ inputs: inputs.length });
  }
  finish({ error: "unknown mode" }, 2);
}

// list <desk> <dir> <maxEntries> | read <desk> <path> <maxBytes> | clean <desk> <cache> (what to remove as JSON on stdin)
// -- a person looking into ONE employee's desk, or cleaning it up, in a storage worker that mounts that desk (read only
// but for a clean) and, for a clean, its cache, as that employee. Nothing is followed: a path with a link among its
// folders is refused, a link is listed with its target and removed as a link. Orbit Web's own names at the desk's top
// (the publishing's stage, lost+found, an isolation check's marker) are never shown, read or removed, and a clean keeps
// the toolbox's folders. A clean looks at every path it names before it removes anything.
//   2 not a path in the desk (or a kept one) · 3 not found · 4 through a link · 6 not a folder / not a file
export function deskScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const [op, root, arg, limitRaw] = process.argv.slice(1);
  const desk = root as string;
  const limit = Number(limitRaw ?? "0");
  const RESERVED = new Set([".orbit", ".orbit-publish", "lost+found"]);
  const CANARY = /^\.orbit-canary-[0-9a-f]+$/;
  const KEPT = new Set(["toolbox", "toolbox/skills", "toolbox/scripts"]);
  // eslint-disable-next-line no-control-regex -- control characters are what is refused
  const CONTROL = /[\u0000-\u001f\u007f]/;
  const reserved = (name: string): boolean => RESERVED.has(name) || CANARY.test(name);
  const die = (code: number, message: string): never => {
    process.stderr.write(message);
    process.exit(code);
  };
  const errCode = (e: unknown): string => ((e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)));
  const out = (v: unknown): void => {
    process.stdout.write(JSON.stringify(v));
  };
  const iso = (ms: number): string => new Date(ms).toISOString();
  // A path in the desk from its root: relative, plain, never one of Orbit Web's own names at the top.
  const segmentsOf = (p: string, rootAllowed: boolean): string[] => {
    if (p === "") return rootAllowed ? [] : die(2, "no path");
    const segs = p.split("/");
    if (p.length > 1024 || CONTROL.test(p) || segs.some((s) => s === "" || s === "." || s === "..") || reserved(segs[0] as string)) die(2, `not a path in the desk: ${JSON.stringify(p).slice(0, 200)}`);
    return segs;
  };
  // Each folder on the way, looked at itself: a link refuses; a missing one is not found (null, when that is asked).
  const folderOf = (segs: string[], missingOk = false): string | null => {
    let dir = desk;
    for (const seg of segs) {
      dir = path.join(dir, seg);
      let st: import("node:fs").Stats;
      try {
        st = fs.lstatSync(dir);
      } catch (e) {
        if (errCode(e) === "ENOENT" && missingOk) return null;
        return errCode(e) === "ENOENT" ? die(3, "not found") : die(1, errCode(e));
      }
      if (st.isSymbolicLink()) die(4, "a folder of the path is a link");
      if (!st.isDirectory()) die(6, "a part of the path is not a folder");
    }
    return dir;
  };
  const child = (dir: Buffer | string, name: Buffer): Buffer => Buffer.concat([Buffer.from(dir), Buffer.from("/"), name]);
  // What everything under a folder holds, walked without following a link (an unreadable folder counts as empty).
  const under = (dir: Buffer): { bytes: number; files: number } => {
    let bytes = 0;
    let files = 0;
    const stack: Buffer[] = [dir];
    for (let d = stack.pop(); d !== undefined; d = stack.pop()) {
      let names: Buffer[];
      try {
        names = fs.readdirSync(d, { encoding: "buffer" });
      } catch {
        continue;
      }
      for (const n of names) {
        const p = child(d, n);
        let st: import("node:fs").Stats;
        try {
          st = fs.lstatSync(p);
        } catch {
          continue;
        }
        if (st.isDirectory()) stack.push(p);
        else if (st.isFile()) {
          bytes += st.size;
          files += 1;
        }
      }
    }
    return { bytes, files };
  };

  if (op === "list") {
    const segs = segmentsOf(arg ?? "", true);
    const dir = folderOf(segs) as string;
    const top = segs.length === 0;
    type Entry = { name: string; path: string | null; type: string; bytes: number; files: number; modifiedAt: string; target: string | null };
    const entries: Entry[] = [];
    for (const n of fs.readdirSync(dir, { encoding: "buffer" })) {
      const name = n.toString("utf8");
      if (top && reserved(name)) continue;
      const p = child(dir, n);
      let st: import("node:fs").Stats;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      // A name that is not UTF-8 (or holds a control character) is shown; only "empty" can remove it.
      const plain = Buffer.from(name, "utf8").equals(n) && !CONTROL.test(name);
      const e: Entry = { name, path: plain ? [...segs, name].join("/") : null, type: "other", bytes: 0, files: 0, modifiedAt: iso(st.mtimeMs), target: null };
      if (st.isSymbolicLink()) Object.assign(e, { type: "link", target: fs.readlinkSync(p).toString() });
      else if (st.isDirectory()) Object.assign(e, { type: "dir" }, under(p));
      else if (st.isFile()) Object.assign(e, { type: "file", bytes: st.size, files: 1 });
      entries.push(e);
    }
    entries.sort((x, y) => y.bytes - x.bytes || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
    const max = Number.isInteger(limit) && limit > 0 ? limit : 2000;
    return out({ entries: entries.slice(0, max), truncated: entries.length > max, bytes: entries.reduce((s, e) => s + e.bytes, 0), files: entries.reduce((s, e) => s + e.files, 0) });
  }

  if (op === "read") {
    const segs = segmentsOf(arg ?? "", false);
    const file = path.join(folderOf(segs.slice(0, -1)) as string, segs[segs.length - 1] as string);
    let st: import("node:fs").Stats;
    try {
      st = fs.lstatSync(file);
    } catch (e) {
      return errCode(e) === "ENOENT" ? die(3, "not found") : die(1, errCode(e));
    }
    if (st.isSymbolicLink()) die(4, "the file is a link");
    if (!st.isFile()) die(6, "not a file");
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.max(0, Math.min(size, limit)));
    let n = 0;
    while (n < buf.length) {
      const r = fs.readSync(fd, buf, n, buf.length - n, n);
      if (r === 0) break;
      n += r;
    }
    fs.closeSync(fd);
    return out({ bytes: size, base64: buf.subarray(0, n).toString("base64"), truncated: size > n, modifiedAt: iso(st.mtimeMs) });
  }

  if (op === "clean") {
    const req = JSON.parse(fs.readFileSync(0, "utf8") || "{}") as { remove?: unknown; empty?: unknown; cache?: unknown };
    const cache = arg ?? "";
    const named = Array.isArray(req.remove) ? req.remove : [];
    // Every named path first: one through a link, or one that may not be removed, refuses the whole clean.
    const exists = (p: Buffer): boolean => {
      try {
        fs.lstatSync(p);
        return true;
      } catch (e) {
        return errCode(e) === "ENOENT" ? false : die(1, errCode(e));
      }
    };
    const targets: { rel: string; abs: Buffer }[] = [];
    const missing: string[] = [];
    for (const rel of named) {
      if (typeof rel !== "string") die(2, "a path must be text");
      const segs = segmentsOf(rel as string, false);
      if (KEPT.has(rel as string)) die(2, `${rel as string} is kept`);
      const dir = folderOf(segs.slice(0, -1), true);
      const abs = dir === null ? null : Buffer.from(path.join(dir, segs[segs.length - 1] as string));
      if (abs !== null && exists(abs)) targets.push({ rel: rel as string, abs });
      else missing.push(rel as string);
    }
    let removed = 0;
    // A folder is opened up for its owner (a read-only one too) and emptied; a link goes as a link; nothing is followed.
    const rm = (abs: Buffer): void => {
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) {
        if ((st.mode & 0o700) !== 0o700) fs.chmodSync(abs, (st.mode & 0o7777) | 0o700);
        for (const n of fs.readdirSync(abs, { encoding: "buffer" })) rm(child(abs, n));
        fs.rmdirSync(abs);
      } else fs.unlinkSync(abs);
      removed += 1;
    };
    // Removing an entry asks its folder to be writable: a read-only one is opened for that and closed again.
    const remove = (abs: Buffer): void => {
      const parent = abs.subarray(0, abs.lastIndexOf(0x2f));
      const mode = fs.statSync(parent).mode & 0o7777;
      if ((mode & 0o300) !== 0o300) fs.chmodSync(parent, mode | 0o300);
      try {
        rm(abs);
      } finally {
        if ((mode & 0o300) !== 0o300) fs.chmodSync(parent, mode);
      }
    };
    const paths: string[] = [];
    try {
      for (const t of targets) {
        remove(t.abs);
        paths.push(t.rel);
      }
      if (req.empty === true)
        for (const n of fs.readdirSync(desk, { encoding: "buffer" })) {
          const name = n.toString("utf8");
          if (reserved(name) || n.equals(Buffer.from("toolbox"))) continue;
          remove(child(desk, n));
          paths.push(name);
        }
      if (req.cache === true && cache !== "")
        for (const n of fs.readdirSync(cache, { encoding: "buffer" })) if (!n.equals(Buffer.from("lost+found"))) remove(child(cache, n));
      // What the last publish read of the desk (syncScript's digest index) is not kept past a clean: the next publish
      // reads the desk whole again.
      if (removed > 0) fs.rmSync(path.join(desk, ".orbit", "index.json"), { force: true });
    } catch (e) {
      return die(1, `${errCode(e)} after ${removed} removed`);
    }
    return out({ removed, paths: paths.slice(0, 50), missing, cacheEmptied: req.cache === true && cache !== "" });
  }
  die(2, "unknown operation");
}

// put <folder> <id> (the note on stdin) | read <folder> <ids, comma-separated> <maxBytes> | remove <folder> <ids>
// -- (0.8.2) the notes ONE employee keeps (Employee intelligence), in a storage worker that mounts only its desk's
// experience folder (read only for a read), as that employee. A note's file is `<id>.md` directly in that folder, and
// nothing in it is followed: what stands in a file's place and is not a file (a link, a folder) is no note's file, and a
// put or a removal takes it away as itself. A put writes beside the file, syncs, renames, syncs the folder and reads the
// file back: it answers the size and SHA-256 of what it READ. No room at any step a put takes it -- what stood in the
// file's place taken away, its file made, written, synced or renamed (a quota counts each) -- is said as no room, and a
// put that fails leaves nothing of itself beside the note. A read leaves a file larger than `maxBytes` unread. A removal
// names what it removed (one already gone is not named), and takes away what a put cut short left beside it.
//   2 not a note's id · 7 out of quota (EDQUOT / ENOSPC) · 1 anything else (said on stderr)
export function experienceScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const crypto = process.getBuiltinModule("node:crypto");
  const [op, root, arg, limitRaw] = process.argv.slice(1);
  const folder = root as string;
  const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
  const die = (code: number, message: string): never => {
    process.stderr.write(message);
    process.exit(code);
  };
  const errCode = (e: unknown): string => ((e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)));
  // The code a failure is said with: no room (7), or anything else (1).
  const exitOf = (e: unknown): number => (errCode(e) === "EDQUOT" || errCode(e) === "ENOSPC" ? 7 : 1);
  const out = (v: unknown): void => {
    process.stdout.write(JSON.stringify(v));
  };
  const idsOf = (raw: string | undefined): string[] => {
    const ids = (raw ?? "").split(",");
    if (ids.some((id) => !ID.test(id))) die(2, "not a note's id");
    return ids;
  };
  const fileOf = (id: string): string => path.join(folder, `${id}.md`);
  // Where a put writes before it renames: one name per note (the employee's lock lets one worker in at a time).
  const stageOf = (id: string): string => path.join(folder, `.${id}.md.tmp`);
  const sha256 = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");
  // Whether anything stands at a place (a link is looked at itself).
  const there = (p: string): boolean => {
    try {
      fs.lstatSync(p);
      return true;
    } catch (e) {
      return errCode(e) === "ENOENT" ? false : die(1, errCode(e));
    }
  };
  // Takes away what stands at a place as itself: a link as a link, a folder whole (nothing in it is followed).
  const takeAway = (p: string): void => {
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch (e) {
      die(exitOf(e), `${errCode(e)}: what stands in a note's place could not be taken away`);
    }
  };
  // What a put cut short leaves beside the note: closed and taken away (what cannot be is taken away by the next put, or a
  // removal).
  const leaveNothing = (fd: number | null, stage: string): void => {
    try {
      if (fd !== null) fs.closeSync(fd);
    } catch {
      // closed or not, it is taken away
    }
    try {
      fs.rmSync(stage, { force: true });
    } catch {
      // left: the next put, or a removal, takes it away
    }
  };
  // A note's file, opened without following a link (never waiting on what is not a file): null when no file stands
  // there; `data` null when it holds more than `max` bytes, left unread.
  const readAt = (p: string, max: number): { data: Buffer | null; bytes: number } | null => {
    let fd: number;
    try {
      fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    } catch (e) {
      return errCode(e) === "ENOENT" || errCode(e) === "ELOOP" ? null : die(1, errCode(e));
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return null;
      if (st.size > max) return { data: null, bytes: st.size };
      const buf = Buffer.alloc(max + 1);
      let n = 0;
      while (n < buf.length) {
        const r = fs.readSync(fd, buf, n, buf.length - n, n);
        if (r === 0) break;
        n += r;
      }
      return n > max ? { data: null, bytes: n } : { data: Buffer.from(buf.subarray(0, n)), bytes: n };
    } finally {
      fs.closeSync(fd);
    }
  };

  if (op === "put") {
    const id = idsOf(arg)[0] as string;
    const file = fileOf(id);
    const stage = stageOf(id);
    const bytes = fs.readFileSync(0);
    let isFile = false;
    try {
      isFile = fs.lstatSync(file).isFile();
    } catch (e) {
      if (errCode(e) !== "ENOENT") die(1, errCode(e));
    }
    if (!isFile && there(file)) takeAway(file);
    if (there(stage)) takeAway(stage);
    // Made, written, synced and put in place as one step, said whole: what fails leaves nothing of itself beside the note.
    let fd: number | null = null;
    try {
      fd = fs.openSync(stage, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      let n = 0;
      while (n < bytes.length) n += fs.writeSync(fd, bytes, n, bytes.length - n);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(stage, file);
    } catch (e) {
      leaveNothing(fd, stage);
      return die(exitOf(e), errCode(e));
    }
    const dir = fs.openSync(folder, fs.constants.O_RDONLY);
    try {
      fs.fsyncSync(dir);
    } catch {
      // a folder this file system cannot sync: the rename stands
    } finally {
      fs.closeSync(dir);
    }
    const back = readAt(file, bytes.length);
    if (back === null || back.data === null) return die(1, "the note's file could not be read back as it was written");
    return out({ bytes: back.bytes, digest: sha256(back.data) });
  }

  if (op === "read") {
    const max = Number(limitRaw ?? "0");
    const files = idsOf(arg).map((id) => {
      const r = readAt(fileOf(id), max);
      if (r === null) return { id, base64: null, bytes: 0, digest: null, tooLarge: false };
      if (r.data === null) return { id, base64: null, bytes: r.bytes, digest: null, tooLarge: true };
      return { id, base64: r.data.toString("base64"), bytes: r.bytes, digest: sha256(r.data), tooLarge: false };
    });
    return out({ files });
  }

  if (op === "remove") {
    const removed: string[] = [];
    for (const id of idsOf(arg)) {
      if (there(stageOf(id))) takeAway(stageOf(id));
      if (!there(fileOf(id))) continue;
      takeAway(fileOf(id));
      removed.push(id);
    }
    return out({ removed });
  }
  die(2, "unknown operation");
}

// plant <path> <nonce> | unplant <path> | absent <path> | ready <port>  -- in a MODEL PLANE, as its user.
export function modelPlaneScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const net = process.getBuiltinModule("node:net");
  const [op, arg, nonce] = process.argv.slice(1);
  const errCode = (e: unknown): string => ((e as { errno?: number }).errno === -122 ? "EDQUOT" : ((e as { code?: string }).code ?? String(e)));
  if (op === "plant") {
    fs.writeFileSync(arg as string, nonce as string, { flag: "wx", mode: 0o644 });
    fs.chmodSync(arg as string, 0o644);
    return;
  }
  if (op === "unplant") {
    fs.rmSync(arg as string, { force: true });
    return;
  }
  if (op === "absent") {
    try {
      fs.lstatSync(arg as string);
      process.stdout.write(JSON.stringify({ absent: false, code: null }));
    } catch (e) {
      process.stdout.write(JSON.stringify({ absent: errCode(e) === "ENOENT", code: errCode(e) }));
    }
    return;
  }
  if (op === "ready") {
    const s = net.connect({ host: "127.0.0.1", port: Number(arg) });
    s.on("connect", () => {
      s.destroy();
      process.exitCode = 0;
    });
    s.on("error", () => {
      process.exitCode = 1;
    });
    return;
  }
  process.exitCode = 2;
}
