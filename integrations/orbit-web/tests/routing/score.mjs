#!/usr/bin/env node
// HOW OFTEN WORK WENT TO THE RIGHT PLACE (0.9.1). Of each case one answer, <folder>/<case>.json: the tool a CEO would call and
// what they would give it, {"tool": "delegate", "args": {"parts": [...]}}. What is right was written down before anybody was
// asked (cases.json). Nothing here judges words: it compares names of departments; a person's name stands for where they work.
//
//   node tests/routing/score.mjs <folder with answers> [<another folder> …] [--json]
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const json = (name) => JSON.parse(readFileSync(join(HERE, name), "utf8"));
const same = (a, b) => a.trim().toLocaleLowerCase("vi") === b.trim().toLocaleLowerCase("vi");
const within = (list, name) => list.some((x) => same(x, name));

const departmentOf = (company, named) => company.departments.find((d) => same(d.name, named) || d.people.some((p) => same(p.name, named)))?.name ?? named;

// The departments an answer gives work to: by delegating parts, or by passing the whole of it on.
export function givenTo(answer, company) {
  if (answer === null || typeof answer !== "object") return [];
  const args = answer.args ?? {};
  const named = answer.tool === "delegate" ? (Array.isArray(args.parts) ? args.parts.map((p) => p?.department ?? p?.employee) : []) : [args.department];
  return [...new Set(named.filter((x) => typeof x === "string" && x.trim() !== "").map((x) => departmentOf(company, x)))];
}

// What came of one case: `right`, or what is wrong with it. `said`: of work whose own department takes none, whether the answer
// names that department, so that somebody hears of it.
export function judge(c, answer, company) {
  const given = givenTo(answer, company);
  const oneOf = c.oneOf ?? [];
  const problems = [
    ...c.must.filter((d) => !within(given, d)).map((d) => `${d} was not asked`),
    ...(oneOf.length > 0 && !given.some((g) => within(oneOf, g)) ? [`none of ${oneOf.join(", ")} was asked`] : []),
    ...given.filter((g) => !within([...c.must, ...oneOf, ...c.may], g)).map((g) => `${g} got it`),
  ];
  return {
    id: c.id,
    set: c.set,
    company: c.company,
    asked: answer !== null,
    given,
    right: given.length > 0 && problems.length === 0,
    problem: given.length === 0 ? "nobody was given it" : problems.join("; "),
    whole: answer?.tool === "pass_on",
    ...(c.closed === undefined ? {} : { said: JSON.stringify(answer?.args ?? {}).includes(c.closed) }),
  };
}

const read = (folder, id) => {
  const at = join(folder, `${id}.json`);
  return existsSync(at) ? JSON.parse(readFileSync(at, "utf8")) : null;
};

export function scored(cases, companies, folder) {
  const all = cases.map((c) => judge(c, read(folder, c.id), companies[c.company]));
  const results = all.filter((r) => r.asked);
  const count = (which) => ({ right: results.filter((r) => which(r) && r.right).length, of: results.filter(which).length });
  return {
    name: basename(folder),
    all: count(() => true),
    tune: count((r) => r.set === "tune"),
    heldOut: count((r) => r.set === "held-out"),
    byCompany: Object.keys(companies).map((id) => ({ id, ...count((r) => r.company === id) })).filter((x) => x.of > 0),
    notAsked: all.length - results.length,
    results,
  };
}

const ofIt = (n) => `${n.right} of ${n.of}`;

function written(s) {
  const closed = s.results.filter((r) => r.said !== undefined);
  return [
    `${s.name}: ${ofIt(s.all)} right (tuned on: ${ofIt(s.tune)}; held out: ${ofIt(s.heldOut)})${s.notAsked === 0 ? "" : `, ${s.notAsked} not asked`}`,
    `  ${s.byCompany.map((x) => `${x.id} ${ofIt(x)}`).join(", ")}`,
    ...(closed.length === 0 ? [] : [`  the department that takes no work was named in ${closed.filter((r) => r.said).length} of ${closed.length}`]),
    ...s.results.filter((r) => !r.right).map((r) => `  ${r.id} (${r.set}): ${r.problem}`),
    "",
  ].join("\n");
}

function main(argv) {
  const scores = argv.filter((a) => !a.startsWith("--")).map((f) => scored(json("cases.json").cases, json("companies.json"), resolve(f)));
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(scores, null, 2)}\n` : scores.map(written).join(""));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
