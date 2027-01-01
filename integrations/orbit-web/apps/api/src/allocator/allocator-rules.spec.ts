// THE ALLOCATOR'S RULES, without a container runtime: how the kernel's cgroup files are read, how Docker's multiplexed
// stream is split, what every container it would create looks like (hardening, mounts, limits), what the attestation
// checks find wrong, how the desk is copied (links never followed, `.orbit/` never carried), and the signed HTTP door.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test, type TestContext } from "node:test";
import { DEFAULT_PRESETS, type ResourceProfile } from "@orbit-web/contracts";
import { AllocatorClient } from "../contexts/execution/infrastructure/sandbox/allocator-client.js";
import { AllocatorError, cutShort, deniedOf, frozenDesk, partWayOf, seededAtOf, unreadableTree, type AllocatorApi } from "../contexts/execution/infrastructure/sandbox/allocator-protocol.js";
import { cloneTarget, REPOSITORY_GIT, repositoryDir, repositoryTarget } from "../contexts/execution/infrastructure/sandbox/ids.js";
import { MODEL_PLANE } from "../contexts/execution/infrastructure/sandbox/layout.js";
import { Allocator } from "./allocator.js";
import { check, hardeningProblems, mountProblems, mountRootProblems, parseMountInfo } from "./attest-checks.js";
import { cgroupUsage, limitsMatch, observedLimits } from "./cgroup.js";
import { loadSandboxConfig, type SandboxConfig } from "../config/sandbox-config.js";
import { runOnce, StillRunning } from "./containers.js";
import type { ContainerInspect, DockerEngine } from "./docker/engine.js";
import { demuxAll, StdStreamDemuxer } from "./docker/stdstream.js";
import { HELPER_SH } from "./scripts/helper-sh.js";
import { deskScript, experienceScript, nodeScript, syncScript, toolFileScript } from "./scripts/node-scripts.js";
import { allocatorServer } from "./server.js";
import { limitsProbeBody, MiB, modelPlaneBody, NO_HEALTHCHECK, sessionPlaneBody, storageHelperBody, storageWorkerBody, toolPlaneBody, toolPlaneMounts } from "./specs.js";
import { quotaHeld, WorkforceStorage } from "./storage.js";

const profile = (DEFAULT_PRESETS[2] as { profile: ResourceProfile }).profile;

test("cgroup v1 and v2: the limits the kernel enforces, the use, the peaks and the OOM kills", () => {
  const v1 = { version: "v1" as const, files: { "cpu.cfs_quota_us": "200000", "cpu.cfs_period_us": "100000", "memory.limit_in_bytes": String(4096 * MiB), "pids.max": "1024", "memory.usage_in_bytes": String(10 * MiB), "memory.max_usage_in_bytes": String(64 * MiB), "memory.oom_control": "oom_kill_disable 0\nunder_oom 0\noom_kill 2", "cpuacct.usage": "1500000000", "pids.current": "7" } };
  assert.deepEqual(observedLimits(v1), { cpuQuota: "200000/100000", memoryLimit: String(4096 * MiB), pidsMax: "1024", cpuMillis: 2000, memoryBytes: 4096 * MiB, pids: 1024 });
  assert.deepEqual(limitsMatch(observedLimits(v1), profile), []);
  assert.deepEqual(cgroupUsage(v1), { cpuSeconds: 1.5, memoryCurrentBytes: 10 * MiB, memoryPeakBytes: 64 * MiB, oomKills: 2, pidsCurrent: 7, pidsPeak: null });
  const unlimited = observedLimits({ version: "v1", files: { "cpu.cfs_quota_us": "-1", "cpu.cfs_period_us": "100000", "memory.limit_in_bytes": "9223372036854771712", "pids.max": "max" } });
  assert.deepEqual([unlimited.cpuQuota, unlimited.memoryLimit, unlimited.cpuMillis, unlimited.memoryBytes, unlimited.pids], ["max", "max", null, null, null]);
  assert.equal(limitsMatch(unlimited, profile).length, 3);
  const v2 = { version: "v2" as const, files: { "cpu.max": "50000 100000", "memory.max": String(96 * MiB), "pids.max": "64", "memory.current": "1048576", "memory.peak": "2097152", "memory.events": "low 0\nhigh 0\nmax 3\noom 1\noom_kill 1", "cpu.stat": "usage_usec 2500000\nuser_usec 1", "pids.current": "3", "pids.peak": "9" } };
  assert.deepEqual(observedLimits(v2), { cpuQuota: "50000/100000", memoryLimit: String(96 * MiB), pidsMax: "64", cpuMillis: 500, memoryBytes: 96 * MiB, pids: 64 });
  assert.deepEqual(cgroupUsage(v2), { cpuSeconds: 2.5, memoryCurrentBytes: 1048576, memoryPeakBytes: 2097152, oomKills: 1, pidsCurrent: 3, pidsPeak: 9 });
  assert.equal(observedLimits({ version: "v2", files: { "cpu.max": "max 100000" } }).cpuQuota, "max");
});

test("Docker's multiplexed stream: frames split across chunks, bytes kept as bytes", () => {
  const frame = (kind: number, payload: Buffer) => Buffer.concat([Buffer.from([kind, 0, 0, 0]), Buffer.from([0, 0, 0, 0].map((_, i) => (payload.length >>> (8 * (3 - i))) & 0xff)), payload]);
  const whole = Buffer.concat([frame(1, Buffer.from([0, 255, 10])), frame(2, Buffer.from("warn")), frame(1, Buffer.from("tail"))]);
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  const d = new StdStreamDemuxer((s, b) => (s === "stdout" ? out : err).push(Buffer.from(b)));
  for (let i = 0; i < whole.length; i += 3) d.push(whole.subarray(i, i + 3));
  assert.deepEqual([Buffer.concat(out), Buffer.concat(err).toString()], [Buffer.from([0, 255, 10, ...Buffer.from("tail")]), "warn"]);
  assert.equal(d.leftover, 0);
  assert.deepEqual(demuxAll(whole).stderr.toString(), "warn");
});

describe("the containers an attempt is made of", () => {
  const egress = { proxyHost: "orbit-web", proxyPort: 3128, runToken: "tok_123456789" };
  const tool = toolPlaneBody({ image: "ws:1", network: "orbit-web-sandbox", workforceVolume: "orbit-web-workforce", labels: { a: "b" }, areas: { scratch: "accounts/o/employees/e/assignments/a/scratch", cache: "accounts/o/employees/e/cache", team: null }, resources: profile, egress });
  const model = modelPlaneBody({ image: "mp:1", network: "orbit-web-model", dataVolume: "orbit-web_orbit-web-data", connectionSubpath: "connections/o/c", labels: { a: "b" }, cpuMillis: 500, memoryMiB: 1024, runnerToken: "r".repeat(64), env: { ANTHROPIC_API_KEY: "sk-x" } });

  test("the tool plane: no privilege or capability, read-only root, the employee's user, its own areas, the profile's limits, no swap", () => {
    const h = tool.HostConfig;
    assert.deepEqual([h.Privileged, h.ReadonlyRootfs, h.CapDrop, h.CapAdd, h.SecurityOpt, tool.User], [false, true, ["ALL"], [], ["no-new-privileges:true"], "20001:20001"]);
    assert.deepEqual([h.NanoCpus, h.Memory, h.MemorySwap, h.PidsLimit], [profile.cpuMillis * 1e6, profile.memoryMiB * MiB, profile.memoryMiB * MiB, profile.pidsLimit]);
    assert.deepEqual(h.Tmpfs, { "/tmp": "rw,nosuid,nodev,size=512m,mode=1777" });
    assert.deepEqual([h.NetworkMode, h.Dns], ["orbit-web-sandbox", ["127.0.0.1"]]);
    assert.deepEqual(h.Mounts.map((m) => `${m.Target}<-${m.VolumeOptions.Subpath}${m.ReadOnly ? ":ro" : ""}`), ["/work<-accounts/o/employees/e/assignments/a/scratch/work", "/output<-accounts/o/employees/e/assignments/a/scratch/output", "/input<-accounts/o/employees/e/assignments/a/scratch/input:ro", "/home/employee<-accounts/o/employees/e/assignments/a/scratch/home", "/cache<-accounts/o/employees/e/cache"]);
    assert.ok(!JSON.stringify(tool).includes("docker.sock"));
    assert.deepEqual([tool.Entrypoint, tool.Healthcheck], [[""], NO_HEALTHCHECK]);
    assert.ok(tool.Env.includes("ORBIT_ENGINE_SUBSET_DIR=/opt/orbit/engine"));
    assert.ok(tool.Env.includes("ORBIT_PLUGIN_DIR="));
    assert.ok(tool.Env.includes("HTTPS_PROXY=http://run:tok_123456789@orbit-web:3128"));
    assert.ok(!JSON.stringify(tool).includes("sk-x"), "the tool plane holds no credential");
  });

  test("the model plane: only the connection's home and small tmpfs, its own limits, the runner's token, no managed settings", () => {
    const h = model.HostConfig;
    assert.deepEqual([h.Privileged, h.ReadonlyRootfs, h.CapDrop, model.User, h.NetworkMode], [false, true, ["ALL"], "10001:10001", "orbit-web-model"]);
    assert.deepEqual([model.Entrypoint, model.Healthcheck], [[""], NO_HEALTHCHECK]);
    assert.ok(model.Env.includes("ORBIT_PLUGIN_DIR="));
    assert.ok(model.Env.includes("ORBIT_ENGINE_SUBSET_DIR="));
    assert.ok(!model.Env.some((e) => e.startsWith("PATH=") && (e.includes("/opt/gh/") || e.includes("/opt/azure-cli/") || e.includes("/opt/python/"))), "model plane PATH excludes non-CLI toolchains");
    assert.deepEqual(h.Mounts.map((m) => [m.Source, m.Target, m.VolumeOptions.Subpath]), [["orbit-web_orbit-web-data", MODEL_PLANE.home, "connections/o/c"]]);
    assert.deepEqual(Object.keys(h.Tmpfs).sort(), ["/home/orbit", "/tmp", "/workdir"]);
    assert.ok(!JSON.stringify(model).includes("/etc/claude-code"));
    assert.ok(model.Env.includes(`ORBIT_WEB_RUNNER_TOKEN=${"r".repeat(64)}`));
    assert.ok(model.Env.includes("ORBIT_WEB_RUNNER_PASS_ENV=PATH,ANTHROPIC_API_KEY"));
    assert.deepEqual([h.NanoCpus, h.Memory, h.MemorySwap], [500e6, 1024 * MiB, 1024 * MiB]);
  });

  test("storage helper, storage worker and limits probe reset the unified image entrypoint and healthcheck", () => {
    const helper = storageHelperBody({ image: "orbit-web:0.8.2", prefix: "p", mounts: [] });
    const worker = storageWorkerBody({ image: "orbit-web:0.8.2", prefix: "p", mounts: [] });
    const probe = limitsProbeBody({ image: "orbit-web:0.8.2", prefix: "p" });
    for (const b of [helper, worker, probe]) assert.deepEqual([b.Entrypoint, b.Healthcheck], [[""], NO_HEALTHCHECK]);
    assert.deepEqual([helper.HostConfig.Privileged, helper.HostConfig.NetworkMode, worker.HostConfig.Privileged, probe.HostConfig.Privileged], [true, "none", false, false]);
  });

  test("a chat's or research run's sandbox: the Orbit Web image's runner, hardened, only the mounts it was given, its own limits and network", () => {
    const body = sessionPlaneBody({ image: "orbit-web:1", network: "orbit-web-sn-1", dataVolume: "orbit-web_orbit-web-data", mounts: [{ subpath: "workspaces/chat-1", target: "/data/workspaces/chat-1", readOnly: false }, { subpath: "connections/a/c", target: "/data/connections/a/c", readOnly: false }], labels: { a: "b" }, cpuMillis: 1000, memoryMiB: 2048, pids: 1024, runnerToken: "r".repeat(64) });
    const h = body.HostConfig;
    assert.deepEqual([h.Privileged, h.ReadonlyRootfs, h.CapDrop, h.CapAdd, h.SecurityOpt, h.Init, body.User], [false, true, ["ALL"], [], ["no-new-privileges:true"], true, "10001:10001"]);
    assert.deepEqual([h.NanoCpus, h.Memory, h.MemorySwap, h.PidsLimit], [1000e6, 2048 * MiB, 2048 * MiB, 1024]);
    assert.deepEqual(h.Mounts.map((m) => [m.Source, m.Target, m.VolumeOptions.Subpath, m.ReadOnly]), [["orbit-web_orbit-web-data", "/data/workspaces/chat-1", "workspaces/chat-1", false], ["orbit-web_orbit-web-data", "/data/connections/a/c", "connections/a/c", false]]);
    assert.deepEqual(Object.keys(h.Tmpfs).sort(), ["/data/home", "/tmp"]);
    assert.deepEqual([h.NetworkMode, Object.keys(body.NetworkingConfig.EndpointsConfig)], ["orbit-web-sn-1", ["orbit-web-sn-1"]]);
    // The image's own entry point (tini, then the API) is not what runs: the runner, under Docker's init.
    assert.deepEqual([body.Entrypoint, body.Cmd], [[""], ["/usr/local/bin/node", "--disable-warning=ExperimentalWarning", "/opt/orbit-web/apps/api/dist/runner/main.js"]]);
    assert.ok(body.Env.includes(`ORBIT_WEB_RUNNER_TOKEN=${"r".repeat(64)}`));
    assert.ok(!JSON.stringify(body).includes("docker.sock"));
  });

  test("the attestation finds what is wrong: a privilege, an added capability, a second network, a stray mount, a socket", () => {
    const inspect = (over: Partial<ContainerInspect["HostConfig"]> = {}, mounts?: ContainerInspect["Mounts"], nets = ["orbit-web-sandbox"]): ContainerInspect =>
      ({
        Config: { User: "20001:20001" },
        HostConfig: { Privileged: false, CapDrop: ["ALL"], CapAdd: null, SecurityOpt: ["no-new-privileges:true"], ReadonlyRootfs: true, NetworkMode: "orbit-web-sandbox", PidMode: "", IpcMode: "private", UsernsMode: "", Binds: null, Devices: [], Dns: ["127.0.0.1"], PortBindings: {}, Tmpfs: { "/tmp": "x" }, ...over },
        NetworkSettings: { Networks: Object.fromEntries(nets.map((n) => [n, { IPAddress: "1.2.3.4", NetworkID: "n" }])) },
        Mounts: mounts ?? toolPlaneMounts("v", { scratch: "s", cache: null, team: null }).map((m) => ({ Type: "volume", Name: "v", Source: "/var/lib/docker/volumes/v/_data", Destination: m.target, RW: !m.readOnly })),
      }) as unknown as ContainerInspect;
    assert.deepEqual(hardeningProblems(inspect(), "20001:20001", "orbit-web-sandbox"), []);
    assert.match(hardeningProblems(inspect({ Privileged: true }), "20001:20001", "orbit-web-sandbox").join(), /privileged/);
    assert.match(hardeningProblems(inspect({ CapAdd: ["NET_ADMIN"] }), "20001:20001", "orbit-web-sandbox").join(), /NET_ADMIN/);
    assert.match(hardeningProblems(inspect({}, undefined, ["orbit-web-sandbox", "bridge"]), "20001:20001", "orbit-web-sandbox").join(), /not only/);
    assert.match(hardeningProblems(inspect({ Dns: [] }), "20001:20001", "orbit-web-sandbox").join(), /resolvers/);
    // A chat's run reaches the internet by design: its sandbox keeps the runtime's own resolver -- and only that.
    assert.deepEqual(hardeningProblems(inspect({ Dns: [] }), "20001:20001", "orbit-web-sandbox", []), []);
    assert.match(hardeningProblems(inspect({ Dns: ["8.8.8.8"] }), "20001:20001", "orbit-web-sandbox", []).join(), /resolvers \["8\.8\.8\.8"\]/);
    const expected = toolPlaneMounts("v", { scratch: "s", cache: null, team: null });
    const requested = expected.map((e) => ({ Target: e.target, Source: e.volume, VolumeOptions: { Subpath: e.subpath as string } }));
    assert.deepEqual(mountProblems(inspect(), expected, ["/tmp"], requested), []);
    const extra = [...inspect().Mounts, { Type: "bind", Source: "/var/run/docker.sock", Destination: "/var/run/docker.sock", RW: true }];
    assert.match(mountProblems(inspect({}, extra), expected, ["/tmp"], requested).join(), /unexpected mount.*socket/s);
    const info = parseMountInfo(["1 0 0:1 / / ro - overlay overlay ro", ...expected.map((e, i) => `${i + 2} 1 0:44 /${e.subpath} ${e.target} ${e.readOnly ? "ro" : "rw"},relatime - btrfs /dev/loop0 rw`)].join("\n"));
    assert.deepEqual(mountRootProblems(info, expected), []);
    const wrong = info.map((l) => (l.mountPoint === "/work" ? { ...l, root: "/accounts/other/employees/x/desk/files" } : l));
    assert.match(mountRootProblems(wrong, expected).join(), /\/work holds \/accounts\/other/);
    assert.deepEqual(check("x", [], "held"), { name: "x", ok: true, detail: "held" });
  });

  test("an attempt's managed repositories: each one's own repository, read-only where the attempt sees it -- never the area, never writable -- and attested as such", () => {
    const ids = { orbitId: "o", employeeId: "e", sandboxId: "s" };
    const repositories = [{ subpath: `${repositoryDir(ids, "r1")}/${REPOSITORY_GIT}`, target: repositoryTarget("Web") }];
    const areas = { scratch: "accounts/o/employees/e/assignments/a/scratch", cache: null, team: null, repositories };
    const body = toolPlaneBody({ image: "ws:1", network: "orbit-web-sandbox", workforceVolume: "orbit-web-workforce", labels: { a: "b" }, areas, resources: profile, egress });
    const shown = body.HostConfig.Mounts.map((m) => `${m.Target}<-${m.VolumeOptions.Subpath}${m.ReadOnly ? ":ro" : ""}`);
    assert.deepEqual(shown.slice(-1), ["/repos/Web.git<-accounts/o/employees/e/repos/r1/repo.git:ro"]);
    assert.ok(!shown.some((m) => /<-accounts\/o\/employees\/e\/repos(:ro)?$/.test(m)), "never the whole repositories area");
    // The attestation holds the same list: there, read-only as Docker says and as the container sees it, and nothing else.
    const expected = toolPlaneMounts("v", areas);
    const requested = expected.map((e) => ({ Target: e.target, Source: e.volume, VolumeOptions: { Subpath: e.subpath as string } }));
    const mounted = (repositoryRw: boolean): ContainerInspect =>
      ({ Config: { User: "20001:20001" }, HostConfig: { Tmpfs: { "/tmp": "x" } }, Mounts: expected.map((m) => ({ Type: "volume", Name: "v", Source: "/var/lib/docker/volumes/v/_data", Destination: m.target, RW: m.target.startsWith("/repos/") ? repositoryRw : !m.readOnly })) }) as unknown as ContainerInspect;
    assert.deepEqual(mountProblems(mounted(false), expected, ["/tmp"], requested), []);
    assert.match(mountProblems(mounted(true), expected, ["/tmp"], requested).join(), /\/repos\/Web\.git is volume v rw, not volume v ro/);
    // A repository the attempt was not given is a stray mount.
    assert.match(mountProblems(mounted(false), toolPlaneMounts("v", { ...areas, repositories: [] }), ["/tmp"], requested).join(), /an unexpected mount at \/repos\/Web\.git/);
    const inside = (repositoryOptions: string) => parseMountInfo(["1 0 0:1 / / ro - overlay overlay ro", ...expected.map((e, i) => `${i + 2} 1 0:44 /${e.subpath} ${e.target} ${e.target.startsWith("/repos/") ? repositoryOptions : e.readOnly ? "ro" : "rw"},relatime - btrfs /dev/loop0 rw`)].join("\n"));
    assert.deepEqual(mountRootProblems(inside("ro"), expected), []);
    assert.match(mountRootProblems(inside("rw"), expected).join(), /\/repos\/Web\.git is writable inside, not read-only/);
    // A repository's name is a plain name: nothing climbs out of /repos or /work/repos.
    for (const leaf of ["..", ".git", "a/b", "", "x".repeat(65)]) assert.throws(() => repositoryTarget(leaf), /plain name/);
    assert.deepEqual([repositoryTarget("Web"), cloneTarget("Web")], ["/repos/Web.git", "/work/repos/Web"]);
  });
});

test("an over-quota write holds only when the kernel refused it, within the quota", () => {
  assert.equal(quotaHeld({ written: 16 * MiB, code: "EDQUOT" }, 16 * MiB), true);
  assert.equal(quotaHeld({ written: 15 * MiB, code: "ENOSPC" }, 16 * MiB), true);
  assert.equal(quotaHeld({ written: 48 * MiB, code: null }, 16 * MiB), false);
  assert.equal(quotaHeld({ written: 40 * MiB, code: "EDQUOT" }, 16 * MiB), false);
});

describe("a tool plane's file program (what read_file, write_file and list_files run), given its areas", () => {
  let dir: string;
  let areas: { read: string[]; write: string[] };
  const at = (p: string) => join(dir, p);
  const run = (args: string[], stdin?: Buffer) => {
    const r = spawnSync(process.execPath, ["-e", nodeScript(toolFileScript), JSON.stringify(areas), ...args], { input: stdin });
    return { code: r.status, out: r.stdout, err: r.stderr.toString("utf8") };
  };
  // A hand-in written in Vietnamese: what a lead's review reads back, byte for byte.
  const HANDIN = Buffer.from("# Kế hoạch tuyển dụng\n\n- Tóm tắt điều hành: Phòng FX cần một trưởng phòng.\n", "utf8");
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "tool-files-"));
    for (const d of ["work", "output", "input", "team"]) mkdirSync(at(d));
    writeFileSync(at("input/unit-a-plan.md"), HANDIN);
    symlinkSync(at("input"), at("work/indir"));
    areas = { read: ["work", "output", "input", "team"].map(at), write: ["work", "output", "team"].map(at) };
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("what was handed in is read and listed from /input, its bytes as they were written", () => {
    const read = run(["read", at("input/unit-a-plan.md"), "1048576"]);
    assert.equal(read.code, 0, read.err);
    assert.deepEqual(read.out, HANDIN);
    const list = run(["list", at("input"), "100"]);
    assert.equal(list.code, 0, list.err);
    assert.deepEqual((JSON.parse(list.out.toString("utf8")) as { entries: unknown[] }).entries, [{ path: "unit-a-plan.md", type: "file", size: HANDIN.length }]);
  });

  test("/input is never written: refused before anything is made there", () => {
    for (const p of ["input/x.md", "input/sub/x.md"]) {
      const r = run(["write", at(p)], Buffer.from("x"));
      assert.equal(r.code, 4, p);
      assert.match(r.err, /read-only/);
    }
    assert.deepEqual(readdirSync(at("input")), ["unit-a-plan.md"]);
  });

  test("a path stays inside the area it names: a link from /work into /input is refused", () => {
    assert.equal(run(["read", at("work/indir/unit-a-plan.md"), "1048576"]).code, 4);
    assert.equal(run(["list", at("work/indir"), "100"]).code, 4);
    assert.equal(run(["read", join(tmpdir(), "elsewhere.md"), "100"]).code, 4);
  });

  test("the writable areas still take a file", () => {
    const w = run(["write", at("work/notes/a.md")], Buffer.from("ghi chú"));
    assert.equal(w.code, 0, w.err);
    assert.equal(readFileSync(at("work/notes/a.md"), "utf8"), "ghi chú");
  });
});

describe("the desk's copy (the same program a storage worker runs)", () => {
  let dir: string;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, ["-e", nodeScript(syncScript), ...args], { encoding: "utf8" });
    return { code: r.status, out: JSON.parse(r.stdout || "{}") as Record<string, unknown>, err: r.stderr };
  };
  // A publish names its assignment, and leaves a marker on the desk until its answer is recorded: the allocator removes
  // it once the desk's version is written, as this does.
  const MARKER = ".orbit/publishing.json";
  const publish = (work: string, desk: string, max = "500", at = "0", assignment = "asg-t") => {
    const r = run("publish", work, desk, max, at, assignment);
    rmSync(join(desk, MARKER), { force: true });
    return r;
  };
  const markerOf = (desk: string): unknown => JSON.parse(readFileSync(join(desk, MARKER), "utf8"));
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "desk-sync-"));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("seed copies the desk into a work tree emptied first, links as links (never followed): what a seed cut short left goes", () => {
    const desk = join(dir, "desk");
    const work = join(dir, "work");
    mkdirSync(join(desk, "toolbox/scripts"), { recursive: true });
    mkdirSync(work);
    writeFileSync(join(desk, "toolbox/scripts/run.py"), "print(1)\n", { mode: 0o755 });
    writeFileSync(join(dir, "secret"), "outside");
    symlinkSync(join(dir, "secret"), join(desk, "link"));
    const { at, ...seeded } = run("seed", desk, work).out;
    assert.deepEqual(seeded, { seeded: true, entries: 4 });
    assert.ok(typeof at === "number" && Math.abs(at - Date.now()) < 60_000, "when it was seeded");
    assert.equal(readFileSync(join(work, "toolbox/scripts/run.py"), "utf8"), "print(1)\n");
    assert.equal(lstatSync(join(work, "toolbox/scripts/run.py")).mode & 0o777, 0o755);
    assert.equal(readlinkSync(join(work, "link")), join(dir, "secret"));
    // A seed cut short (the quota, a crash) left part of the desk and nothing recorded it: seeded again, the work tree is
    // exactly the desk -- never a part of it a publish would take for the whole and mirror back.
    rmSync(join(work, "toolbox/scripts/run.py"));
    writeFileSync(join(work, "stray.md"), "left by nobody's work");
    mkdirSync(join(work, "lost+found"));
    const again = run("seed", desk, work);
    assert.deepEqual([again.code, again.out.seeded, again.out.entries], [0, true, 4], again.err);
    assert.deepEqual(readdirSync(work).sort(), ["link", "lost+found", "toolbox"], "the file system's own folder stays");
    assert.equal(readFileSync(join(work, "toolbox/scripts/run.py"), "utf8"), "print(1)\n");
  });

  test("publish mirrors the work tree onto the desk: added, changed and removed paths, `.orbit/` never carried", () => {
    const desk = join(dir, "desk");
    const work = join(dir, "work");
    writeFileSync(join(work, "new.md"), "# new\n");
    writeFileSync(join(work, "toolbox/scripts/run.py"), "print(2)\n");
    utimesSync(join(work, "toolbox/scripts/run.py"), new Date(0), new Date(0));
    rmSync(join(work, "link"));
    mkdirSync(join(work, ".orbit"));
    writeFileSync(join(work, ".orbit/handoff.json"), "{}");
    const r = publish(work, desk);
    assert.equal(r.code, 0, r.err);
    const { digest, ...said } = r.out;
    assert.deepEqual(said, { published: true, changed: ["link", "new.md", "toolbox/scripts/run.py"], changedTotal: 3 });
    assert.match(String(digest), /^[0-9a-f]{64}$/, "what the desk holds now, by its digest");
    assert.equal(readFileSync(join(desk, "toolbox/scripts/run.py"), "utf8"), "print(2)\n");
    assert.deepEqual([existsSync(join(desk, "link")), existsSync(join(desk, ".orbit/handoff.json")), existsSync(join(desk, ".orbit-publish"))], [false, false, false]);
    assert.deepEqual(publish(work, desk).out, { published: true, changed: [], changedTotal: 0, digest }, "nothing changed: the same digest");
  });

  test("an edit that keeps a file's size and puts its modification time back is still published: it changed after the seed", () => {
    const desk = join(dir, "desk4");
    const work = join(dir, "work4");
    const then = new Date(1_700_000_000_000);
    mkdirSync(desk);
    mkdirSync(work);
    writeFileSync(join(desk, "plan.md"), "plan: one\n");
    utimesSync(join(desk, "plan.md"), then, then);
    const seeded = run("seed", desk, work);
    assert.equal(seeded.out.seeded, true, seeded.err);
    const at = seeded.out.at as number;
    assert.ok(Number.isSafeInteger(at) && at > 0, "the seed says when it ended");
    writeFileSync(join(work, "plan.md"), "plan: two\n");
    utimesSync(join(work, "plan.md"), then, then);
    const r = publish(work, desk, "500", String(at));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.changed, ["plan.md"]);
    assert.equal(readFileSync(join(desk, "plan.md"), "utf8"), "plan: two\n");
    // With no seed time said, every file is compared by its bytes: the same answer.
    writeFileSync(join(work, "plan.md"), "plan: six\n");
    utimesSync(join(work, "plan.md"), then, then);
    assert.deepEqual(publish(work, desk, "500", "0").out.changed, ["plan.md"]);
    assert.equal(readFileSync(join(desk, "plan.md"), "utf8"), "plan: six\n");
  });

  test("a desk's digest is of what it holds: a file a publish put in place is read again, and read whole the digest is the same", () => {
    const desk = join(dir, "desk5");
    const work = join(dir, "work5");
    const then = new Date(1_700_000_000_000);
    mkdirSync(join(desk, "notes"), { recursive: true });
    mkdirSync(work);
    writeFileSync(join(desk, "notes/a.md"), "aaaa\n");
    utimesSync(join(desk, "notes/a.md"), then, then);
    symlinkSync("notes/a.md", join(desk, "a-link"));
    const at = run("seed", desk, work).out.at as number;
    const first = publish(work, desk, "500", String(at));
    assert.deepEqual([first.code, first.out.changed], [0, []], first.err);
    assert.match(String(first.out.digest), /^[0-9a-f]{64}$/);
    assert.equal(existsSync(join(desk, ".orbit/index.json")), true, "what it read is kept beside the desk");
    // Other bytes of the same size, the time put back: published -- a new file in its place, read again for the digest.
    writeFileSync(join(work, "notes/a.md"), "bbbb\n");
    utimesSync(join(work, "notes/a.md"), then, then);
    const second = publish(work, desk, "500", String(at));
    assert.deepEqual(second.out.changed, ["notes/a.md"]);
    assert.notEqual(second.out.digest, first.out.digest);
    // Read whole -- with no record, or with one that is not a record -- the desk has the same digest.
    rmSync(join(desk, ".orbit/index.json"));
    assert.deepEqual(publish(work, desk, "500", String(at)).out, { published: true, changed: [], changedTotal: 0, digest: second.out.digest });
    writeFileSync(join(desk, ".orbit/index.json"), "not a record");
    assert.equal(publish(work, desk, "500", String(at)).out.digest, second.out.digest);
    // The record stays with the desk: a work tree seeded from it never gets it.
    const fresh = join(dir, "work5b");
    mkdirSync(fresh);
    assert.equal(run("seed", desk, fresh).out.seeded, true);
    assert.deepEqual(readdirSync(fresh).sort(), ["a-link", "notes"]);
  });

  test("a work tree holding what its employee cannot read is refused (8), naming it, and the desk is left as it was", () => {
    // As the employee: root reads every file, so a run as root is made as another user, the trees handed to it.
    const root = mkdtempSync(join(tmpdir(), "desk-unreadable-"));
    const asEmployee = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {};
    const publish = (work: string, desk: string) => {
      const r = spawnSync(process.execPath, ["-e", nodeScript(syncScript), "publish", work, desk, "500", "0", "asg-u"], { encoding: "utf8", cwd: root, ...asEmployee });
      return { code: r.status, out: JSON.parse(r.stdout || "{}") as Record<string, unknown>, err: r.stderr };
    };
    try {
      const desk = join(root, "desk");
      const work = join(root, "work");
      mkdirSync(desk);
      mkdirSync(join(work, "notes"), { recursive: true });
      writeFileSync(join(desk, "kept.md"), "kept\n");
      writeFileSync(join(work, "kept.md"), "kept, and changed\n");
      writeFileSync(join(work, "notes/secret.md"), "shut\n");
      if (process.getuid?.() === 0) spawnSync("chown", ["-R", "65534:65534", root]);
      chmodSync(join(work, "notes/secret.md"), 0o000);
      const file = publish(work, desk);
      assert.equal(file.code, 8, file.err);
      assert.deepEqual(file.out, { published: false, unreadable: "notes/secret.md: EACCES" });
      assert.equal(readFileSync(join(desk, "kept.md"), "utf8"), "kept\n", "nothing was published");
      assert.deepEqual(readdirSync(desk), ["kept.md"], "nothing left behind");
      // A folder it cannot list, the same.
      chmodSync(join(work, "notes/secret.md"), 0o600);
      chmodSync(join(work, "notes"), 0o000);
      const folder = publish(work, desk);
      assert.equal(folder.code, 8, folder.err);
      assert.deepEqual(folder.out, { published: false, unreadable: "notes: EACCES" });
      assert.deepEqual(readdirSync(desk), ["kept.md"]);
      // Its own publish, cut short while it wrote the desk, is never refused -- part of the tree is on the desk, and a
      // refusal would let it go -- it ends 10, to be asked again.
      mkdirSync(join(desk, ".orbit"));
      writeFileSync(join(desk, ".orbit/publishing.json"), JSON.stringify({ assignment: "asg-u", phase: "writing", changed: ["kept.md"], changedTotal: 1, exact: false }));
      if (process.getuid?.() === 0) spawnSync("chown", ["-R", "65534:65534", desk]);
      const cut = publish(work, desk);
      assert.deepEqual([cut.code, cut.out], [10, { published: false, partWay: "notes: EACCES", cause: "unreadable" }], cut.err);
      rmSync(join(desk, ".orbit"), { recursive: true });
      // Readable again, it is published.
      chmodSync(join(work, "notes"), 0o700);
      const ok = publish(work, desk);
      assert.deepEqual([ok.code, ok.out.changed], [0, ["kept.md", "notes", "notes/secret.md"]], ok.err);
    } finally {
      spawnSync("chmod", ["-R", "u+rwX", root]);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a publish leaves its marker until it is recorded: asked again it is answered as it was; a marker it does not know is trusted in nothing", () => {
    const desk = join(dir, "desk6");
    const work = join(dir, "work6");
    const then = new Date(1_700_000_000_000);
    mkdirSync(desk);
    mkdirSync(work);
    writeFileSync(join(desk, "a.md"), "aaaa\n");
    utimesSync(join(desk, "a.md"), then, then);
    const at = run("seed", desk, work).out.at as number;
    writeFileSync(join(work, "b.md"), "new\n");
    assert.deepEqual(run("publish", work, desk, "500", String(at)).code, 2, "a publish names its assignment");
    const first = run("publish", work, desk, "500", String(at), "asg-1");
    assert.equal(first.code, 0, first.err);
    assert.deepEqual([first.out.published, first.out.changed, first.out.changedTotal], [true, ["b.md"], 1]);
    assert.deepEqual(markerOf(desk), { assignment: "asg-1", phase: "written", changed: ["b.md"], changedTotal: 1, exact: false });
    assert.equal(lstatSync(join(desk, MARKER)).mode & 0o777, 0o600);
    // Its answer lost before the desk's version was written: asked again, the answer it had -- nothing published twice.
    assert.deepEqual(run("publish", work, desk, "500", String(at), "asg-1").out, first.out);
    rmSync(join(desk, MARKER));
    assert.deepEqual(publish(work, desk, "500", String(at), "asg-1").out, { published: true, changed: [], changedTotal: 0, digest: first.out.digest }, "recorded: nothing left to publish");
    // A desk file changed behind the work tree, its size, mode and time kept: with no marker, a file nothing changed
    // since the seed is taken by its times...
    const future = String(Date.now() + 10_000);
    writeFileSync(join(desk, "a.md"), "zzzz\n");
    utimesSync(join(desk, "a.md"), then, then);
    assert.deepEqual(publish(work, desk, "500", future, "asg-2").out.changed, []);
    // ...but behind another publish's marker (cut short, never recorded) nothing of the desk is trusted: every file is
    // compared by its bytes, and the marker it leaves says so.
    for (const planted of [JSON.stringify({ assignment: "asg-gone", phase: "writing", changed: [], changedTotal: 0, exact: false }), "not a marker"]) {
      writeFileSync(join(desk, "a.md"), "zzzz\n");
      utimesSync(join(desk, "a.md"), then, then);
      writeFileSync(join(desk, MARKER), planted);
      const exact = run("publish", work, desk, "500", future, "asg-3");
      assert.deepEqual([exact.code, exact.out.changed], [0, ["a.md"]], exact.err);
      assert.equal(readFileSync(join(desk, "a.md"), "utf8"), "aaaa\n");
      assert.deepEqual(markerOf(desk), { assignment: "asg-3", phase: "written", changed: ["a.md"], changedTotal: 1, exact: true });
      rmSync(join(desk, MARKER));
    }
  });

  test("a publish cut short while it wrote the desk is finished by its assignment asking again, and answered as it began", () => {
    const desk = join(dir, "desk7");
    const work = join(dir, "work7");
    mkdirSync(join(desk, ".orbit"), { recursive: true });
    mkdirSync(work);
    for (const [f, said] of [["a.md", "old a"], ["b.md", "old b"], ["gone.md", "gone"]]) writeFileSync(join(desk, f), `${said}\n`);
    for (const f of ["a.md", "b.md", "c.md"]) writeFileSync(join(work, f), `new ${f}\n`);
    // Half of it on the desk: a.md put in place and gone.md removed; b.md and c.md not yet.
    writeFileSync(join(desk, "a.md"), "new a.md\n");
    rmSync(join(desk, "gone.md"));
    writeFileSync(join(desk, MARKER), JSON.stringify({ assignment: "asg-7", phase: "writing", changed: ["a.md", "b.md", "c.md", "gone.md"], changedTotal: 4, exact: false }));
    const r = run("publish", work, desk, "500", "0", "asg-7");
    assert.equal(r.code, 0, r.err);
    assert.deepEqual([r.out.published, r.out.changed, r.out.changedTotal], [true, ["a.md", "b.md", "c.md", "gone.md"], 4], "what it changed, as it began");
    assert.deepEqual(readdirSync(desk).sort(), [".orbit", "a.md", "b.md", "c.md"]);
    for (const f of ["a.md", "b.md", "c.md"]) assert.equal(readFileSync(join(desk, f), "utf8"), `new ${f}\n`);
    assert.equal((markerOf(desk) as { phase: string }).phase, "written");
    // Written, its answer lost: asked again, the desk's digest only -- the work tree is not read (it may be gone).
    assert.deepEqual(run("publish", join(dir, "no-such-tree"), desk, "500", "0", "asg-7").out, r.out);
  });

  test("a publish that fails before it writes the desk says so (9), and the desk is as it was", () => {
    const work = join(dir, "work9");
    const notADesk = join(dir, "not-a-desk");
    mkdirSync(work);
    writeFileSync(join(work, "a.md"), "a\n");
    writeFileSync(notADesk, "a file");
    const r = run("publish", work, notADesk, "500", "0", "asg-9");
    assert.deepEqual([r.code, r.out], [9, { published: false, failed: "ENOTDIR" }], r.err);
    assert.equal(readFileSync(notADesk, "utf8"), "a file");
  });

  // The sync script run with a module loaded first that makes the file system refuse what the test names.
  const runWith = (preload: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, ["-r", preload, "-e", nodeScript(syncScript), ...args], { encoding: "utf8" });
    return { code: r.status, out: JSON.parse(r.stdout || "{}") as Record<string, unknown>, err: r.stderr };
  };

  test("a publish cut short that cannot finish says why each time its assignment asks -- the room the desk has not got -- and keeps its marker; given room, it finishes", () => {
    const desk = join(dir, "desk10");
    const work = join(dir, "work10");
    mkdirSync(join(desk, ".orbit"), { recursive: true });
    mkdirSync(work);
    writeFileSync(join(desk, "a.md"), "old a\n");
    for (const f of ["a.md", "b.md"]) writeFileSync(join(work, f), `new ${f}\n`);
    const planted = { assignment: "asg-10", phase: "writing", changed: ["a.md", "b.md"], changedTotal: 2, exact: false };
    writeFileSync(join(desk, MARKER), JSON.stringify(planted));
    // The desk's quota refuses what is put into place (a block, a directory entry): every time, until it has room.
    const full = join(dir, "full.cjs");
    writeFileSync(full, 'const fs = require("node:fs"); const rename = fs.renameSync; fs.renameSync = function (from, to) { if (String(to).endsWith("b.md")) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); return rename.apply(this, arguments); };');
    for (const time of ["first", "second"]) {
      const r = runWith(full, "publish", work, desk, "500", "0", "asg-10");
      assert.deepEqual([r.code, r.out], [10, { published: false, partWay: "ENOSPC", cause: "quota" }], `${time}: ${r.err}`);
      assert.deepEqual(markerOf(desk), planted, "its marker kept: part of the tree is on the desk");
    }
    assert.equal(readFileSync(join(desk, "a.md"), "utf8"), "new a.md\n", "part of it is there");
    const done = run("publish", work, desk, "500", "0", "asg-10");
    assert.deepEqual([done.code, done.out.published, done.out.changed], [0, true, ["a.md", "b.md"]], done.err);
    for (const f of ["a.md", "b.md"]) assert.equal(readFileSync(join(desk, f), "utf8"), `new ${f}\n`);
  });

  test("a publish that fails before it writes the desk takes its marker with it -- and where its marker took another's place, puts that one back as it was, so the next publish still trusts nothing of the desk", () => {
    const desk = join(dir, "desk11");
    const work = join(dir, "work11");
    mkdirSync(join(desk, ".orbit"), { recursive: true });
    mkdirSync(work);
    writeFileSync(join(work, "a.md"), "a\n");
    // A folder's sync fails (EIO): the marker is in place by then, over whatever was there.
    const eio = join(dir, "eio.cjs");
    writeFileSync(eio, 'const fs = require("node:fs"); const fsync = fs.fsyncSync; fs.fsyncSync = function (fd) { if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" }); return fsync.apply(this, arguments); };');
    for (const planted of [JSON.stringify({ assignment: "asg-gone", phase: "writing", changed: [], changedTotal: 0, exact: false }), "not a marker", null]) {
      rmSync(join(desk, MARKER), { force: true });
      if (planted !== null) writeFileSync(join(desk, MARKER), planted);
      const r = runWith(eio, "publish", work, desk, "500", "0", "asg-11");
      assert.deepEqual([r.code, r.out], [9, { published: false, failed: "EIO" }], r.err);
      assert.deepEqual(readdirSync(desk), [".orbit"], "nothing written");
      assert.deepEqual(readdirSync(join(desk, ".orbit")), planted === null ? [] : ["publishing.json"], "no marker of its own left");
      if (planted !== null) assert.equal(readFileSync(join(desk, MARKER), "utf8"), planted, "the marker that was there, as it was");
    }
  });

  test("a publish of more paths than an answer may name publishes them all, and names the first of them with how many there were", () => {
    const desk = join(dir, "desk3");
    const work = join(dir, "work3");
    mkdirSync(desk);
    mkdirSync(join(work, "many"), { recursive: true });
    for (let i = 0; i < 650; i += 1) writeFileSync(join(work, "many", `f${String(i).padStart(4, "0")}.txt`), String(i));
    const r = publish(work, desk, "500");
    assert.equal(r.code, 0, r.err);
    assert.deepEqual([(r.out.changed as string[]).length, r.out.changedTotal], [500, 651]);
    assert.deepEqual((r.out.changed as string[]).slice(0, 2), ["many", "many/f0000.txt"]);
    assert.equal(readdirSync(join(desk, "many")).length, 650, "everything is published; only the answer is bounded");
  });

  test("an isolation check's marker in the desk is neither seeded into work, published over, nor taken from a work tree", () => {
    const desk = join(dir, "desk2");
    const work = join(dir, "work2");
    mkdirSync(desk);
    mkdirSync(work);
    writeFileSync(join(desk, ".orbit-canary-0123456789abcdef"), "nonce");
    writeFileSync(join(desk, "kept.md"), "kept");
    assert.deepEqual([run("seed", desk, work).out.seeded, readdirSync(work)], [true, ["kept.md"]]);
    assert.equal(existsSync(join(work, ".orbit-canary-0123456789abcdef")), false);
    // A publish while the marker sits in the desk leaves it there; a marker-named file of the work tree never reaches it.
    writeFileSync(join(work, ".orbit-canary-fedcba9876543210"), "the employee's");
    const { digest: _, ...said } = publish(work, desk).out;
    assert.deepEqual(said, { published: true, changed: [], changedTotal: 0 });
    assert.equal(readFileSync(join(desk, ".orbit-canary-0123456789abcdef"), "utf8"), "nonce");
    assert.equal(existsSync(join(desk, ".orbit-canary-fedcba9876543210")), false);
  });
});

test("what a sync script said, read the same by every provider: a seed's time, what a tree holds that cannot be read", () => {
  assert.equal(seededAtOf('{"seeded":true,"entries":3,"at":1700000000123}'), 1700000000123);
  for (const said of ['{"seeded":true,"entries":3}', '{"at":-1}', '{"at":"1700000000123"}', '{"at":1.5}', "not json", ""]) assert.equal(seededAtOf(said), 0, said);
  assert.equal(deniedOf('{"published":false,"unreadable":"notes: EACCES"}'), "notes: EACCES");
  for (const said of ['{"published":false}', '{"unreadable":7}', "cut sho"]) assert.equal(deniedOf(said), "a path it cannot read", said);
  assert.equal(unreadableTree("notes: EACCES"), "the work tree holds what its employee cannot read (notes: EACCES): nothing was published");
  assert.ok(unreadableTree("x".repeat(5000)).length < 400, "bounded");
  // A publish cut short that could not finish: why, in the words every provider gives.
  assert.deepEqual(partWayOf('{"published":false,"partWay":"EDQUOT","cause":"quota"}'), { cause: "quota", detail: "EDQUOT" });
  assert.deepEqual(partWayOf('{"published":false,"partWay":"notes: EACCES","cause":"unreadable"}'), { cause: "unreadable", detail: "notes: EACCES" });
  for (const said of ['{"published":false,"partWay":"EIO"}', '{"partWay":7,"cause":"quota"}', '{"partWay":"x","cause":"other"}', "not json"]) assert.equal(partWayOf(said)?.cause ?? "failed", "failed", said);
  assert.equal(cutShort({ cause: "quota", detail: "EDQUOT" }), "the desk's quota cannot hold the rest of this work tree, and part of it is on the desk already: give the desk room (the employee's resources), and Orbit finishes it");
  assert.match(cutShort({ cause: "unreadable", detail: "notes: EACCES" }), /^the work tree now holds what its employee cannot read \(notes: EACCES\), and part of it is on the desk already/);
  assert.match(cutShort({ cause: "failed", detail: "EIO" }), /^publishing it was cut short while it wrote the desk \(EIO\): asked again, it is finished$/);
  assert.match(cutShort(null), /^publishing it was cut short while it wrote the desk: asked again, it is finished$/);
  assert.ok(cutShort({ cause: "failed", detail: "\u202ex".repeat(500) }).length < 400, "bounded, printable");
  // A frozen desk says what its own marker says of the tree: nothing of it, part of it, or all of it with no version.
  assert.match(frozenDesk(null), /nothing of this tree was published$/);
  assert.match(frozenDesk("writing"), /cut short while it wrote the desk, so part of it may be there$/);
  assert.match(frozenDesk("written"), /wrote all of it to the desk, but the desk's version was never recorded$/);
});

test("a record the storage helper read back cut short is refused, never taken as the whole record", async () => {
  const storage = Object.create(WorkforceStorage.prototype) as WorkforceStorage;
  storage.helper = async () => ({ code: 0, stdout: Buffer.from('{"version":1,"changed":["a'), stderr: Buffer.alloc(0), timedOut: false, truncated: true });
  await assert.rejects(storage.get("accounts/o/employees/e/desk/version"), /accounts\/o\/employees\/e\/desk\/version is larger than/);
});

describe("a program in a container of its own, gone after it", () => {
  // An engine that runs nothing: the program ends (or outruns its time) as the test says; each removal is recorded.
  const engineOf = (o: { timedOut?: boolean; startFails?: boolean; execFails?: boolean; removeFails?: boolean } = {}) => {
    const removed: string[] = [];
    const engine = {
      containerCreate: async (name: string) => ({ id: `id-${name}`, warnings: [] }),
      containerStart: async () => {
        if (o.startFails === true) throw new Error("the container did not start");
      },
      execCreate: async () => "exec-1",
      execStart: async () => {
        if (o.execFails === true) throw new Error("the container runtime hung up");
        return { timedOut: o.timedOut === true, truncatedStream: false };
      },
      execInspect: async () => ({ ExitCode: o.timedOut === true ? null : 0, Running: o.timedOut === true, Pid: 1 }),
      containerRemove: async (id: string) => {
        removed.push(id);
        if (o.removeFails === true) throw new Error("the container runtime did not answer");
        return "removed" as const;
      },
    };
    return { engine: engine as unknown as DockerEngine, removed };
  };
  const once = (engine: DockerEngine) => runOnce(engine, "x", { HostConfig: {} }, ["true"], { timeoutMs: 1000, maxOutputBytes: 1024 });

  test("its answer comes once its container is gone; one that ended is answered though its container could not be removed", async () => {
    const ok = engineOf();
    assert.deepEqual([(await once(ok.engine)).code, ok.removed.length], [0, 1]);
    const lingers = engineOf({ removeFails: true });
    assert.equal((await once(lingers.engine)).code, 0, "it ended: what is left of its container only sleeps");
  });

  test("one that outran its time is answered once its container is gone -- and when that cannot be done, never: it may still be running", async () => {
    const gone = engineOf({ timedOut: true });
    assert.deepEqual([(await once(gone.engine)).timedOut, gone.removed.length], [true, 1]);
    const left = engineOf({ timedOut: true, removeFails: true });
    await assert.rejects(once(left.engine), /outran its time and could not be removed: it may still be running/);
  });

  test("one whose end was not seen -- asking how it went failed -- is answered by that error once its container is gone, and when that cannot be done, as one that may still be running", async () => {
    const gone = engineOf({ execFails: true });
    await assert.rejects(once(gone.engine), (err: Error) => err.message === "the container runtime hung up" && !(err instanceof StillRunning));
    const left = engineOf({ execFails: true, removeFails: true });
    await assert.rejects(once(left.engine), (err: Error) => err instanceof StillRunning && err.containerId.startsWith("id-x-task-") && /could not be removed after the container runtime hung up: it may still be running$/.test(err.message));
  });

  test("one whose container did not start is removed and says why", async () => {
    const e = engineOf({ startFails: true });
    await assert.rejects(once(e.engine), /did not start/);
    assert.equal(e.removed.length, 1);
  });
});

test("the storage's first setting up in a process removes the storage workers an earlier one left, before running any of its own", async () => {
  const calls: string[] = [];
  let failRemoval = true;
  const engine = {
    containerList: async (labels: Record<string, string>) => {
      calls.push(`list ${labels["orbit-web.prefix"]} ${labels["orbit-web.role"]}`);
      return [{ Id: "w1", Names: ["/x-task-1"], Labels: {}, State: "running" }];
    },
    containerRemove: async (id: string) => {
      calls.push(`remove ${id}`);
      if (failRemoval) {
        failRemoval = false;
        throw new Error("the container runtime did not answer");
      }
      return "removed" as const;
    },
    imageInspect: async () => {
      calls.push("image");
      return null;
    },
  };
  const storage = new WorkforceStorage(engine as unknown as DockerEngine, { names: { prefix: "x" }, images: { storageHelper: "h:1", workstation: "w:1" } } as unknown as SandboxConfig);
  await assert.rejects(storage.ensure(), /did not answer/, "a worker that could not be removed: nothing goes on");
  assert.deepEqual(calls, ["list x storage-worker", "remove w1"]);
  assert.equal((await storage.ensure()).mechanism, "none");
  assert.deepEqual(calls.slice(2), ["list x storage-worker", "remove w1", "image", "image"], "tried again, then the setting up goes on");
  await storage.ensure(true);
  assert.deepEqual(calls.slice(6), ["image", "image"], "once a process");
});

test("a storage worker that outran its time and could not be removed holds the employee's areas until it is gone: no other worker of that employee runs meanwhile, another employee's does", async () => {
  let removable = false;
  const created: string[] = [];
  const engine = {
    containerCreate: async (name: string) => {
      created.push(name);
      return { id: `id-${created.length}`, warnings: [] };
    },
    containerStart: async () => undefined,
    execCreate: async () => "exec-1",
    execStart: async () => ({ timedOut: created.length === 1, truncatedStream: false }),
    execInspect: async () => (created.length === 1 ? { ExitCode: null, Running: true, Pid: 1 } : { ExitCode: 0, Running: false, Pid: 1 }),
    containerRemove: async (id: string) => {
      if (id === "id-1" && !removable) throw new Error("the container runtime did not answer");
      return "removed" as const;
    },
    containerInspect: async (id: string) => (id === "id-1" && !removable ? ({ State: { Running: true } } as unknown as ContainerInspect) : null),
  };
  const storage = new WorkforceStorage(engine as unknown as DockerEngine, { names: { prefix: "x" }, images: { storageHelper: "h:1", workstation: "w:1" } } as unknown as SandboxConfig);
  await assert.rejects(storage.worker("o/e1", [], ["true"], null, 1000), /outran its time and could not be removed: it may still be running/);
  await assert.rejects(storage.worker("o/e1", [], ["true"], null, 1000), /a storage worker of this employee could not be removed and may still be running: no other worker of theirs runs until it is gone/);
  assert.equal(created.length, 1, "no second worker on what the first may still be writing");
  assert.equal((await storage.worker("o/e2", [], ["true"], null, 1000)).code, 0, "another employee's worker runs");
  removable = true;
  assert.equal((await storage.worker("o/e1", [], ["true"], null, 1000)).code, 0, "gone: the employee's workers run again");
  assert.equal(created.length, 3);
});

// A COMPANY DELETED (ADR 0068), with no container runtime: a storage that keeps folder names alone and says what it was
// asked, in order. What the real one removes is tests/sandbox/sandbox.spec.ts's.
describe("everything of one account, removed from the storage", () => {
  const made = (places: string[], containers: Record<string, string>[] = []) => {
    const dirs = new Set(places);
    const asked: string[] = [];
    const gate: { held: Promise<void> | null } = { held: null };
    const gone = async (what: string, p: string) => {
      asked.push(`${what} ${p}`);
      if (gate.held !== null) await gate.held;
      for (const d of [...dirs]) if (d === p || d.startsWith(`${p}/`)) dirs.delete(d);
    };
    const engine = { containerList: async (labels: Record<string, string>) => containers.filter((c) => c["orbit-web.account"] === labels["orbit-web.account"]).map((Labels, i) => ({ Id: `c${i}`, Names: [], Labels, State: "running" })) };
    const allocator = new Allocator({ config: loadSandboxConfig({}), secret: "s".repeat(48), engine: engine as unknown as DockerEngine });
    Object.assign(allocator.storage, {
      ensure: async () => ({ volume: "v" }),
      goneBefore: async (p: string) => void asked.push(`settle ${p}`),
      removeArea: (p: string) => gone("area", p),
      removeDir: (p: string) => gone("dir", p),
      subdirs: async (p: string) => [...new Set([...dirs].filter((d) => d.startsWith(`${p}/`)).map((d) => d.slice(p.length + 1).split("/")[0] as string))].sort(),
    });
    return { allocator, dirs, asked, gate };
  };
  const label = (account: string, role: string) => ({ "orbit-web.account": account, "orbit-web.role": role });

  test("every employee's areas and every team's room go, each by its own mechanism before its folder does; what no record names goes too; another account's stays", async () => {
    const { allocator, dirs, asked } = made(["accounts/a/employees/e1/desk", "accounts/a/employees/e1/assignments/m1/scratch", "accounts/a/employees/e2/cache", "accounts/a/teams/t1/room", "accounts/b/employees/e9/desk"]);
    const r = await allocator.deleteAccount("a");
    assert.deepEqual([r.gone, r.detail], [true, "2 desk(s) and 1 team room(s) are gone, with everything else of the company (read back)"]);
    assert.deepEqual([...dirs], ["accounts/b/employees/e9/desk"]);
    const e1 = "accounts/a/employees/e1";
    assert.deepEqual(asked.slice(0, 7), [`settle ${e1}`, `area ${e1}/assignments/m1/scratch`, `dir ${e1}/assignments/m1`, `area ${e1}/cache`, `area ${e1}/repos`, `area ${e1}/desk`, `dir ${e1}`]);
    assert.deepEqual(asked.slice(-3), ["area accounts/a/teams/t1/room", "dir accounts/a/teams/t1", "dir accounts/a"]);
    assert.equal((await allocator.deleteAccount("a")).gone, true, "gone already is gone");
    await assert.rejects(allocator.deleteAccount("../b"), /orbitId/);
  });

  test("nothing is touched while an attempt of the account still has a container; a chat's own, and another account's, are not in the way", async () => {
    const busy = made(["accounts/a/employees/e1/desk"], [label("a", "tool-plane"), label("a", "model-plane")]);
    const r = await busy.allocator.deleteAccount("a");
    assert.deepEqual([r.gone, busy.asked.length], [false, 0]);
    assert.match(r.detail, /^2 container\(s\) of this company's attempts still exist/);
    const others = made(["accounts/a/employees/e1/desk"], [label("a", "session"), label("b", "tool-plane")]);
    assert.equal((await others.allocator.deleteAccount("a")).gone, true);
  });

  test("who asks is answered within its bound with what is left, and the removal goes on; who asks again joins it; one that failed is told to who waits, and tried afresh", async (t: TestContext) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { allocator, asked, gate, dirs } = made(["accounts/a/employees/e1/desk", "accounts/a/employees/e2/desk"]);
    let open = () => {};
    gate.held = new Promise((r) => (open = r));
    const turn = () => new Promise((r) => setImmediate(r));
    const first = allocator.deleteAccount("a");
    await turn();
    t.mock.timers.tick(20_000);
    assert.deepEqual(await first, { gone: false, detail: "its employees' desks and its teams' rooms are being removed: 0 of 2 are gone" });
    const before = asked.length;
    const second = allocator.deleteAccount("a");
    await turn();
    assert.equal(asked.length, before, "one removal of an account at a time");
    gate.held = null;
    open();
    assert.equal((await second).gone, true);
    assert.equal(dirs.size, 0);
    dirs.add("accounts/a/employees/e3/desk");
    const { removeArea } = allocator.storage;
    allocator.storage.removeArea = async () => {
      throw new Error("the storage helper did not answer");
    };
    await assert.rejects(allocator.deleteAccount("a"), /did not answer/);
    allocator.storage.removeArea = removeArea;
    assert.equal((await allocator.deleteAccount("a")).gone, true);
  });
});

describe("an employee's desk, looked into and cleaned up (the program a storage worker runs)", () => {
  let dir: string;
  let desk: string;
  let cache: string;
  const run = (args: string[], stdin?: unknown) => {
    const r = spawnSync(process.execPath, ["-e", nodeScript(deskScript), ...args], { encoding: "utf8", input: stdin === undefined ? "" : JSON.stringify(stdin) });
    return { code: r.status, out: JSON.parse(r.stdout || "{}") as Record<string, unknown>, err: r.stderr };
  };
  const list = (d: string, max = 100) => run(["list", desk, d, String(max)]);
  const names = (out: Record<string, unknown>): string[] => (out.entries as { name: string }[]).map((e) => e.name);
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "desk-look-"));
    desk = join(dir, "desk");
    cache = join(dir, "cache");
    mkdirSync(join(desk, "toolbox/skills/report"), { recursive: true });
    mkdirSync(join(desk, "toolbox/scripts"), { recursive: true });
    mkdirSync(join(desk, "notes/old"), { recursive: true });
    mkdirSync(join(desk, ".orbit-publish"));
    mkdirSync(join(desk, "lost+found"));
    mkdirSync(join(cache, "npm"), { recursive: true });
    writeFileSync(join(desk, "toolbox/skills/report/SKILL.md"), "# report\n");
    writeFileSync(join(desk, "notes/plan.md"), "plan");
    writeFileSync(join(desk, "notes/old/big.log"), "x".repeat(5000));
    writeFileSync(join(desk, "notes/.orbit-canary-0123456789abcdef"), "deeper down, only a name");
    writeFileSync(join(desk, "report.html"), "<script>alert(1)</script>");
    writeFileSync(join(desk, "data.bin"), Buffer.from([0x50, 0x4b, 0x00, 0x01]));
    writeFileSync(join(desk, ".orbit-canary-0123456789abcdef"), "a marker");
    writeFileSync(join(desk, ".orbit-mine"), "the employee's own");
    writeFileSync(join(cache, "npm/pkg.tgz"), "cached");
    writeFileSync(join(dir, "secret"), "outside the desk");
    mkdirSync(join(dir, "elsewhere"));
    writeFileSync(join(dir, "elsewhere/x"), "outside");
    symlinkSync(join(dir, "secret"), join(desk, "to-secret"));
    symlinkSync(join(dir, "elsewhere"), join(desk, "to-elsewhere"));
  });
  after(() => {
    spawnSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a folder's listing: the biggest first, each folder with what is under it, links never followed, Orbit Web's own names never shown", () => {
    const r = list("");
    assert.equal(r.code, 0, r.err);
    // notes 5028 bytes, report.html 25, .orbit-mine 18, toolbox 9, data.bin 4, then the links (nothing) by name.
    assert.deepEqual(names(r.out), ["notes", "report.html", ".orbit-mine", "toolbox", "data.bin", "to-elsewhere", "to-secret"]);
    const notes = (r.out.entries as { name: string; path: string; type: string; bytes: number; files: number }[]).find((e) => e.name === "notes");
    assert.deepEqual([notes?.path, notes?.type, notes?.bytes, notes?.files], ["notes", "dir", 4 + 5000 + "deeper down, only a name".length, 3]);
    const link = (r.out.entries as { name: string; type: string; bytes: number; target: string | null }[]).find((e) => e.name === "to-elsewhere");
    assert.deepEqual([link?.type, link?.bytes, link?.target], ["link", 0, join(dir, "elsewhere")]);
    assert.equal(r.out.truncated, false);
    assert.deepEqual([r.out.files, r.out.bytes], [7, 5028 + 25 + 18 + 9 + 4]);
    // Deeper down, a marker-shaped name is the employee's own.
    assert.deepEqual(new Set(names(list("notes").out)), new Set(["old", "plan.md", ".orbit-canary-0123456789abcdef"]));
    const cut = list("", 2);
    assert.deepEqual([names(cut.out).length, cut.out.truncated], [2, true]);
  });

  test("a folder is never listed through a link, nor one that is not there or not a folder", () => {
    assert.equal(list("to-elsewhere").code, 4);
    assert.equal(list("nowhere").code, 3);
    assert.equal(list("report.html").code, 6);
    assert.equal(list("../").code, 2);
    assert.equal(list(".orbit-publish").code, 2);
  });

  test("a file's bytes, at most what is asked; never through a link, never a folder", () => {
    const r = run(["read", desk, "report.html", "1000"]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual([Buffer.from(r.out.base64 as string, "base64").toString("utf8"), r.out.bytes, r.out.truncated], ["<script>alert(1)</script>", 25, false]);
    const cut = run(["read", desk, "notes/old/big.log", "10"]);
    assert.deepEqual([Buffer.from(cut.out.base64 as string, "base64").length, cut.out.bytes, cut.out.truncated], [10, 5000, true]);
    assert.equal(run(["read", desk, "to-secret", "1000"]).code, 4, "a link to a file is never opened");
    assert.equal(run(["read", desk, "to-elsewhere/x", "1000"]).code, 4, "nor a file through a linked folder");
    assert.equal(run(["read", desk, "notes", "1000"]).code, 6);
    assert.equal(run(["read", desk, "nowhere.md", "1000"]).code, 3);
    assert.equal(run(["read", desk, ".orbit-canary-0123456789abcdef", "1000"]).code, 2);
  });

  test("a clean that names a path through a link removes nothing", () => {
    const r = run(["clean", desk, cache], { remove: ["notes/plan.md", "to-elsewhere/x"], empty: false, cache: false });
    assert.equal(r.code, 4);
    assert.equal(existsSync(join(desk, "notes/plan.md")), true);
    assert.equal(existsSync(join(dir, "elsewhere/x")), true);
    assert.equal(run(["clean", desk, cache], { remove: ["../secret"], empty: false, cache: false }).code, 2);
  });

  test("a clean removes the named paths -- a read-only folder too, a link as a link -- and says what was not there", () => {
    spawnSync("chmod", ["0555", join(desk, "notes/old")]);
    const r = run(["clean", desk, cache], { remove: ["notes/old", "to-secret", "gone.txt"], empty: false, cache: false });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual([r.out.removed, r.out.paths, r.out.missing, r.out.cacheEmptied], [3, ["notes/old", "to-secret"], ["gone.txt"], false]);
    assert.deepEqual([existsSync(join(desk, "notes/old")), existsSync(join(desk, "to-secret")), existsSync(join(desk, "notes/plan.md"))], [false, false, true]);
    assert.equal(readFileSync(join(dir, "secret"), "utf8"), "outside the desk", "a link's target is never touched");
  });

  test("a clean that removes anything takes the record of what the last publish read with it; one that removes nothing keeps it", () => {
    mkdirSync(join(desk, ".orbit"), { recursive: true });
    writeFileSync(join(desk, ".orbit/index.json"), "[]");
    const none = run(["clean", desk, cache], { remove: ["not-there.md"], empty: false, cache: false });
    assert.deepEqual([none.code, none.out.removed], [0, 0], none.err);
    assert.equal(existsSync(join(desk, ".orbit/index.json")), true, "nothing removed: the record still holds");
    writeFileSync(join(desk, "scratch.md"), "x");
    const some = run(["clean", desk, cache], { remove: ["scratch.md"], empty: false, cache: false });
    assert.deepEqual([some.code, some.out.removed], [0, 1], some.err);
    assert.deepEqual([existsSync(join(desk, ".orbit")), existsSync(join(desk, ".orbit/index.json"))], [true, false], "the next publish reads the desk whole");
  });

  test("emptying the desk keeps the toolbox and Orbit Web's own names; emptying the cache empties it", () => {
    const r = run(["clean", desk, cache], { remove: [], empty: true, cache: true });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.cacheEmptied, true);
    assert.deepEqual(new Set(readdirSync(desk)), new Set(["toolbox", ".orbit", ".orbit-canary-0123456789abcdef", ".orbit-publish", "lost+found"]));
    assert.equal(readFileSync(join(desk, "toolbox/skills/report/SKILL.md"), "utf8"), "# report\n");
    assert.deepEqual(readdirSync(cache), []);
    assert.equal(existsSync(join(dir, "elsewhere/x")), true, "a link's target is never touched");
  });
});

describe("the notes an employee keeps (the program a storage worker runs on its desk's experience folder)", () => {
  let dir: string;
  let folder: string;
  const A = "0b9e1c52-6a0e-4d1f-9a57-1f1a2b3c4d5e";
  const B = "7c1d2e3f-0000-4000-8000-00000000000b";
  const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
  const run = (args: string[], stdin: Buffer | string = "") => {
    const r = spawnSync(process.execPath, ["-e", nodeScript(experienceScript), ...args], { encoding: "utf8", input: stdin });
    return { code: r.status, out: JSON.parse(r.stdout || "{}") as Record<string, unknown>, err: r.stderr };
  };
  type Read = { id: string; base64: string | null; bytes: number; digest: string | null; tooLarge: boolean };
  const read = (ids: string[], max = 32 * 1024) => {
    const r = run(["read", folder, ids.join(","), String(max)]);
    assert.equal(r.code, 0, r.err);
    return r.out.files as Read[];
  };
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "experience-"));
    folder = join(dir, "experience");
    mkdirSync(folder, { mode: 0o700 });
    writeFileSync(join(dir, "secret"), "outside the folder");
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("a note is written whole and read back: it answers the size and SHA-256 of what it read; asked again, the same bytes", () => {
    const note = Buffer.from('{"kind":"lesson","title":"T","summary":"S"}\n---\nBody \u00e9\n');
    const r = run(["put", folder, A], note);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out, { bytes: note.length, digest: sha(note) });
    assert.deepEqual(readFileSync(join(folder, `${A}.md`)), note);
    assert.deepEqual(readdirSync(folder), [`${A}.md`], "nothing is left beside it");
    assert.deepEqual(run(["put", folder, A], note).out, r.out);
    const other = Buffer.from("another text");
    assert.deepEqual(run(["put", folder, A], other).out, { bytes: other.length, digest: sha(other) }, "a write replaces what the file held");
    assert.deepEqual(run(["put", folder, A], note).out, r.out);
  });

  test("a read answers each note's bytes and digest, one not there as none, one larger than asked unread", () => {
    writeFileSync(join(folder, `${B}.md`), "y".repeat(100));
    const [a, missing, big] = read([A, "0000-missing", B], 64);
    assert.deepEqual([a?.id, a?.tooLarge, a?.bytes, a?.digest], [A, false, readFileSync(join(folder, `${A}.md`)).length, sha(readFileSync(join(folder, `${A}.md`)))]);
    assert.deepEqual(Buffer.from(a?.base64 ?? "", "base64"), readFileSync(join(folder, `${A}.md`)));
    assert.deepEqual(missing, { id: "0000-missing", base64: null, bytes: 0, digest: null, tooLarge: false });
    assert.deepEqual(big, { id: B, base64: null, bytes: 100, digest: null, tooLarge: true });
    assert.equal(read([B], 100)[0]?.digest, sha("y".repeat(100)), "at the limit, it is read");
  });

  test("nothing in its place is followed: a link, a folder or a pipe is no note -- read as none, never waited on -- and a put or a removal takes it away as itself", () => {
    const C = "c0ffee00-0000-4000-8000-00000000000c";
    symlinkSync(join(dir, "secret"), join(folder, `${C}.md`));
    assert.deepEqual(read([C])[0], { id: C, base64: null, bytes: 0, digest: null, tooLarge: false });
    assert.deepEqual(run(["put", folder, C], "mine").out, { bytes: 4, digest: sha("mine") });
    assert.equal(lstatSync(join(folder, `${C}.md`)).isFile(), true, "the link was replaced, never written through");
    assert.equal(readFileSync(join(dir, "secret"), "utf8"), "outside the folder");
    rmSync(join(folder, `${C}.md`));
    symlinkSync(join(dir, "secret"), join(folder, `${C}.md`));
    assert.deepEqual(run(["remove", folder, C]).out, { removed: [C] });
    assert.deepEqual([existsSync(join(folder, `${C}.md`)), readFileSync(join(dir, "secret"), "utf8")], [false, "outside the folder"], "a link goes as a link");
    mkdirSync(join(folder, `${C}.md`, "deeper"), { recursive: true });
    assert.equal(read([C])[0]?.base64, null);
    assert.deepEqual(run(["put", folder, C], "mine").out, { bytes: 4, digest: sha("mine") }, "a folder in its place is taken away");
    rmSync(join(folder, `${C}.md`));
    assert.equal(spawnSync("mkfifo", [join(folder, `${C}.md`)]).status, 0);
    assert.deepEqual(read([C])[0], { id: C, base64: null, bytes: 0, digest: null, tooLarge: false }, "a pipe is never opened to wait on");
    assert.deepEqual(run(["remove", folder, C]).out, { removed: [C] });
  });

  test("a removal names what it removed -- one already gone is not named -- and takes away what a put cut short left beside a note", () => {
    writeFileSync(join(folder, `.${B}.md.tmp`), "half a note");
    assert.deepEqual(run(["remove", folder, `${B},${A}`]).out, { removed: [B, A] });
    assert.deepEqual(readdirSync(folder), []);
    assert.deepEqual(run(["remove", folder, A]).out, { removed: [] });
    writeFileSync(join(folder, `.${A}.md.tmp`), "half a note");
    assert.deepEqual(run(["put", folder, A], "whole").out, { bytes: 5, digest: sha("whole") }, "and a put starts again from nothing");
    assert.deepEqual(readdirSync(folder), [`${A}.md`]);
  });

  // The program run with a module loaded first that makes the file system refuse one call, as the test names it.
  const refusing = (call: "openSync" | "writeSync" | "fsyncSync" | "renameSync", code: string, errno: number) => {
    const p = join(dir, `refuse-${call}-${code}.cjs`);
    // Only the note's own calls: the stage made (its name ends .md.tmp), a write or sync of a file (never stdout or
    // stderr), the file put in place.
    const which = { openSync: 'String(a[0]).endsWith(".md.tmp")', writeSync: "a[0] > 2", fsyncSync: "a[0] > 2", renameSync: 'String(a[1]).endsWith(".md")' }[call];
    writeFileSync(p, `const fs = require("node:fs"); const real = fs.${call}; fs.${call} = function (...a) { if (${which}) throw Object.assign(new Error("${code}"), { code: "${code}", errno: ${errno} }); return real.apply(this, a); };`);
    return (args: string[], stdin: string) => {
      const r = spawnSync(process.execPath, ["-r", p, "-e", nodeScript(experienceScript), ...args], { encoding: "utf8", input: stdin });
      return { code: r.status, err: r.stderr };
    };
  };

  test("no room at any step a note takes it -- its file made, written, synced or put in place (a quota counts each) -- is said as no room (7), and nothing of the try is left beside the note it would have replaced", () => {
    const D = "d0d0d0d0-0000-4000-8000-00000000000d";
    const kept = Buffer.from("the note as it was kept");
    assert.equal(run(["put", folder, D], kept).code, 0);
    for (const [call, code, errno] of [["openSync", "ENOSPC", -28], ["writeSync", "EDQUOT", -122], ["fsyncSync", "ENOSPC", -28], ["renameSync", "EDQUOT", -122]] as const) {
      const r = refusing(call, code, errno)(["put", folder, D], "a note with no room");
      assert.equal(r.code, 7, `${call} ${code}: ${r.err}`);
      assert.match(r.err, new RegExp(code));
      assert.deepEqual(readFileSync(join(folder, `${D}.md`)), kept, `${call}: the note it would have replaced stands`);
      assert.deepEqual(readdirSync(folder).filter((f) => f.includes(D)), [`${D}.md`], `${call}: nothing of the try is left`);
    }
    // Anything else is said as itself (1), and leaves nothing either.
    const r = refusing("renameSync", "EIO", -5)(["put", folder, D], "a note");
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /EIO/);
    assert.deepEqual(readdirSync(folder).filter((f) => f.includes(D)), [`${D}.md`]);
    assert.deepEqual(run(["remove", folder, D]).out, { removed: [D] });
  });

  test("an id that is not a plain id is refused (2), and nothing is touched", () => {
    for (const bad of ["../secret", "", "a/b", `${A},..`, "-x"]) {
      assert.equal(run(["put", folder, bad], "x").code, 2, bad);
      assert.equal(run(["read", folder, bad, "100"]).code, 2, bad);
      assert.equal(run(["remove", folder, bad]).code, 2, bad);
    }
    assert.equal(readFileSync(join(dir, "secret"), "utf8"), "outside the folder");
    assert.deepEqual(readdirSync(folder), [`${A}.md`]);
  });
});

describe("the allocator's HTTP door", () => {
  const secret = "z".repeat(48);
  let server: Server;
  let client: AllocatorClient;
  let origin: string;
  const calls: string[] = [];
  const fake = {
    findAttempt: async (k: string) => {
      calls.push(`find ${k}`);
      if (k === "missing:1") return null;
      throw new AllocatorError("conflict", "belongs to another run");
    },
    readFile: async () => Buffer.from([0, 1, 2, 255]),
    writeFile: async (_k: string, p: string, b: Buffer) => {
      calls.push(`write ${p} ${[...b].join(",")}`);
    },
    listDesk: async (_ids: unknown, dir: string, max: number) => ({ deskVersion: 3, entries: [{ name: "a.md", path: `${dir}/a.md`, type: "file", bytes: max, files: 1, modifiedAt: "2026-11-23T00:00:00.000Z", target: null }], truncated: false, bytes: max, files: 1 }),
    readDesk: async (_ids: unknown, path: string) => ({ deskVersion: 3, bytes: 4, data: Buffer.from([0, 1, 2, 255]), truncated: false, modifiedAt: `for ${path}` }),
    cleanDesk: async (_ids: unknown, req: { remove: string[] }, expected: number) => {
      if (expected !== 3) throw new AllocatorError("conflict", "the desk is at version 3");
      return { removed: req.remove.length, paths: req.remove, missing: [], cacheEmptied: false, deskVersion: 3 };
    },
    putExperience: async (_ids: unknown, id: string, content: Buffer) => {
      calls.push(`put ${id} ${[...content].join(",")}`);
      return id === "full" ? { written: false, refusal: "quota", reason: "no room" } : { written: true, bytes: content.length, digest: "d".repeat(64) };
    },
    readExperience: async (_ids: unknown, idList: string[]) => idList.map((id) => (id === "gone" ? { id, data: null, bytes: 0, digest: null, tooLarge: false } : { id, data: Buffer.from([0, 255, 10]), bytes: 3, digest: "e".repeat(64), tooLarge: false })),
    removeExperience: async (_ids: unknown, idList: string[]) => {
      if (idList.includes("frozen")) return { removed: [], frozen: true };
      throw new AllocatorError("unavailable", "no storage worker");
    },
    deleteAccount: async (orbitId: string) => ({ gone: orbitId === "o", detail: `of ${orbitId}` }),
  } as unknown as AllocatorApi;
  before(async () => {
    server = allocatorServer(fake, secret);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    client = new AllocatorClient(origin, secret);
  });
  after(() => new Promise<void>((r) => server.close(() => r())));

  test("a signed call reaches the operation; its answer and its error code come back as they were", async () => {
    assert.equal(await client.findAttempt("missing:1"), null);
    await assert.rejects(client.findAttempt("other:1"), (e: unknown) => e instanceof AllocatorError && e.code === "conflict" && /another run/.test(e.message));
    assert.deepEqual([...((await client.readFile("k:1", "/work/a", 10)) as Buffer)], [0, 1, 2, 255]);
    await client.writeFile("k:1", "/work/b", Buffer.from([255, 0]));
    assert.deepEqual(calls.slice(-1), ["write /work/b 255,0"]);
  });

  test("a look into a desk and its clean-up pass through as they were: a file's bytes as bytes, a refusal with its code", async () => {
    const ids = { orbitId: "o", employeeId: "e", sandboxId: "s" };
    assert.deepEqual((await client.listDesk(ids, "notes", 7)).entries.map((e) => [e.path, e.bytes]), [["notes/a.md", 7]]);
    const read = await client.readDesk(ids, "notes/a.md", 10);
    assert.deepEqual([[...read.data], read.bytes, read.modifiedAt], [[0, 1, 2, 255], 4, "for notes/a.md"]);
    assert.deepEqual((await client.cleanDesk(ids, { remove: ["notes"], empty: false, cache: false }, 3)).paths, ["notes"]);
    await assert.rejects(client.cleanDesk(ids, { remove: ["notes"], empty: false, cache: false }, 2), (e: unknown) => e instanceof AllocatorError && e.code === "conflict");
  });

  test("the notes an employee keeps pass through as they were: a note's bytes as bytes both ways, a refusal and an error with their codes", async () => {
    const ids = { orbitId: "o", employeeId: "e", sandboxId: "s" };
    assert.deepEqual(await client.putExperience(ids, "n1", Buffer.from([255, 0, 13])), { written: true, bytes: 3, digest: "d".repeat(64) });
    assert.deepEqual(calls.slice(-1), ["put n1 255,0,13"]);
    assert.deepEqual(await client.putExperience(ids, "full", Buffer.from("x")), { written: false, refusal: "quota", reason: "no room" });
    const files = await client.readExperience(ids, ["n1", "gone"]);
    assert.deepEqual(files.map((f) => [f.id, f.data === null ? null : [...f.data], f.bytes, f.digest]), [["n1", [0, 255, 10], 3, "e".repeat(64)], ["gone", null, 0, null]]);
    assert.deepEqual(await client.removeExperience(ids, ["frozen"]), { removed: [], frozen: true });
    await assert.rejects(client.removeExperience(ids, ["n1"]), (e: unknown) => e instanceof AllocatorError && e.code === "unavailable");
  });

  test("a company's removal passes through as it was; an allocator of an earlier release, which knows no such operation, is said to be one", async () => {
    assert.deepEqual([await client.deleteAccount("o"), await client.deleteAccount("p")], [{ gone: true, detail: "of o" }, { gone: false, detail: "of p" }]);
    const earlier = createServer((req, res) => {
      req.resume();
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "not_found", message: "no such operation" } }));
    });
    await new Promise<void>((r) => earlier.listen(0, "127.0.0.1", () => r()));
    try {
      const old = new AllocatorClient(`http://127.0.0.1:${(earlier.address() as AddressInfo).port}`, secret);
      await assert.rejects(old.deleteAccount("o"), (e: unknown) => e instanceof AllocatorError && e.code === "unavailable" && /the allocator is of an earlier release .*: update it/.test(e.message));
    } finally {
      await new Promise<void>((r) => earlier.close(() => r()));
    }
  });

  test("an unsigned, wrongly signed or replayed request is refused before it is read", async () => {
    const post = (headers: Record<string, string>, body = '{"dispatchKey":"missing:1"}') =>
      new Promise<number>((resolve, reject) => {
        const u = new URL(`${origin}/v1/findAttempt`);
        const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "content-type": "application/json", ...headers } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(body);
      });
    const before = calls.length;
    assert.equal(await post({}), 401);
    const wrong = new AllocatorClient(origin, "y".repeat(48));
    await assert.rejects(wrong.findAttempt("missing:1"), (e: unknown) => e instanceof AllocatorError && e.code === "unauthorized");
    const { signedHeaders } = await import("../contexts/execution/infrastructure/sandbox/allocator-protocol.js");
    const body = '{"dispatchKey":"missing:1"}';
    const h = signedHeaders(secret, "POST", "/v1/findAttempt", Buffer.from(body));
    assert.equal(await post(h, body), 200);
    assert.equal(await post(h, body), 401, "the same request twice");
    assert.equal(calls.length, before + 1);
  });

  test("an oversized request gets a clean 413 JSON response instead of a socket hangup", async () => {
    const small = allocatorServer(fake, secret, () => undefined, 64);
    await new Promise<void>((r) => small.listen(0, "127.0.0.1", () => r()));
    try {
      const port = (small.address() as AddressInfo).port;
      const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: "/v1/findAttempt", method: "POST", headers: { "content-type": "application/json" } }, (r) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => resolve({ status: r.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        req.end("x".repeat(256));
      });
      assert.equal(res.status, 413);
      assert.match(res.body, /too large/i);
    } finally {
      await new Promise<void>((r) => small.close(() => r()));
    }
  });
});

test("XFS project quota usage formatting preserves exact integer bytes at and above 2 GiB", () => {
  const m = /xfs_quota -x -c "report -p -b -N -L \$id -U \$id" \/pool \| (awk '[^']+')/.exec(HELPER_SH);
  const cmd = m?.[1];
  if (typeof cmd !== "string") assert.fail("helper-sh must format xfs_quota report output with awk");
  assert.match(cmd, /printf "%.0f %.0f\\n"/);
  const sample = ["#42        128       0  2097152  00 [--------]", "#43       4096       0 10485760  00 [--------]"];
  const expected = [`${128 * 1024} ${2048 * MiB}`, `${4096 * 1024} ${10240 * MiB}`];
  for (let i = 0; i < sample.length; i += 1) {
    const out: ReturnType<typeof spawnSync> = spawnSync("sh", ["-c", cmd], { input: `${sample[i]}\n`, encoding: "utf8" });
    assert.equal(out.status, 0, String(out.stderr));
    assert.equal(String(out.stdout).trim(), expected[i]);
  }
});
