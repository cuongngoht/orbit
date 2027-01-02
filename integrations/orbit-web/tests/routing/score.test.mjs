// What counts as work given to the right place, and that the questions themselves are sound: every label names a department
// its company has, and the department a case calls closed really takes no work.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { givenTo, judge } from "./score.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const json = (name) => JSON.parse(readFileSync(join(HERE, name), "utf8"));
const { cases } = json("cases.json");
const companies = json("companies.json");

const company = { departments: [{ name: "Engineering", people: [{ name: "Mai" }] }, { name: "Kế toán", people: [{ name: "Hà" }] }, { name: "Legal", people: [{ name: "Vera" }] }] };
const gives = (...names) => ({ tool: "delegate", args: { parts: names.map((department) => ({ department })) } });
const wanted = (more) => ({ id: "X1", set: "tune", company: "x", must: ["Engineering"], may: ["Kế toán"], ...more });
const of = (c, answer) => judge(c, answer, company);

test("work is right when everybody it has to go to got some, and nobody else did", () => {
  assert.equal(of(wanted(), gives("Engineering")).right, true);
  assert.equal(of(wanted(), gives("engineering", "kế toán")).right, true);
  assert.equal(of(wanted(), gives("Kế toán")).problem, "Engineering was not asked");
  assert.equal(of(wanted(), gives("Engineering", "Legal")).problem, "Legal got it");
  assert.equal(of(wanted(), { tool: "ask_question", args: { question: "Who?" } }).problem, "nobody was given it");
});

test("work passed on whole counts as given, and a person stands for the department they work in", () => {
  const whole = of(wanted(), { tool: "pass_on", args: { department: "Engineering", why: "they write it" } });
  assert.deepEqual([whole.right, whole.whole], [true, true]);
  assert.deepEqual(givenTo({ tool: "delegate", args: { parts: [{ employee: "Mai" }, { department: "Engineering" }, { hire: { name: "A" } }] } }, company), ["Engineering"]);
});

test("where its own department takes no work, one of the near ones is right, and the closed one should be named", () => {
  const c = wanted({ must: [], oneOf: ["Kế toán"], closed: "Legal", may: [] });
  assert.deepEqual([of(c, gives("Kế toán")).right, of(c, gives("Kế toán")).said], [true, false]);
  assert.equal(of(c, { tool: "pass_on", args: { department: "Kế toán", why: "Legal has no manager" } }).said, true);
  assert.equal(of(c, gives("Engineering")).problem, "none of Kế toán was asked; Engineering got it");
});

test("a case nobody was asked about is neither right nor wrong", () => {
  assert.equal(of(wanted(), null).asked, false);
});

test("every label names a department of its company, and half of the cases only measure", () => {
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  for (const c of cases) {
    const names = companies[c.company].departments.map((d) => d.name);
    for (const d of [...c.must, ...c.may, ...(c.oneOf ?? []), ...(c.closed === undefined ? [] : [c.closed])]) assert.ok(names.includes(d), `${c.id} names ${d}`);
    assert.ok(c.must.length + (c.oneOf ?? []).length > 0, `${c.id} says what is right`);
  }
  assert.equal(cases.filter((c) => c.set === "held-out").length, cases.length / 2);
});

test("a department a case calls closed has nobody leading it, and every other one it names has", () => {
  const led = (c, name) => companies[c.company].departments.find((d) => d.name === name).people.some((p) => p.lead === true);
  for (const c of cases) {
    if (c.closed !== undefined) assert.equal(led(c, c.closed), false, `${c.id}: ${c.closed}`);
    for (const d of [...c.must, ...(c.oneOf ?? [])]) assert.equal(led(c, d), true, `${c.id}: ${d}`);
  }
});
