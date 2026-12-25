import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RECORD_LIMITS } from "@orbit-web/contracts";
import { cleanText, excerptOf, readerOf, recordsOfAcceptance, seriesKeyOf, titleOf, type AcceptanceFacts } from "./records.js";

const DEPT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const producer = (departmentId: string | null, managesDepartmentId: string | null = null): AcceptanceFacts["producer"] => ({ employeeId: "e-producer", departmentId, managesDepartmentId });

describe("which acceptance makes which records", () => {
  test("the owner accepting a final result: a company record -- and a department one when its producer has a department", () => {
    assert.deepEqual(recordsOfAcceptance({ final: true, producer: producer(null), lead: null }), [{ scope: "company", departmentId: null, acceptedByKind: "owner", acceptedByEmployeeId: null }]);
    assert.deepEqual(recordsOfAcceptance({ final: true, producer: producer(DEPT), lead: null }), [
      { scope: "company", departmentId: null, acceptedByKind: "owner", acceptedByEmployeeId: null },
      { scope: "department", departmentId: DEPT, acceptedByKind: "owner", acceptedByEmployeeId: null },
    ]);
  });

  test("a department's manager accepting a part one of its members handed in: a record of that department", () => {
    const r = recordsOfAcceptance({ final: false, producer: producer(DEPT), lead: { employeeId: "e-manager", isCeo: false, managesDepartmentId: DEPT } });
    assert.deepEqual(r, [{ scope: "department", departmentId: DEPT, acceptedByKind: "manager", acceptedByEmployeeId: "e-manager" }]);
  });

  test("the CEO accepting what a department's manager integrated: a record of the department it manages", () => {
    const r = recordsOfAcceptance({ final: false, producer: producer(DEPT, DEPT), lead: { employeeId: "e-ceo", isCeo: true, managesDepartmentId: null } });
    assert.deepEqual(r, [{ scope: "department", departmentId: DEPT, acceptedByKind: "ceo", acceptedByEmployeeId: "e-ceo" }]);
  });

  test("any other acceptance is intermediate work: no record", () => {
    // An employee leading its assistant.
    assert.deepEqual(recordsOfAcceptance({ final: false, producer: producer(DEPT), lead: { employeeId: "e-lead", isCeo: false, managesDepartmentId: null } }), []);
    // A manager accepting a member of another department.
    assert.deepEqual(recordsOfAcceptance({ final: false, producer: producer(OTHER), lead: { employeeId: "e-manager", isCeo: false, managesDepartmentId: DEPT } }), []);
    // The CEO accepting a part from someone who manages nothing.
    assert.deepEqual(recordsOfAcceptance({ final: false, producer: producer(DEPT), lead: { employeeId: "e-ceo", isCeo: true, managesDepartmentId: null } }), []);
    // A producer in no department.
    assert.deepEqual(recordsOfAcceptance({ final: false, producer: producer(null), lead: { employeeId: "e-manager", isCeo: false, managesDepartmentId: DEPT } }), []);
    // A part nobody leads.
    assert.deepEqual(recordsOfAcceptance({ final: false, producer: producer(DEPT), lead: null }), []);
  });
});

describe("what a record is called, its series and its text", () => {
  test("the series: a template's, else a schedule's, else the mission's -- a part's key within it", () => {
    assert.equal(seriesKeyOf({ missionId: "m", templateId: "t", scheduleId: "s", unitKey: null }), "template:t");
    assert.equal(seriesKeyOf({ missionId: "m", templateId: null, scheduleId: "s", unitKey: null }), "schedule:s");
    assert.equal(seriesKeyOf({ missionId: "m", templateId: null, scheduleId: null, unitKey: "draft" }), "mission:m:unit:draft");
  });

  test("a title is one bounded line", () => {
    assert.equal(titleOf("Q3\nreport\t ", null), "Q3 report");
    assert.equal(titleOf("Q3 report", "draft"), "Q3 report — draft");
    assert.equal(titleOf("   ", null), "Accepted work");
    assert.equal(titleOf("x".repeat(500), null).length, RECORD_LIMITS.title);
  });

  test("the excerpt keeps each file's text bounded, line breaks but no control characters", () => {
    assert.equal(cleanText("a\r\nb\u0000c\n\n\n\nd", 100), "a\nbc\n\nd");
    const e = excerptOf([
      { name: "a.md", text: "x".repeat(5000) },
      { name: "empty.txt", text: "  " },
      { name: "b.txt", text: "hello" },
    ]);
    assert.ok(e !== null);
    assert.ok(e.startsWith(`# a.md\n${"x".repeat(RECORD_LIMITS.excerptPerFile)}`));
    assert.ok(e.endsWith("# b.txt\nhello"));
    assert.equal(excerptOf([{ name: "img.png", text: "" }]), null);
    const big = excerptOf(Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.txt`, text: "y".repeat(3000) })));
    assert.ok(big !== null && big.length <= RECORD_LIMITS.excerpt);
  });

  test("which files keep text: by media type, else by name", () => {
    assert.equal(readerOf("text/markdown", "x"), "markdown");
    assert.equal(readerOf("application/octet-stream", "notes.md"), "markdown");
    assert.equal(readerOf("text/csv; charset=utf-8", "x"), "text");
    assert.equal(readerOf("application/json", "x"), "text");
    assert.equal(readerOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "x"), "docx");
    assert.equal(readerOf("application/pdf", "x"), "pdf");
    assert.equal(readerOf("image/png", "chart.png"), null);
  });
});
