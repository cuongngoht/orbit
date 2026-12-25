// WHAT THE RUNTIME SECURITY PAGE SAYS OF THIS HOST (0.8.2), from Orbit Web's own configuration and the allocator's last
// probe: a configuration that is refused (nothing runs), the two services disagreeing (a fault to fix, said with what to
// set), a backend that is simply off, and otherwise what the sensor last said. Never a healthy word without a report.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import type { Db } from "../../../infra/db/db.js";
import type { EventBus } from "../../../core/events/event-bus.js";
import type { AuditService } from "../../../modules/governance/audit.service.js";
import type { PolicyService } from "../../../modules/governance/policy.service.js";
import type { RuntimeHostProbe } from "../../execution/infrastructure/sandbox/runtime-security-wire.js";
import type { SecurityRepository } from "../infrastructure/security.repository.js";
import { RuntimeSecurityService } from "./runtime-security.service.js";

const probeOf = (backend: "tetragon" | "disabled"): RuntimeHostProbe => ({
  backend,
  backendVersion: backend === "tetragon" ? "v1.8.0" : null,
  backendImage: null,
  hostKind: "native-linux",
  kernel: "6.8.0",
  arch: "x86_64",
  floor: "disabled",
  sensor: backend === "tetragon" ? { state: "HEALTHY", generation: "g1", since: null, version: "v1.8.0", image: "tetragon", detail: "the sensor answers" } : { state: "DISABLED", generation: null, since: null, version: null, image: null, detail: "off" },
  capabilities: [],
  resources: { cpuPercent: null, memoryMiB: null },
  probedAt: "2026-12-10T00:00:00.000Z",
});

const hostOf = async (env: Record<string, string>, probe: RuntimeHostProbe | null) => {
  const repo = { runtimeProbe: async () => probe, feed: async () => ({ sensor: null, lastEventAt: null, lost: 0, unattributed: 0 }) } as unknown as SecurityRepository;
  const service = new RuntimeSecurityService({ sourceEnv: env } as unknown as AppConfig, {} as Db, repo, {} as PolicyService, {} as AuditService, {} as EventBus, null);
  return service.host();
};

test("a refused sandbox configuration is said as such: nothing runs, and the reason is the configuration's own", async () => {
  const host = await hostOf({ ORBIT_WEB_RUNTIME_SECURITY_FLOOR: "observe" }, null);
  assert.equal(host.sensor.state, "UNAVAILABLE");
  assert.match(host.sensor.detail, /^This deployment's sandbox configuration is refused, so no employee's work runs on this host: ORBIT_WEB_RUNTIME_SECURITY_FLOOR=observe needs a runtime security backend, and ORBIT_WEB_RUNTIME_SECURITY is off/);
});

test("off in both services (the default): DISABLED, and nothing else is claimed", async () => {
  const host = await hostOf({}, probeOf("disabled"));
  assert.deepEqual([host.backend, host.sensor.state, host.floor], ["disabled", "DISABLED", "disabled"]);
  assert.equal(host.sensor.detail, "No runtime security backend is configured on this host (ORBIT_WEB_RUNTIME_SECURITY=off).");
});

test("the two services disagree: UNAVAILABLE in either direction, with what to set -- never a quiet off or a healthy sensor", async () => {
  const offHere = await hostOf({}, probeOf("tetragon"));
  assert.deepEqual([offHere.backend, offHere.sensor.state], ["disabled", "UNAVAILABLE"]);
  assert.match(offHere.sensor.detail, /^Orbit Web's configuration says ORBIT_WEB_RUNTIME_SECURITY=off, but the allocator runs a runtime security backend \(tetragon\): set the same in both services .* Until then every attempt held to observe or enforce is refused\.$/);
  const offThere = await hostOf({ ORBIT_WEB_RUNTIME_SECURITY: "tetragon" }, probeOf("disabled"));
  assert.deepEqual([offThere.backend, offThere.sensor.state], ["tetragon", "UNAVAILABLE"]);
  assert.match(offThere.sensor.detail, /^Orbit Web is configured for a runtime security backend \(tetragon\), but the allocator runs none: set the same in both services/);
});

test("on in both services: what the sensor last said", async () => {
  const host = await hostOf({ ORBIT_WEB_RUNTIME_SECURITY: "tetragon", ORBIT_WEB_RUNTIME_SECURITY_FLOOR: "observe" }, probeOf("tetragon"));
  assert.deepEqual([host.backend, host.sensor.state, host.sensor.detail, host.floor], ["tetragon", "HEALTHY", "the sensor answers", "observe"]);
});
