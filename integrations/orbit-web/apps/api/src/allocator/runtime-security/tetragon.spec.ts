// THE SENSOR THE OPERATOR RUNS IS THE SENSOR THE CODE WAS PROVEN AGAINST (ADR 0063): docker/compose.runtime-security.yaml
// names the image and the command line a deployment's sensor runs; tetragon.ts names the same for the real-kernel tier.
// A pin moved in one place only would run a sensor nobody tested, or export what was meant to be filtered out at the
// source (a process's arguments), so the two are held equal here.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { DockerEngine } from "../docker/engine.js";
import { controlPlaneOf, parseControlPlane } from "../../config/sandbox-config.js";
import { SENSOR_LABEL, TETRAGON_ARGS, TETRAGON_IMAGE, TetragonBackend } from "./tetragon.js";

const COMPOSE = resolve(import.meta.dirname, "../../../../../../docker/compose.runtime-security.yaml");

// The sensor's service block, read as text: its `image:`, its `command:` list (a value quoted as YAML quotes it) and its
// `labels:`.
function sensorService(): { image: string | null; command: string[]; labels: Record<string, string> } {
  const lines = readFileSync(COMPOSE, "utf8").split("\n");
  const start = lines.indexOf("  orbit-tetragon:");
  const end = lines.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  const block = lines.slice(start + 1, end === -1 ? undefined : end);
  const image = block.find((l) => l.startsWith("    image: "))?.slice("    image: ".length).trim() ?? null;
  const at = block.indexOf("    command:");
  const command: string[] = [];
  for (const l of block.slice(at + 1)) {
    if (!l.startsWith("      - ")) break;
    command.push(unquote(l.slice("      - ".length)));
  }
  const labels: Record<string, string> = {};
  const lat = block.indexOf("    labels:");
  for (const l of lat === -1 ? [] : block.slice(lat + 1)) {
    const m = /^ {6}([^:\s]+): (.+)$/.exec(l);
    if (m === null) break;
    labels[m[1] as string] = unquote((m[2] as string).trim());
  }
  return { image, command: at === -1 ? [] : command, labels };
}

function unquote(v: string): string {
  if (v.startsWith('"')) return JSON.parse(v) as string;
  if (v.startsWith("'")) return v.slice(1, -1).replaceAll("''", "'");
  return v;
}

test("the compose override runs the sensor image the code pins, by digest", () => {
  const { image } = sensorService();
  assert.equal(image, TETRAGON_IMAGE);
  assert.match(TETRAGON_IMAGE, /^quay\.io\/cilium\/tetragon:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/, "a version tag AND a digest, never latest");
});

test("the compose override runs the sensor with the code's command line: no network port, arguments filtered at the source", () => {
  const { command } = sensorService();
  assert.deepEqual(command, [...TETRAGON_ARGS]);
  assert.equal(command[command.indexOf("--health-server-address") + 1], "", "no health port: the sensor has no network");
  assert.match(command[command.indexOf("--field-filters") + 1] ?? "", /process\.arguments,parent\.arguments.*EXCLUDE/);
});

// (0.8.2) ONE sensor per host. The override labels its sensor; the allocator counts the running containers that carry
// that label, and a second one -- another compose project, a sensor started by hand -- is never HEALTHY: what refuses or
// reports an attempt's program is then no longer this sensor's to prove.
test("the compose override labels its sensor with the label the allocator counts", () => {
  assert.equal(sensorService().labels[SENSOR_LABEL.key], SENSOR_LABEL.value);
});

class SensorHost {
  sensors: { Id: string; State: string }[] = [{ Id: "a".repeat(64), State: "running" }];
  private execs = new Map<string, string[]>();
  private n = 0;
  containerInspect(nameOrId: string): Promise<unknown> {
    return Promise.resolve(nameOrId === "orbit-tetragon" ? { Id: "a".repeat(64), State: { Running: true, Status: "running", StartedAt: "2026-12-10T00:00:00Z", FinishedAt: "" }, Config: { Image: "tetragon" } } : null);
  }
  containerList(labels: Record<string, string | null>): Promise<{ Id: string; Names: string[]; Labels: Record<string, string>; State: string }[]> {
    assert.deepEqual(labels, { [SENSOR_LABEL.key]: SENSOR_LABEL.value });
    return Promise.resolve(this.sensors.map((x) => ({ ...x, Names: [`/${x.Id.slice(0, 6)}`], Labels: { [SENSOR_LABEL.key]: SENSOR_LABEL.value } })));
  }
  execCreate(_id: string, config: { Cmd: string[] }): Promise<string> {
    this.n += 1;
    this.execs.set(`x${this.n}`, config.Cmd);
    return Promise.resolve(`x${this.n}`);
  }
  execStart(execId: string, run: { onStdout: (b: Buffer) => void }): Promise<{ timedOut: boolean; truncatedStream: boolean }> {
    const cmd = this.execs.get(execId) ?? [];
    run.onStdout(Buffer.from(cmd.includes("version") ? "CLI version: v1.8.0" : "Health Status: running"));
    return Promise.resolve({ timedOut: false, truncatedStream: false });
  }
  execInspect(): Promise<{ ExitCode: number | null; Running: boolean; Pid: number }> {
    return Promise.resolve({ ExitCode: 0, Running: false, Pid: 1 });
  }
}

test("one sensor on the host is HEALTHY; a second running one makes it DEGRADED, said with what to do", async () => {
  const events = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "rs-tetragon-"));
  try {
    const host = new SensorHost();
    const backend = new TetragonBackend({ engine: host as unknown as DockerEngine, sensor: "orbit-tetragon", eventsDir: events, stateFile: null });
    const one = await backend.status();
    assert.deepEqual([one.state, one.version, one.detail], ["HEALTHY", "v1.8.0", "the sensor answers on its socket"]);
    host.sensors.push({ Id: "b".repeat(64), State: "running" }, { Id: "c".repeat(64), State: "exited" });
    const two = await backend.status();
    assert.equal(two.state, "DEGRADED");
    assert.equal(two.detail, "2 runtime security sensors run on this host, and exactly one may (orbit-tetragon): stop the others -- nothing is proven while they run");
    host.sensors.pop();
    host.sensors.pop();
    assert.equal((await backend.status()).state, "HEALTHY", "once the other is gone");
  } finally {
    rmSync(events, { recursive: true, force: true });
  }
});

// (0.8.2) RUNTIME SECURITY IS OFF UNLESS THE OPERATOR ADDS THE OVERRIDE: none of the deployment files an installation
// starts from runs a sensor, asks for a privileged container or the host's namespaces, or turns the backend on. The one
// runtime security setting they carry is the floor, forwarded from .env (disabled unless set), so that removing the
// override never lowers a floor a person set: with no backend, a floor above disabled is refused at start.
test("no default deployment runs a sensor or turns runtime security on: only the override does", () => {
  const FLOOR = "  ORBIT_WEB_RUNTIME_SECURITY_FLOOR: ${ORBIT_WEB_RUNTIME_SECURITY_FLOOR:-disabled}";
  for (const file of ["compose.yaml", "compose.published.yaml", "compose.governed.yaml", "compose.trial.yaml"]) {
    const text = readFileSync(resolve(COMPOSE, "..", file), "utf8");
    for (const word of ["tetragon", "privileged", "pid: host", "cgroup: host", "/sys/kernel"]) assert.equal(text.includes(word), false, `${file} says ${word}`);
    const said = text.split("\n").filter((l) => l.includes("ORBIT_WEB_RUNTIME_SECURITY") && !l.trimStart().startsWith("#"));
    assert.deepEqual(said, file === "compose.trial.yaml" ? [] : [FLOOR], `${file}: only the floor, forwarded, in the settings both services read`);
  }
  const override = readFileSync(COMPOSE, "utf8");
  assert.match(override, /^ {6}ORBIT_WEB_RUNTIME_SECURITY: tetragon$/m, "the override turns it on");
});

// The capacity Orbit Web hands employees is the host minus what the control plane and the sensor are given: the override
// raises the allocator's limits, so the entry it puts in place of the allocator's says the same figures -- and only
// that entry, since the file below it decides which services there are (the governed deployment's agent is one).
test("the override raises only the allocator's entry in the control plane, over each compose file it may be laid on", () => {
  const override = readFileSync(COMPOSE, "utf8");
  // It never says the whole list again: the file below it decides which services there are.
  assert.ok(!/ORBIT_WEB_CONTROL_PLANE_LIMITS:/.test(override), "the override names only what it raises");
  const raised = /ORBIT_WEB_CONTROL_PLANE_LIMITS_OVERRIDE: "([^"]+)"/.exec(override)?.[1] ?? "";
  const allocator = /^allocator:(\$\{ORBIT_WEB_ALLOCATOR_CPUS:-[^}]+\}):(\$\{ORBIT_WEB_ALLOCATOR_MEMORY:-[^}]+\})$/.exec(raised);
  assert.ok(allocator !== null, raised);
  assert.ok(override.includes(`    cpus: ${allocator[1]}\n    mem_limit: ${allocator[2]}`), "the allocator's own cpus / mem_limit");
  // What compose makes of a value when nothing in .env says otherwise.
  const defaults = (v: string) => v.replace(/\$\{[A-Z0-9_]+:-([^}]*)\}/g, "$1");
  for (const file of ["compose.yaml", "compose.published.yaml", "compose.governed.yaml"]) {
    const listed = /ORBIT_WEB_CONTROL_PLANE_LIMITS: "([^"]+)"/.exec(readFileSync(resolve(COMPOSE, "..", file), "utf8"))?.[1] ?? "";
    const base = parseControlPlane(defaults(listed));
    const laid = controlPlaneOf({ ORBIT_WEB_CONTROL_PLANE_LIMITS: defaults(listed), ORBIT_WEB_CONTROL_PLANE_LIMITS_OVERRIDE: defaults(raised) });
    assert.deepEqual(laid.map((c) => c.name), base.map((c) => c.name), `${file}: every service it lists, and only those`);
    assert.deepEqual(laid.filter((c) => c.name !== "allocator"), base.filter((c) => c.name !== "allocator"), `${file}: every other entry its own`);
    assert.deepEqual(laid.find((c) => c.name === "allocator"), { name: "allocator", cpuMillis: 500, memoryMiB: 512 }, file);
  }
  assert.ok(override.includes("    cpus: ${ORBIT_WEB_RUNTIME_SECURITY_CPUS:-1.0}\n    mem_limit: ${ORBIT_WEB_RUNTIME_SECURITY_MEMORY:-1g}"));
  assert.ok(override.includes("ORBIT_WEB_RUNTIME_SECURITY_RESERVE_CPU: ${ORBIT_WEB_RUNTIME_SECURITY_CPUS:-1.0}") && override.includes("ORBIT_WEB_RUNTIME_SECURITY_RESERVE_MEMORY: ${ORBIT_WEB_RUNTIME_SECURITY_MEMORY:-1g}"));
});
