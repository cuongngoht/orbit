import { describe, expect, test } from "vitest";
import { hrefOf, officeHref, parseRoute } from "./useHashRoute";

const EMP = "e1000000-0000-4000-8000-000000000001";
const MISSION = "a1000000-0000-4000-8000-000000000001";
const DEPT = "d1000000-0000-4000-8000-000000000001";

describe("the page's place, in the URL hash", () => {
  test("every office place survives a reload: the hash it is written as reads back as the same place", () => {
    for (const hash of [
      "#/office/today",
      "#/office/today?origin=github&source=50000000-0000-4000-8000-000000000001&kind=issue&state=In+Progress",
      "#/office/today?kind=pull_request&settings=connections",
      `#/office/today/item%3A${EMP}`,
      "#/office/today/briefing%3A2026-11-20",
      "#/office/today?kind=issue&settings=today",
      "#/office",
      "#/office/work",
      "#/office/inbox",
      "#/office/inbox?category=clarifications",
      "#/office/performance",
      "#/office/workforce",
      "#/office/workforce?department=d1&status=waiting&waitingFor=owner&view=list",
      "#/office/workforce?status=executing&settings=compute",
      "#/office/automation/schedules",
      "#/office/automation/templates",
      "#/office/automation/templates/7e000000-0000-4000-8000-000000000001",
      "#/office/automation/destinations",
      "#/office/automation/destinations/de000000-0000-4000-8000-000000000001",
      "#/office/automation/sources",
      "#/office/automation/sources/5e000000-0000-4000-8000-000000000001",
      "#/office/automation/rules",
      "#/office/automation/rules/7a000000-0000-4000-8000-000000000001",
      "#/office/automation/grants/9a000000-0000-4000-8000-000000000001",
      "#/office/automation/history",
      "#/office/automation/history?rule=r1&event=e1&state=pending",
      "#/office/automation/history/ec000000-0000-4000-8000-000000000001",
      "#/office/automation/history?state=skipped&settings=compute",
      `#/office/employee/${EMP}`,
      `#/office/employee/${EMP}/experience`,
      `#/office/employee/${EMP}/performance`,
      `#/office/employee/${EMP}/resources`,
      `#/office/mission/${MISSION}`,
      `#/office/mission/${MISSION}/handoffs`,
      "#/office/company",
      "#/office/company/access",
      "#/office/company/repositories",
      `#/office/department/${DEPT}`,
      `#/office/department/${DEPT}/access`,
      "#/office/work?settings=ai-connections",
      "#/office/work/closed",
      "#/office/work/reviews",
      "#/?settings=compute",
      "#/governance/policy/rev-2",
      "#/objectives",
      `#/objectives/${MISSION}`,
      `#/chat/${EMP}`,
      "#/ceo",
      `#/ceo/${MISSION}`,
      "#/ceo?settings=compute",
      `#/ceo?about=item%3A${EMP}`,
      "#/ceo?ask=afternoon",
      "#/ceo/desk",
      `#/ceo/desk/records/${MISSION}`,
      "#/ceo/desk/departments",
      "#/ceo/desk/missions",
      "#/ceo/desk/objectives",
      "#/ceo/desk/decisions?settings=compute",
      "#/",
    ])
      expect(hrefOf(parseRoute(hash))).toBe(hash);
  });

  test("Orbit Today: what is shown is in its address, one thing of it has its own, and a link carries no other page's filter", () => {
    expect(parseRoute("#/office/today?origin=orbit&kind=approval&waitingFor=owner").view).toEqual({ view: "office", page: "today", item: null, tab: null, params: { origin: "orbit", kind: "approval" } });
    expect(parseRoute(`#/office/today/orbit:decision:${EMP}`).view).toEqual({ view: "office", page: "today", item: `orbit:decision:${EMP}`, tab: null });
    expect(parseRoute("#/office/today/briefing:2026-11-20").view).toEqual({ view: "office", page: "today", item: "briefing:2026-11-20", tab: null });
    expect(officeHref("today", `item:${EMP}`)).toBe(`#/office/today/item%3A${EMP}`);
    expect(officeHref("today", null, null, { origin: "github", category: "notices" })).toBe("#/office/today?origin=github");
  });

  test("the schedules' 0.8.1 address opens Automation's schedules; a workforce link carries only its own filters", () => {
    expect(parseRoute("#/office/schedule").view).toEqual({ view: "office", page: "automation", item: "schedules", tab: null });
    expect(hrefOf(parseRoute("#/office/schedule"))).toBe("#/office/automation/schedules");
    expect(parseRoute("#/office/automation/nowhere").view).toEqual({ view: "office", page: "automation", item: "schedules", tab: null });
    // One template has its own address; the schedules have none of that kind.
    expect(parseRoute("#/office/automation/templates/t-1").view).toEqual({ view: "office", page: "automation", item: "templates", tab: "t-1" });
    expect(officeHref("automation", "templates", "t 1")).toBe("#/office/automation/templates/t%201");
    expect(parseRoute("#/office/automation/schedules/s-1").view).toEqual({ view: "office", page: "automation", item: "schedules", tab: null });
    expect(parseRoute("#/office/workforce?status=waiting&waitingFor=team&other=x").view).toEqual({ view: "office", page: "workforce", item: null, tab: null, params: { status: "waiting", waitingFor: "team" } });
    expect(officeHref("workforce", null, null, { department: "none", status: "available" })).toBe("#/office/workforce?department=none&status=available");
    // Needs me keeps only its category: a decision link from the Overview lands on that category after a reload.
    expect(parseRoute("#/office/inbox?category=notices&status=waiting").view).toEqual({ view: "office", page: "inbox", item: null, tab: null, params: { category: "notices" } });
    expect(officeHref("inbox", null, null, { category: "reviews" })).toBe("#/office/inbox?category=reviews");
  });

  test("each of Automation's pages has its own address; its records have one each; the history keeps only its own filters", () => {
    expect(parseRoute("#/office/automation").view).toEqual({ view: "office", page: "automation", item: "schedules", tab: null });
    expect(parseRoute("#/office/automation/rules/r-1").view).toEqual({ view: "office", page: "automation", item: "rules", tab: "r-1" });
    expect(officeHref("automation", "sources", "s 1")).toBe("#/office/automation/sources/s%201");
    // A destination has its own address too; its page keeps none of the history's filters.
    expect(parseRoute("#/office/automation/destinations/d-1?state=FAILED").view).toEqual({ view: "office", page: "automation", item: "destinations", tab: "d-1" });
    expect(officeHref("automation", "destinations", "d 1", { rule: "r1" })).toBe("#/office/automation/destinations/d%201");
    expect(parseRoute("#/office/automation/history?rule=r1&status=x&state=failed").view).toEqual({ view: "office", page: "automation", item: "history", tab: null, params: { rule: "r1", state: "failed" } });
    expect(officeHref("automation", "history", null, { event: "e1" })).toBe("#/office/automation/history?event=e1");
    // One execution's address names it alone; a page with no history keeps no filter.
    expect(parseRoute("#/office/automation/history/x-1?rule=r1").view).toEqual({ view: "office", page: "automation", item: "history", tab: "x-1" });
    expect(officeHref("automation", "history", "x-1", { rule: "r1" })).toBe("#/office/automation/history/x-1");
    expect(officeHref("automation", "rules", null, { rule: "r1" })).toBe("#/office/automation/rules");
  });

  test("Company settings has its sections; a section that does not exist is its first; a department without its id is the overview", () => {
    expect(parseRoute("#/office/company/repositories").view).toEqual({ view: "office", page: "company", item: "repositories", tab: null });
    expect(parseRoute("#/office/company/nowhere").view).toEqual({ view: "office", page: "company", item: null, tab: null });
    expect(hrefOf(parseRoute("#/office/company/nowhere"))).toBe("#/office/company");
    expect(officeHref("company", "access")).toBe("#/office/company/access");
    expect(parseRoute(`#/office/department/${DEPT}/access`).view).toEqual({ view: "office", page: "department", item: DEPT, tab: "access" });
    expect(officeHref("department", DEPT, "access")).toBe(`#/office/department/${DEPT}/access`);
    expect(parseRoute("#/office/department").view).toEqual({ view: "office", page: "overview", item: null, tab: null });
  });

  test("the work has its sections: the open work is the work's own address, and a section that does not exist is it", () => {
    expect(parseRoute("#/office/work/reviews").view).toEqual({ view: "office", page: "work", item: "reviews", tab: null });
    expect(parseRoute("#/office/work/closed").view).toEqual({ view: "office", page: "work", item: "closed", tab: null });
    expect(parseRoute("#/office/work/open").view).toEqual({ view: "office", page: "work", item: null, tab: null });
    expect(parseRoute("#/office/work/nowhere").view).toEqual({ view: "office", page: "work", item: null, tab: null });
    expect(officeHref("work", "reviews")).toBe("#/office/work/reviews");
    expect(officeHref("work", "open")).toBe("#/office/work");
    expect(officeHref("work")).toBe("#/office/work");
  });

  test("an office detail without its record, or a page that does not exist, is the overview", () => {
    expect(parseRoute("#/office/employee").view).toEqual({ view: "office", page: "overview", item: null, tab: null });
    expect(parseRoute("#/office/nowhere").view).toEqual({ view: "office", page: "overview", item: null, tab: null });
    expect(parseRoute("#/office/work/extra").view).toEqual({ view: "office", page: "work", item: null, tab: null });
  });

  test("the office's own links, and the two new sections of Settings", () => {
    expect(officeHref("employee", EMP, "resources")).toBe(`#/office/employee/${EMP}/resources`);
    expect(officeHref("inbox")).toBe("#/office/inbox");
    expect(parseRoute("#/office?settings=ai-connections").settings).toBe("ai-connections");
    expect(parseRoute("#/settings/compute").settings).toBe("compute");
  });

  test("CEO Chat: its home, and one conversation", () => {
    expect(parseRoute("#/ceo").view).toEqual({ view: "ceo", conversationId: null });
    expect(parseRoute(`#/ceo/${MISSION}`).view).toEqual({ view: "ceo", conversationId: MISSION });
    // A new one may begin about a thing of Orbit Today; one that is open says itself what it is about.
    expect(parseRoute(`#/ceo?about=item:${EMP}`).view).toEqual({ view: "ceo", conversationId: null, about: `item:${EMP}` });
    expect(parseRoute(`#/ceo/${MISSION}?about=item:${EMP}`).view).toEqual({ view: "ceo", conversationId: MISSION });
    // Or with a question of the day; a thing and a question at once is the thing.
    expect(parseRoute("#/ceo?ask=waiting").view).toEqual({ view: "ceo", conversationId: null, ask: "waiting" });
    expect(parseRoute(`#/ceo?about=item:${EMP}&ask=waiting`).view).toEqual({ view: "ceo", conversationId: null, about: `item:${EMP}` });
  });

  test("the CEO Desk: its pages, one record, and an unknown page is its records", () => {
    expect(parseRoute("#/ceo/desk").view).toEqual({ view: "desk", page: "records", item: null });
    expect(parseRoute("#/ceo/desk/records").view).toEqual({ view: "desk", page: "records", item: null });
    expect(hrefOf(parseRoute("#/ceo/desk/records"))).toBe("#/ceo/desk");
    expect(parseRoute(`#/ceo/desk/records/${MISSION}`).view).toEqual({ view: "desk", page: "records", item: MISSION });
    expect(parseRoute("#/ceo/desk/departments").view).toEqual({ view: "desk", page: "departments", item: null });
    // Only a record has an address of its own; a page that does not exist is the records.
    expect(parseRoute("#/ceo/desk/missions/x").view).toEqual({ view: "desk", page: "missions", item: null });
    expect(parseRoute("#/ceo/desk/nowhere").view).toEqual({ view: "desk", page: "records", item: null });
    expect(hrefOf({ view: { view: "desk", page: "records", item: "r 1" }, settings: null })).toBe("#/ceo/desk/records/r%201");
  });
});
