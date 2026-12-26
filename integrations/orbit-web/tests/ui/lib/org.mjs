// An organization made through Orbit Web's own routes, as a person would make it: the office, its departments, hired
// employees (each with a sandbox the fake provider makes READY), appointments, delegation grants and missions. Every
// employee's CLI is one scripted router: a handler is chosen by a marker the mission's goal carries.
import { DEFAULT_PRESETS } from "@orbit-web/contracts";

const ifMatch = (v) => ({ "if-match": `"${v}"` });
let n = 0;
const key = (what) => ({ "idempotency-key": `ui-${what}-${Date.now()}-${(n += 1)}` });

export function ok(r, what) {
  if (r.status !== 200 && r.status !== 201 && r.status !== 202) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body;
}

// What was read, to be sent back changed: without what the server alone says beside it.
export const without = (read, ...names) => Object.fromEntries(Object.entries(read).filter(([k]) => !names.includes(k)));

// Every employee's CLI, of every account the harness holds: ONE scripted router per sandbox provider, whose first
// handler matching the prompt runs. A run no handler matches ends having done nothing (the engine then blocks its
// work, which a scenario never wants -- so every mission's goal names its handler).
function routerOf(ctx) {
  if (ctx.handlers === undefined) {
    ctx.handlers = [];
    ctx.sandbox.cli.on(ctx.program("claude"), {
      spawn: ctx.scriptedEmployee(async (t) => {
        const h = ctx.handlers.find((x) => x.when(t.prompt));
        if (h) await h.run(t);
      }),
    });
  }
  return ctx.handlers;
}

export class Org {
  // `browser`: an account's signed-in browser (the harness's own owner by default).
  constructor(ctx, browser = ctx.h.owner) {
    this.ctx = ctx;
    this.b = browser;
    this.ids = {};
    this.dept = {};
    this.connection = null;
  }

  async start(officeName) {
    const list = ok(await this.b.get("/api/connections"), "connections").connections;
    this.connection = list.find((c) => c.runtime === "claude" && c.auth === "connected");
    if (!this.connection) throw new Error("the harness made no connected Claude Code connection");
    ok(await this.b.send("POST", "/api/office/setup", { name: officeName }), "office setup");
    routerOf(this.ctx);
  }

  on(when, run) {
    routerOf(this.ctx).push({ when: typeof when === "string" ? (p) => p.includes(when) : when, run });
  }

  async department(name) {
    this.dept[name] = ok(await this.b.send("POST", "/api/office/departments", { name }), `department ${name}`).id;
    return this.dept[name];
  }

  async hire(name, o = {}) {
    const model = this.connection.catalog.models[0];
    const r = await this.b.send("POST", "/api/employees", {
      name,
      ...(o.department ? { departmentId: this.dept[o.department] } : {}),
      profile: { title: o.title ?? "Analyst", duties: o.duties ?? "Work for the company.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: this.connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: o.lead === true, maxAssistants: 0, canHirePermanent: false },
      resources: o.profile ?? (o.preset ?? DEFAULT_PRESETS[0]).profile,
      skipProbation: true,
      skipReason: "an employee of the UI evidence organization",
    });
    const made = ok(r, `hire ${name}`);
    this.ids[name] = made.id;
    return made.id;
  }

  async ready(names = Object.keys(this.ids), timeoutMs = 60_000) {
    for (const name of names) await this.ctx.eventually(async () => ok(await this.b.get(`/api/employees/${this.ids[name]}`), `employee ${name}`), (d) => d.sandbox.state === "READY", timeoutMs);
  }

  async appoint(role, name, department) {
    ok(await this.b.send("POST", "/api/office/appointments", { role, employeeId: this.ids[name], ...(department ? { departmentId: this.dept[department] } : {}), reason: "the company's leadership" }), `appoint ${name} ${role}`);
  }

  async grant(lead, to) {
    ok(await this.b.send("POST", `/api/employees/${this.ids[lead]}/delegation-grants`, { target: { kind: "employee", employeeId: this.ids[to] }, note: "leads this team" }), `grant ${lead} → ${to}`);
  }

  // The account's budget, changed on the version just read (a start re-reads the host's capacity and may move it: a
  // stale version is read again).
  async budget(patch) {
    for (let tries = 0; ; tries += 1) {
      const r = ok(await this.b.get("/api/office/resources"), "resources");
      const changed = await this.b.send("PATCH", "/api/office/resources/budget", patch, ifMatch(r.budget.version));
      if (changed.status !== 412 || tries >= 5) return ok(changed, "budget");
    }
  }

  async resources() {
    return ok(await this.b.get("/api/office/resources"), "resources");
  }

  // A mission to a department (its manager), an employee, or the CEO; the goal carries the handler's marker.
  async mission(title, goal, target, deliverable = "report.md", deadline = null) {
    const t = target.kind === "department" ? { kind: "department", departmentId: this.dept[target.name] } : target.kind === "employee" ? { kind: "employee", employeeId: this.ids[target.name] } : { kind: "ceo" };
    const m = ok(await this.b.send("POST", "/api/missions", { title, goal, target: t, whenBusy: "enqueue", deliverables: [{ name: deliverable, required: true }], acceptanceCriteria: ["Answers the goal"], ...(deadline === null ? {} : { deadline }) }, key("mission")), `mission ${title}`);
    return m.missionId;
  }

  async missionDetail(id) {
    return ok(await this.b.get(`/api/missions/${id}`), `mission ${id}`);
  }
}

// A part's work: writes its deliverable and hands it in.
export async function handIn(t, file, summary) {
  await t.call("write_file", { path: `/output/${file}`, content: `# ${summary}\n\nPrepared for the UI evidence organization.\n` });
  await t.call("submit_handoff", { summary });
}
