import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { noResources, OUTSIDE_ACTIONS, RESPONSIBILITY_ACTIONS, type AutonomyMode, type ResponsibilityAction, type ResponsibilityResources } from "@orbit-web/contracts";
import { ACTION_KINDS } from "@orbit-web/governance-core";
import { recipientsParam } from "../../email/domain/outbound.js";
import { asksTheMode, databasesLet, hasPlace, inForce, onlyReads, placeOf, says, stillNamed, type Asked, type Located, type Under, type Yes } from "./authority.js";

const NOW = Date.parse("2027-01-04T02:00:00.000Z");
const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();

const yes = (id: string, over: Partial<Omit<Yes, "scope">> & { resources?: Partial<ResponsibilityResources>; until?: string | null } = {}): Yes => {
  const { resources, until, ...rest } = over;
  return { id, once: false, employeeId: "binh", digest: "d1", actions: ["workspace.execute", "tool.connector"], scope: { resources: { ...noResources(), repositories: ["tools"], ...resources }, until: until ?? null }, expiresAt: null, endedAt: null, ...rest };
};
const under = (began: Yes | null, standing: Yes | null = began, stopped = false): Under => ({ began, standing, stopped });
const asked = (action: string, resource = "binh", params: Asked["params"] = {}, answering = false): Asked => ({ action, resource, params, answering, checking: false });
const inRepo = (...ids: string[]): Located => ({ in: "repositories", ids, to: [] });
const FREE = { set: "governed_external" as AutonomyMode | null, on: true };
const ALL = [...RESPONSIBILITY_ACTIONS];

describe("the yes a piece of an employee's own work goes on under", () => {
  test("the one it began under, while that holds; then the one given since, and what began before is held to both", () => {
    const began = yes("a");
    const shown = (w: Under): string => {
      const f = inForce(w, NOW);
      return "why" in f ? f.why : f.by.map((y) => y.id).join("+");
    };
    const cases: [string, Under, string][] = [
      ["it holds", under(began), "a"],
      ["it holds for a while yet", under(yes("a", { expiresAt: at(1), until: at(1) })), "a"],
      ["it ran out", under(yes("a", { expiresAt: at(0) })), "RESPONSIBILITY_GRANT_EXPIRED"],
      ["what it is to has ended", under(yes("a", { until: at(-1) })), "RESPONSIBILITY_GRANT_EXPIRED"],
      ["it was taken back", under(yes("a", { endedAt: at(-1) }), null), "RESPONSIBILITY_GRANT_ENDED"],
      ["it is known no more", under(null), "RESPONSIBILITY_GRANT_ENDED"],
      ["a person said yes again to the same", under(yes("a", { endedAt: at(-9) }), yes("b")), "b"],
      ["... and to something else", under(yes("a", { endedAt: at(-9) }), yes("b", { digest: "d2" })), "a+b"],
      ["... which has run out as well", under(yes("a", { endedAt: at(-9) }), yes("b", { expiresAt: at(-1) })), "RESPONSIBILITY_GRANT_EXPIRED"],
      ["somebody else looks after it now", under(yes("a", { endedAt: at(-9) }), yes("b", { employeeId: "tam" })), "RESPONSIBILITY_GRANT_ENDED"],
      ["a person had it run once, and that once is over: what is looked after all the time holds still", under(yes("once", { once: true, endedAt: at(-9) }), yes("b")), "b"],
      ["... and nothing is", under(yes("once", { once: true, expiresAt: at(-9) }), null), "RESPONSIBILITY_GRANT_EXPIRED"],
      ["a yes given since changes nothing while its own holds", under(yes("once", { once: true }), yes("b", { digest: "d2" })), "once"],
    ];
    assert.deepEqual(cases.map(([said, w]) => `${said}: ${shown(w)}`), cases.map(([said, , want]) => `${said}: ${want}`));
  });
});

describe("where something is asked for", () => {
  test("is read from what the policy is asked about, and nowhere else is a place", () => {
    const cases: [Asked, unknown][] = [
      [asked("repository.read", "github:acme/tools"), { of: "repository", connector: "github", owner: "acme", project: null, name: "tools" }],
      [asked("tool.connector", "github:acme/tools"), { of: "repository", connector: "github", owner: "acme", project: null, name: "tools" }],
      [asked("tool.connector", "azure-devops:Fabrikam/Fiber"), { of: "repository", connector: "azure", owner: "Fabrikam", project: "Fiber", name: null }],
      [asked("connector.write", "azure-devops:Fabrikam/Fiber", { repository: "Web" }), { of: "repository", connector: "azure", owner: "Fabrikam", project: "Fiber", name: "Web" }],
      [asked("tool.connector", "mcp:handbook/search"), { of: "mcp_server", slug: "handbook" }],
      [asked("email.read", "email:c1/inbox/sub"), { of: "mailbox", id: "c1", to: [] }],
      [asked("email.send", "email:c1/outbound/o1", { recipients: recipientsParam(["Lan@Example.com"], ["an@example.com"]) }), { of: "mailbox", id: "c1", to: ["lan@example.com", "an@example.com"] }],
      [asked("teams.read", "teams:t1/teams:channel:c1:t2:19:x@thread.tacv2"), { of: "teams_account", id: "t1", to: [] }],
      [asked("teams.send", "teams:t1/teams:chat:c1:19:x@thread.v2"), { of: "teams_account", id: "t1", to: ["teams:chat:c1:19:x@thread.v2"] }],
      [asked("work.delegate", "tam", { employee: "tam", manager: "mai" }), { of: "colleague", id: "tam" }],
      [asked("performance.read", "department:ops"), { of: "department", id: "ops" }],
    ];
    assert.deepEqual(cases.map(([a]) => placeOf(a)), cases.map(([, want]) => want));
    const nowhere = [
      asked("tool.connector", "github:acme"), asked("tool.connector", "gitlab:acme/tools"), asked("tool.connector", "mcp:handbook"), asked("repository.read", "tools"),
      asked("email.send", "email:c1/outbound/o1"), asked("email.send", "email:c1/outbound/o1", { recipients: recipientsParam([], []) }), asked("email.send", "email:c1/outbound/o1", { recipients: 7 }), asked("email.read", "teams:t1/x"),
      asked("teams.send", "teams:t1/somebody"), asked("workspace.execute"), asked("repository.merge", "github:acme/tools"),
    ];
    assert.deepEqual(nowhere.map(placeOf), nowhere.map(() => null));
  });

  test("each action that names something is asked where, and only what reaches outside asks how far it may go", () => {
    assert.deepEqual(ALL.filter((a) => !hasPlace(a)), ["workspace.execute", "tool.web", "network.egress"]);
    assert.deepEqual(ALL.filter(asksTheMode), ["connector.write", "email.send", "teams.send"]);
  });
});

describe("what a yes lets", () => {
  const said = (w: Under, a: Asked, l: Located | null = null, mode: Parameters<typeof says>[3] = FREE): string => says(w, a, l, mode, NOW);

  test("what it names, where it names it, and nothing else -- whatever anybody else would let", () => {
    const w = under(yes("a", { actions: ["workspace.execute", "tool.connector"] }));
    const hub = asked("tool.connector", "github:acme/tools");
    assert.deepEqual(
      [said(w, asked("workspace.execute")), said(w, hub, inRepo("tools")), said(w, hub, inRepo("other")), said(w, hub, inRepo()), said(w, hub, null), said(w, asked("tool.web")), said(w, asked("connector.write", "github:acme/tools"), inRepo("tools"))],
      ["held", "held", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "RESPONSIBILITY_ACTION_NOT_NAMED", "RESPONSIBILITY_ACTION_NOT_NAMED"],
    );
  });

  test("nothing no responsibility can name: what is the Software Factory's, a person's, or unknown", () => {
    const w = under(yes("a", { actions: ALL }));
    const never = ACTION_KINDS.filter((a) => !(ALL as string[]).includes(a) && a !== "artifact.publish" && a !== "agent.run.start" && a !== "performance.read");
    assert.ok(never.includes("repository.push") && never.includes("repository.merge") && never.includes("employee.hire_assistant") && never.includes("governance.policy.propose"));
    for (const a of [...never, "database.write", "anything"]) assert.equal(said(w, asked(a, "github:acme/tools"), inRepo("tools")), "RESPONSIBILITY_ACTION_NOT_NAMED", a);
  });

  test("whoever may write to a repository may look at it first, and not at a server", () => {
    const w = under(yes("a", { actions: ["connector.write"], resources: { mcpServers: ["kb"] } }));
    assert.equal(said(w, asked("tool.connector", "github:acme/tools"), inRepo("tools")), "held");
    assert.equal(said(w, asked("tool.connector", "mcp:kb/search"), { in: "mcpServers", ids: ["kb"], to: [] }), "RESPONSIBILITY_ACTION_NOT_NAMED");
    assert.equal(said(w, asked("repository.read", "github:acme/tools"), inRepo("tools")), "RESPONSIBILITY_ACTION_NOT_NAMED");
  });

  test("everybody it writes to is named, or nobody is written to", () => {
    const w = under(yes("a", { actions: ["email.send"], resources: { mailboxes: ["c1"], recipients: ["lan@example.com"] } }));
    const mail = (...to: string[]): Located => ({ in: "mailboxes", ids: ["c1"], to });
    const send = asked("email.send", "email:c1/outbound/o1");
    assert.deepEqual([said(w, send, mail("lan@example.com")), said(w, send, mail("lan@example.com", "eve@example.com")), said(w, send, { ...mail("lan@example.com"), ids: ["c2"] })], ["held", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "RESPONSIBILITY_RESOURCE_NOT_NAMED"]);
  });

  test("outside the company only as far as its employee's own work may go, and only while that is switched on -- or a person had it done once", () => {
    const w = under(yes("a", { actions: ["connector.write"] }));
    const once = under(yes("o", { once: true, actions: ["connector.write"] }), null);
    const write = asked("connector.write", "github:acme/tools");
    const modes: [AutonomyMode | null, boolean][] = [["governed_external", true], ["governed_external", false], ["internal", true], ["recommend", true], ["observe", true], [null, true]];
    assert.deepEqual(modes.map(([set, on]) => said(w, write, inRepo("tools"), { set, on })), ["held", ...Array<string>(5).fill("AUTONOMY_MODE_INTERNAL")]);
    assert.deepEqual(modes.map(([set, on]) => said(once, write, inRepo("tools"), { set, on })), ["held", "held", ...Array<string>(4).fill("AUTONOMY_MODE_INTERNAL")]);
    // What stays inside goes on, whatever the switch says: what was begun is finished.
    assert.equal(said(under(yes("a")), asked("workspace.execute"), null, { set: null, on: false }), "held");
  });

  test("a narrower yes given since reaches what began before at once, and a wider one never does", () => {
    const before = yes("a", { endedAt: at(-1), actions: ["workspace.execute", "tool.connector"], resources: { repositories: ["tools", "web"] } });
    const now = yes("b", { digest: "d2", actions: ["tool.connector", "tool.web"], resources: { repositories: ["tools", "docs"] } });
    const w = under(before, now);
    const hub = asked("tool.connector", "github:acme/x");
    assert.deepEqual(
      [said(w, hub, inRepo("tools")), said(w, hub, inRepo("web")), said(w, hub, inRepo("docs")), said(w, asked("workspace.execute")), said(w, asked("tool.web"))],
      ["held", "RESPONSIBILITY_GRANT_CHANGED", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "RESPONSIBILITY_GRANT_CHANGED", "RESPONSIBILITY_ACTION_NOT_NAMED"],
    );
  });

  test("with no yes, or everything stopped, all it may still do is hand in what it has", () => {
    const ended = under(yes("a", { endedAt: at(-1), actions: ALL }), null);
    const stopped = under(yes("a", { actions: ALL }), undefined, true);
    for (const a of [...ALL, "agent.run.start"] as (ResponsibilityAction | "agent.run.start")[]) {
      assert.equal(said(ended, asked(a), inRepo("tools")), "RESPONSIBILITY_GRANT_ENDED", a);
      assert.equal(said(stopped, asked(a), inRepo("tools")), "AUTONOMY_STOPPED", a);
    }
    for (const w of [ended, stopped, under(null)]) assert.equal(said(w, asked("artifact.publish", "m1")), "held");
  });

  test("an attempt starting needs a yes and names nothing; a question to its AI reaches the AI's own provider, and nothing else", () => {
    const w = under(yes("a", { actions: [] }));
    assert.equal(said(w, asked("agent.run.start")), "held");
    assert.equal(said(w, asked("network.egress", "api.provider.example:443", {}, true)), "held");
    assert.equal(said(w, asked("network.egress", "api.provider.example:443")), "RESPONSIBILITY_ACTION_NOT_NAMED");
    assert.equal(said(w, asked("tool.connector", "github:acme/tools", {}, true), inRepo("tools")), "RESPONSIBILITY_ACTION_NOT_NAMED");
  });

  test("a part of it goes to whoever is in a department it names, and to nobody else", () => {
    const w = under(yes("a", { actions: ["workspace.execute", "work.delegate"], resources: { departments: ["operations"] } }));
    const give = asked("work.delegate", "tam");
    const of = (...ids: string[]): Located => ({ in: "departments", ids, to: [] });
    assert.deepEqual([said(w, give, of("operations")), said(w, give, of("engineering")), said(w, give, of())], ["held", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "RESPONSIBILITY_RESOURCE_NOT_NAMED"]);
    assert.equal(said(under(yes("a")), give, of("operations")), "RESPONSIBILITY_ACTION_NOT_NAMED");
    // ... and it is told how work goes there, and nowhere else.
    const know = asked("performance.read", "department:operations");
    assert.deepEqual([said(w, know, of("operations")), said(w, know, of("engineering")), said(under(yes("a")), know, of("operations"))], ["held", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "RESPONSIBILITY_ACTION_NOT_NAMED"]);
  });

  test("whoever checks what came of it reads under the same yes, and writes, sends and gives away nothing, whatever that names", () => {
    const w = under(yes("a", { actions: ALL, resources: { mailboxes: ["c1"], departments: ["ops"] } }));
    const check = (action: string, l: Located | null = null, of = w): string => said(of, { ...asked(action, action === "tool.connector" ? "github:acme/tools" : "x"), checking: true }, l);
    const reads: [string, Located | null][] = [["workspace.execute", null], ["tool.web", null], ["network.egress", null], ["repository.read", inRepo("tools")], ["tool.connector", inRepo("tools")], ["email.read", { in: "mailboxes", ids: ["c1"], to: [] }]];
    for (const [action, l] of reads) assert.equal(check(action, l), "held", action);
    for (const action of [...OUTSIDE_ACTIONS, "work.delegate", "performance.read"]) assert.equal(check(action, inRepo("tools")), "RESPONSIBILITY_ACTION_NOT_NAMED", action);
    assert.deepEqual(onlyReads(ALL), ALL.filter((a) => a !== "work.delegate" && !(OUTSIDE_ACTIONS as string[]).includes(a)));
    // What the work could write to, a check of it may look at.
    assert.equal(check("tool.connector", inRepo("tools"), under(yes("b", { actions: ["connector.write"] }))), "held");
    assert.equal(check("tool.connector", inRepo("other")), "RESPONSIBILITY_RESOURCE_NOT_NAMED");
  });

  test("what is offered to it is what every yes it is held to names; of one that holds no more, what that named", () => {
    const before = yes("a", { endedAt: at(-1), actions: ["workspace.execute", "work.delegate"], resources: { departments: ["operations", "sales"] } });
    const now = yes("b", { digest: "d2", actions: ["tool.web", "work.delegate"], resources: { departments: ["sales", "legal"] } });
    const named = (standing: Yes | null) => {
      const w = { ...under(before, standing), began: before };
      return [stillNamed(w, NOW, (y) => y.actions), stillNamed(w, NOW, (y) => y.scope.resources.departments)];
    };
    assert.deepEqual(named(now), [["work.delegate"], ["sales"]]);
    assert.deepEqual(named(null), [["workspace.execute", "work.delegate"], ["operations", "sales"]]);
  });

  test("the databases it may ask are the ones every yes it is held to names", () => {
    const [d1, d2] = [yes("a", { resources: { databases: ["sales", "stock"] } }), yes("b", { digest: "d2", resources: { databases: ["stock", "people"] } })];
    assert.deepEqual(databasesLet(under(d1), NOW), ["sales", "stock"]);
    assert.deepEqual(databasesLet(under({ ...d1, endedAt: at(-1) }, d2), NOW), ["stock"]);
    assert.deepEqual([under({ ...d1, endedAt: at(-1) }, null), under(null), under(d1, d1, true), under({ ...d1, expiresAt: at(-1) })].map((w) => databasesLet(w, NOW)), [[], [], [], []]);
  });
});
