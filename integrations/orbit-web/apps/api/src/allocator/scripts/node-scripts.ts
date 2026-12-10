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
  // (0.8.2) `repos`: the work tree's clones of its employee's managed repositories (repositoryScript) -- their committed
  // work is promoted into the managed repository on acceptance, and nothing of them is seeded from or published to a desk.
  const SKIP = new Set([".orbit", STAGE, "lost+found", "repos"]);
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

// (0.8.2) AN EMPLOYEE'S MANAGED REPOSITORIES: git run by Orbit, as the employee, on repositories Orbit made -- never inside
// a work tree's clone, whose .git is the employee's to write (its committed work is read as DATA, and its objects only
// through a repository of our own). Every git here reads no system or global configuration, runs no hook, no fsmonitor
// and no credential helper, speaks only to a local repository (protocol.allow=never, file alone), checks every object it
// takes in (transfer.fsckObjects), never touches a submodule, and starts no background maintenance. <op> <JSON arguments>;
// what it did on stdout as JSON.
//   sync    {area, branch}  stdin: one JSON line {tip, shallow} and then a pack the control plane made of what the
//           repository lacks. In <area>: repo.git (bare, made on first use) and transfer.git (a room of its own, removed
//           after): the shallow boundary is written first, the pack indexed there (alternates to repo.git's objects) and
//           fetched into repo.git (--update-shallow) as refs/remotes/upstream/<branch> -- the upstream's own commits, never
//           a commit of ours. The local branch follows upstream while it holds no accepted commit of its own (one in
//           neither the old nor the new upstream); otherwise it stays, and the answer says whether upstream merges into it.
//   clone   {work, repos: [{repo, leaf, branch}], name, email}  each a clone at <work>/repos/<leaf> that BORROWS its
//           repository's objects (alternates: nothing is copied) with its shallow boundary, the local line checked out and
//           upstream/<branch> beside it, committing as the employee. A clone already there is left as it is.
//   promote {repo, clone, branch, assignment, version, name, email, tmp, waiting}  an accepted work tree's committed work on
//           <branch> (its ref read as data, never through a link), fetched into repo.git through a transfer repository of
//           our own (alternates to the clone's objects and repo.git's) as refs/orbit/accepted/<assignment>; the local line
//           fast-forwarded, else merged when it merges cleanly, else left as it is (conflicted) -- the line it replaced kept
//           at refs/orbit/versions/<version>. Asked again, the same answer. `waiting`: accepted commits an earlier
//           promotion could not merge; the answer names those the local line holds now (`settled`).
//   2 bad arguments · 7 out of room · 11 the pack does not connect to what the repository holds · 12 the committed work
//   could not be taken · 13 something that is not the repository's (a link, a file) stands in its place · 1 anything else
export function repositoryScript(): void {
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const cp = process.getBuiltinModule("node:child_process");
  const crypto = process.getBuiltinModule("node:crypto");
  const [op, raw] = process.argv.slice(1);
  const die = (code: number, message: string): never => {
    process.stderr.write(message.slice(-2000));
    process.exit(code);
  };
  const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
  const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
  const LEAF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const args = ((): Record<string, unknown> => {
    try {
      const v = JSON.parse(raw ?? "") as unknown;
      if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      // said below
    }
    return die(2, "the arguments are not a JSON object");
  })();
  const text = (v: unknown, name: string, max = 200): string => (typeof v === "string" && v.length > 0 && v.length <= max && !/[\0\n\r]/.test(v) ? v : die(2, `${name} is not a value`));
  const place = (v: unknown, name: string): string => {
    const p = text(v, name, 1024);
    return path.isAbsolute(p) && path.normalize(p) === p && !p.endsWith("/") ? p : die(2, `${name} is not a plain absolute path`);
  };
  const tmp = typeof args.tmp === "string" ? place(args.tmp, "tmp") : process.env.TMPDIR || "/tmp";
  const env: Record<string, string> = { PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin", HOME: tmp, LANG: "C", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_PROTOCOL_FROM_USER: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_CEILING_DIRECTORIES: "/" };
  const HARD = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "protocol.allow=never", "protocol.file.allow=always", "transfer.fsckObjects=true", "credential.helper=", "core.askPass=", "gc.auto=0", "maintenance.auto=false", "fetch.writeCommitGraph=false", "submodule.recurse=false", "fetch.recurseSubmodules=false", "advice.detachedHead=false"].flatMap((c) => ["-c", c]);
  type Ran = { code: number | null; out: string; err: string };
  const git = (argv: string[], o: { input?: Buffer; env?: Record<string, string> } = {}): Ran => {
    const r = cp.spawnSync("git", [...HARD, ...argv], { env: { ...env, ...o.env }, cwd: tmp, input: o.input, maxBuffer: 64 * 1024 * 1024 });
    return { code: r.status, out: r.stdout?.toString("utf8") ?? "", err: `${r.stderr?.toString("utf8") ?? ""}${r.error ? ` ${String(r.error)}` : ""}` };
  };
  const said = (r: Ran): string => r.err.trim().split("\n").slice(-3).join(" ").slice(0, 600);
  const roomless = (s: string): boolean => /No space left|Disk quota exceeded|EDQUOT|ENOSPC/i.test(s);
  const disconnected = (s: string): boolean => /did not receive expected object|did not send all necessary objects|missing (?:blob|tree|commit|tag|object)|bad object|unable to read|is missing|not our ref|remote did not send all/i.test(s);
  // A failed git said with its code: no room (7), the given code when it is that kind, else 1.
  const fail = (r: Ran, code = 1, test: (s: string) => boolean = () => false): never => die(roomless(r.err) ? 7 : test(r.err) ? code : 1, said(r) || `git exited ${String(r.code)}`);
  const must = (argv: string[], o: { input?: Buffer; env?: Record<string, string> } = {}): string => {
    const r = git(argv, o);
    return r.code === 0 ? r.out.trim() : fail(r);
  };
  const kind = (p: string): "none" | "link" | "dir" | "file" | "other" => {
    try {
      const st = fs.lstatSync(p);
      return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
    } catch (e) {
      const code = (e as { code?: string }).code;
      return code === "ENOENT" || code === "ENOTDIR" ? "none" : die(1, String(code ?? e));
    }
  };
  const branchOf = (v: unknown): string => {
    const b = text(v, "branch", 250);
    if (b.startsWith("-") || git(["check-ref-format", `refs/heads/${b}`]).code !== 0) die(2, "branch is not a branch name");
    return b;
  };
  const revOf = (repo: string, ref: string): string | null => {
    const r = git(["--git-dir", repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    const v = r.out.trim();
    return r.code === 0 && SHA.test(v) ? v : null;
  };
  const count = (repo: string, revs: string[]): number => Number(must(["--git-dir", repo, "rev-list", "--count", ...revs, "--"])) || 0;
  const ancestor = (repo: string, a: string, b: string): boolean => git(["--git-dir", repo, "merge-base", "--is-ancestor", a, b]).code === 0;
  // The bytes of everything under a place, links not followed.
  const bytesOf = (root: string): number => {
    let total = 0;
    const walk = (d: string): void => {
      for (const n of fs.readdirSync(d)) {
        const st = fs.lstatSync(path.join(d, n));
        if (st.isDirectory()) walk(path.join(d, n));
        else total += st.size;
      }
    };
    if (kind(root) === "dir") walk(root);
    return total;
  };
  const shallowOf = (repo: string): string[] => (kind(path.join(repo, "shallow")) === "file" ? fs.readFileSync(path.join(repo, "shallow"), "utf8").split("\n").filter((l) => SHA.test(l)) : []);
  const writeShallow = (repo: string, commits: string[]): void => {
    const all = [...new Set(commits)].sort();
    if (all.length > 0) fs.writeFileSync(path.join(repo, "shallow"), `${all.join("\n")}\n`, { mode: 0o644 });
  };
  // A bare repository of ours, made empty: no template, nothing of anyone's configuration.
  const initBare = (repo: string, branch: string): void => {
    must(["init", "--quiet", "--bare", "--template=", `--initial-branch=${branch}`, repo]);
    for (const [k, v] of [["core.hooksPath", "/dev/null"], ["core.fsmonitor", "false"], ["gc.auto", "0"], ["transfer.fsckObjects", "true"], ["receive.fsckObjects", "true"]]) must(["--git-dir", repo, "config", k as string, v as string]);
  };
  const out = (v: unknown): void => {
    process.stdout.write(JSON.stringify(v));
  };
  const sideBySide = (repo: string, upstream: string | null, local: string | null): { ahead: number; behind: number } =>
    upstream === null || local === null ? { ahead: 0, behind: 0 } : { ahead: count(repo, [local, "--not", upstream]), behind: count(repo, [upstream, "--not", local]) };

  if (op === "sync") {
    const area = place(args.area, "area");
    const branch = branchOf(args.branch);
    if (kind(area) !== "dir") die(13, "the repository's area is not a folder");
    const input = fs.readFileSync(0);
    const nl = input.indexOf(10);
    if (nl < 0 || nl > 4 * 1024 * 1024) die(2, "no header line");
    const head = ((): { tip: string; shallow: string[] } => {
      try {
        const h = JSON.parse(input.subarray(0, nl).toString("utf8")) as { tip?: unknown; shallow?: unknown };
        if (typeof h.tip === "string" && SHA.test(h.tip) && Array.isArray(h.shallow) && h.shallow.length <= 10_000 && h.shallow.every((s) => typeof s === "string" && SHA.test(s))) return { tip: h.tip, shallow: h.shallow as string[] };
      } catch {
        // said below
      }
      return die(2, "the header is not {tip, shallow}");
    })();
    const pack = input.subarray(nl + 1);
    const repo = path.join(area, "repo.git");
    const xfer = path.join(area, "transfer.git");
    const there = kind(repo);
    if (there === "none") initBare(repo, branch);
    else if (there !== "dir") die(13, "something that is not a repository stands in the repository's place");
    const upRef = `refs/remotes/upstream/${branch}`;
    const localRef = `refs/heads/${branch}`;
    const before = revOf(repo, upRef);
    let transferred = false;
    if (before !== head.tip) {
      if (kind(xfer) !== "none") fs.rmSync(xfer, { recursive: true, force: true });
      initBare(xfer, branch);
      fs.writeFileSync(path.join(xfer, "objects", "info", "alternates"), `${path.join(repo, "objects")}\n`);
      writeShallow(xfer, [...shallowOf(repo), ...head.shallow]);
      if (pack.length > 0) {
        const r = git(["--git-dir", xfer, "index-pack", "--strict", "--stdin"], { input: pack });
        if (r.code !== 0) fail(r, 11, disconnected);
      }
      const ref = git(["--git-dir", xfer, "update-ref", "refs/heads/transfer", head.tip]);
      if (ref.code !== 0) fail(ref, 11, () => true);
      const r = git(["--git-dir", repo, "fetch", "--quiet", "--update-shallow", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--", `file://${xfer}`, `+refs/heads/transfer:${upRef}`]);
      if (r.code !== 0) fail(r, 11, disconnected);
      fs.rmSync(xfer, { recursive: true, force: true });
      transferred = pack.length > 0;
    }
    if (revOf(repo, upRef) !== head.tip) die(11, "the upstream branch did not arrive");
    const local = revOf(repo, localRef);
    // The company's accepted commits: on the local line, in neither the old upstream nor the new one.
    const own = local === null ? 0 : count(repo, [local, "--not", head.tip, ...(before === null ? [] : [before])]);
    let state: "READY" | "LOCAL_CHANGES" | "CONFLICTED" = "READY";
    if (local === null || own === 0) must(["--git-dir", repo, "update-ref", localRef, head.tip]);
    else if (!ancestor(repo, head.tip, local)) state = git(["--git-dir", repo, "merge-tree", "--write-tree", local, head.tip]).code === 0 ? "LOCAL_CHANGES" : "CONFLICTED";
    else state = "LOCAL_CHANGES";
    must(["--git-dir", repo, "symbolic-ref", "HEAD", localRef]);
    const after = revOf(repo, localRef);
    return out({ upstream: head.tip, local: after, state, own, ...sideBySide(repo, head.tip, after), transferred, bytes: bytesOf(repo), shallow: shallowOf(repo).length });
  }

  if (op === "clone") {
    const work = place(args.work, "work");
    const name = text(args.name, "name");
    const email = text(args.email, "email");
    const list = Array.isArray(args.repos) && args.repos.length <= 32 ? (args.repos as Record<string, unknown>[]) : die(2, "repos is not a list");
    if (kind(work) !== "dir") die(13, "the work tree is not a folder");
    const root = path.join(work, "repos");
    const k = kind(root);
    if (k === "none") fs.mkdirSync(root, { mode: 0o755 });
    else if (k !== "dir") die(13, `${root} is not a folder: the repositories cannot be cloned there`);
    const made: { leaf: string; cloned: boolean; head: string | null; upstream: string | null; reason: string | null }[] = [];
    for (const r of list) {
      const repo = place(r.repo, "repo");
      const leaf = typeof r.leaf === "string" && LEAF.test(r.leaf) ? r.leaf : die(2, "leaf is not a plain name");
      const branch = branchOf(r.branch);
      const dst = path.join(root, leaf);
      const at = kind(dst);
      if (at === "dir" && kind(path.join(dst, ".git")) === "dir") {
        made.push({ leaf, cloned: false, head: null, upstream: null, reason: "kept: the work tree's clone is already there" });
        continue;
      }
      if (at !== "none") {
        made.push({ leaf, cloned: false, head: null, upstream: null, reason: `something else stands at ${dst}` });
        continue;
      }
      const local = revOf(repo, `refs/heads/${branch}`);
      const upstream = revOf(repo, `refs/remotes/upstream/${branch}`);
      if (local === null) {
        made.push({ leaf, cloned: false, head: null, upstream, reason: "the managed repository holds no such branch" });
        continue;
      }
      // Made beside its place and put there whole: a clone cut short is never taken for one already there.
      const stage = path.join(root, `.orbit-clone-${leaf}`);
      if (kind(stage) !== "none") fs.rmSync(stage, { recursive: true, force: true });
      must(["init", "--quiet", "--template=", `--initial-branch=${branch}`, stage]);
      const dotgit = path.join(stage, ".git");
      fs.mkdirSync(path.join(dotgit, "objects", "info"), { recursive: true });
      fs.writeFileSync(path.join(dotgit, "objects", "info", "alternates"), `${path.join(repo, "objects")}\n`);
      writeShallow(dotgit, shallowOf(repo));
      for (const [key, value] of [["remote.managed.url", repo], ["remote.managed.fetch", "+refs/heads/*:refs/remotes/managed/*"], ["user.name", name], ["user.email", email]]) must(["--git-dir", dotgit, "config", key as string, value as string]);
      // `git fetch managed` in the clone brings the managed repository's local line and the upstream it last synced.
      must(["--git-dir", dotgit, "config", "--add", "remote.managed.fetch", "+refs/remotes/upstream/*:refs/remotes/upstream/*"]);
      must(["--git-dir", dotgit, "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--", `file://${repo}`, `+refs/heads/${branch}:refs/remotes/managed/${branch}`, ...(upstream === null ? [] : [`+refs/remotes/upstream/${branch}:refs/remotes/upstream/${branch}`])]);
      must(["--git-dir", dotgit, "--work-tree", stage, "checkout", "--quiet", "-B", branch, `refs/remotes/managed/${branch}`]);
      must(["--git-dir", dotgit, "branch", "--quiet", `--set-upstream-to=managed/${branch}`, branch]);
      fs.renameSync(stage, dst);
      made.push({ leaf, cloned: true, head: local, upstream, reason: null });
    }
    return out({ clones: made });
  }

  if (op === "promote") {
    const repo = place(args.repo, "repo");
    const clone = place(args.clone, "clone");
    const branch = branchOf(args.branch);
    const assignment = typeof args.assignment === "string" && ID.test(args.assignment) ? args.assignment : die(2, "assignment is not an id");
    const version = Number.isSafeInteger(args.version) && (args.version as number) > 0 ? (args.version as number) : die(2, "version is not a number");
    const name = text(args.name, "name");
    const email = text(args.email, "email");
    const waiting = Array.isArray(args.waiting) && args.waiting.length <= 100 && args.waiting.every((w) => typeof w === "string" && SHA.test(w)) ? (args.waiting as string[]) : args.waiting === undefined ? [] : die(2, "waiting is not a list of commit ids");
    if (kind(repo) !== "dir") die(13, "the managed repository is not there");
    const localRef = `refs/heads/${branch}`;
    const acceptedRef = `refs/orbit/accepted/${assignment}`;
    const upstream = revOf(repo, `refs/remotes/upstream/${branch}`);
    // Of the accepted commits an earlier promotion could not merge, those the local line holds now.
    const settled = (local: string | null): string[] => (local === null ? [] : waiting.filter((w) => ancestor(repo, w, local)));
    // How the local line stands beside the upstream, as a sync says it: the upstream's, ahead of it and merging, or not.
    const lineState = (local: string | null): "READY" | "LOCAL_CHANGES" | "CONFLICTED" => {
      if (local === null || upstream === null || local === upstream || ancestor(repo, local, upstream)) return "READY";
      if (ancestor(repo, upstream, local)) return "LOCAL_CHANGES";
      return git(["--git-dir", repo, "merge-tree", "--write-tree", local, upstream]).code === 0 ? "LOCAL_CHANGES" : "CONFLICTED";
    };
    const nothing = (reason: string): void => {
      const local = revOf(repo, localRef);
      out({ promoted: false, how: "nothing", reason, commit: null, previous: local, local, upstream, state: lineState(local), ...sideBySide(repo, upstream, local), bytes: bytesOf(repo), settled: settled(local) });
    };
    // The clone's committed work, read as data: its .git and every folder on the way to the ref are real folders.
    const dotgit = path.join(clone, ".git");
    for (const p of [clone, dotgit, path.join(dotgit, "objects")]) if (kind(p) !== "dir") return nothing(`the work tree holds no clone of the repository (${p} is not a folder)`);
    // A file's bytes, opened without following a link (null: no regular file there, or larger than `max`).
    const readPlain = (p: string, max: number): string | null => {
      if (kind(p) !== "file") return null;
      const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const st = fs.fstatSync(fd);
        return st.isFile() && st.size <= max ? fs.readFileSync(fd, "utf8") : null;
      } finally {
        fs.closeSync(fd);
      }
    };
    // The branch's ref file (each folder on the way a real folder), else its line of packed-refs.
    const tipOf = (): string | null => {
      const parts = branch.split("/");
      let at = path.join(dotgit, "refs", "heads");
      let folders = kind(at) === "dir";
      for (const part of parts.slice(0, -1)) {
        at = path.join(at, part);
        folders = folders && kind(at) === "dir";
      }
      const loose = folders ? readPlain(path.join(at, parts.at(-1) as string), 1024) : null;
      if (loose !== null) return SHA.test(loose.trim()) ? loose.trim() : null;
      const packed = readPlain(path.join(dotgit, "packed-refs"), 32 * 1024 * 1024) ?? "";
      for (const line of packed.split("\n")) {
        const sp = line.indexOf(" ");
        if (sp > 0 && line.slice(sp + 1) === `refs/heads/${branch}` && SHA.test(line.slice(0, sp))) return line.slice(0, sp);
      }
      return null;
    };
    const commit = tipOf();
    if (commit === null) return nothing(`the clone holds no commit on ${branch}`);
    const previous = revOf(repo, localRef);
    if (revOf(repo, acceptedRef) === commit && previous !== null && ancestor(repo, commit, previous)) {
      return out({ promoted: true, how: "already", reason: null, commit, previous, local: previous, upstream, state: lineState(previous), ...sideBySide(repo, upstream, previous), bytes: bytesOf(repo), settled: settled(previous) });
    }
    if (commit === previous || (previous !== null && ancestor(repo, commit, previous))) return nothing("no commit beyond the managed repository's local line");
    // A transfer repository of our own: alternates to the clone's objects (and the managed repository's), nothing else.
    const via = path.join(tmp, `orbit-promote-${crypto.randomBytes(6).toString("hex")}.git`);
    try {
      initBare(via, branch);
      fs.writeFileSync(path.join(via, "objects", "info", "alternates"), `${path.join(dotgit, "objects")}\n${path.join(repo, "objects")}\n`);
      writeShallow(via, shallowOf(repo));
      const type = git(["--git-dir", via, "cat-file", "-t", commit]);
      if (type.code !== 0 || type.out.trim() !== "commit") die(12, `${commit} is not a commit the clone holds`);
      must(["--git-dir", via, "update-ref", "refs/heads/promote", commit]);
      const r = git(["--git-dir", repo, "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--", `file://${via}`, `+refs/heads/promote:${acceptedRef}`]);
      if (r.code !== 0) fail(r, 12, () => true);
    } finally {
      fs.rmSync(via, { recursive: true, force: true });
    }
    let how: "fast-forward" | "merge" | "conflicted" = "fast-forward";
    let local = commit;
    if (previous === null) must(["--git-dir", repo, "update-ref", localRef, commit]);
    else if (ancestor(repo, previous, commit)) {
      must(["--git-dir", repo, "update-ref", `refs/orbit/versions/${version}`, previous]);
      must(["--git-dir", repo, "update-ref", localRef, commit, previous]);
    } else {
      const t = git(["--git-dir", repo, "merge-tree", "--write-tree", previous, commit]);
      const tree = t.out.split("\n")[0]?.trim() ?? "";
      if (t.code === 0 && SHA.test(tree)) {
        const who = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
        local = must(["--git-dir", repo, "commit-tree", tree, "-p", previous, "-p", commit, "-m", `Merge the accepted work of assignment ${assignment}`], { env: who });
        must(["--git-dir", repo, "update-ref", `refs/orbit/versions/${version}`, previous]);
        must(["--git-dir", repo, "update-ref", localRef, local, previous]);
        how = "merge";
      } else {
        how = "conflicted";
        local = previous;
      }
    }
    return out({ promoted: how !== "conflicted", how, reason: null, commit, previous, local, upstream, state: lineState(local), ...sideBySide(repo, upstream, local), bytes: bytesOf(repo), settled: settled(local) });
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
