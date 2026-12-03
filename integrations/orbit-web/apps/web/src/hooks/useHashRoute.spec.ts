import { describe, expect, test } from "vitest";
import { hrefOf, officeHref, parseRoute } from "./useHashRoute";

const EMP = "e1000000-0000-4000-8000-000000000001";
const MISSION = "a1000000-0000-4000-8000-000000000001";

describe("the page's place, in the URL hash", () => {
  test("every office place survives a reload: the hash it is written as reads back as the same place", () => {
    for (const hash of [
      "#/office",
      "#/office/work",
      "#/office/inbox",
      "#/office/inbox?category=clarifications",
      "#/office/workforce",
      "#/office/workforce?department=d1&status=waiting&waitingFor=owner&view=list",
      "#/office/workforce?status=executing&settings=compute",
      "#/office/automation/schedules",
      "#/office/automation/templates",
      "#/office/automation/templates/7e000000-0000-4000-8000-000000000001",
      `#/office/employee/${EMP}`,
      `#/office/employee/${EMP}/resources`,
      `#/office/mission/${MISSION}`,
      `#/office/mission/${MISSION}/handoffs`,
      "#/office/work?settings=ai-connections",
      "#/?settings=compute",
      "#/governance/policy/rev-2",
      `#/chat/${EMP}`,
      "#/ceo",
      `#/ceo/${MISSION}`,
      "#/ceo?settings=compute",
      "#/",
    ])
      expect(hrefOf(parseRoute(hash))).toBe(hash);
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
  });
});
