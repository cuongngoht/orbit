// A CEO'S AI IN THE UI TESTS (0.9.0, F6). What it answers is said by the flow or the seed that has it (`ctx.ceo.answer`), from
// what it was asked, as a CEO's model does: it speaks of a thing by the label this run gave it, and writes what Orbit reads
// in the blocks it is asked for. A thing it was not given is a mistake of the test, and is said to be one.
import assert from "node:assert/strict";

const block = (name, o) => `\`\`\`${name}\n${JSON.stringify(o)}\n\`\`\``;

// One section of what it was given.
const section = (prompt, tag) => new RegExp(`<${tag}-([0-9a-f]{16})>\\n([\\s\\S]*?)\\n</${tag}-\\1>`).exec(prompt)?.[2] ?? "";

// The label this run has for a thing of the owner's day, and for a department.
export function workIn(prompt, title) {
  const line = section(prompt, "today").split("\n").find((l) => /^W\d+: /.test(l) && l.includes(`: "${title}`));
  assert.ok(line !== undefined, `the CEO was given "${title}":\n${section(prompt, "today")}`);
  return line.slice(0, line.indexOf(":"));
}
export function departmentIn(prompt, name) {
  const label = new RegExp(`^(D\\d+): ${name};`, "m").exec(section(prompt, "departments"))?.[1];
  assert.ok(label !== undefined, `the CEO was given the department ${name}`);
  return label;
}

// What an answer is, which every answer ends with; and a plan of the day.
export const decision = (o = {}) => block("orbit-intent", { intent: "DIRECT_ANSWER", ...o });
export const dayPlan = (o) => block("orbit-day-plan", o);
