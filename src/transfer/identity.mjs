// IS THIS PACKAGE ABOUT THIS PROJECT? Pure: two identities in, one row of MATCHES out, and why.
//
// `here` and `there` are what src/project/identity.mjs answers -- each side's own words, only ever ones another machine
// would arrive at by itself. The rows are ordered, and the order is the policy:
//
//   one binding            a person declared the same id on both sides, or both are bound to one remote
//   one remote             the same `origin` now -- unless BOTH sides are bound to something else, and to different
//                          things: two ids somebody declared over one repository are two projects until a person says
//                          otherwise
//   one history            a fork shares it with its upstream, a renamed repository with its former self, and a
//                          template with everything made from it -- so it earns a question to a person, and no more
//   nothing to go by       no remote and no declared id on one side, or a shallow clone whose history was cut
//   otherwise              two projects
import { refused } from "./guard.mjs";
import { matchRow } from "./vocab.mjs";

const otherwise = (side) => Boolean(side.bound) && side.bound !== side.remote;

const sameHistory = (here, there) => (here.lineage ?? []).some((root) => (there.lineage ?? []).includes(root));

const unnamed = (side) => !side.bound && !side.remote;

const ROWS = [
  { match: "SAME", when: (here, there) => Boolean(here.bound) && here.bound === there.bound, because: () => "both checkouts are bound to one project" },
  { match: "SAME", when: (here, there) => Boolean(here.remote) && here.remote === there.remote && !(otherwise(here) && otherwise(there)), because: () => "both checkouts have the same remote" },
  { match: "RELATED", when: sameHistory, because: () => "they share their first commit, and are known by different identities — a fork, a template's copy, or a repository whose address changed on one side" },
  { match: "UNKNOWN", when: (here, there) => unnamed(here) || unnamed(there), because: (here) => `${unnamed(here) ? "this checkout" : "the checkout it came from"} has no remote and no declared project id, so nothing can tell` },
  { match: "UNKNOWN", when: (here, there) => !here.lineage || !there.lineage, because: (here) => `${here.lineage ? "the checkout it came from" : "this checkout"} is a shallow clone, so its history cannot tell a fork from a stranger` },
  { match: "DIFFERENT", when: () => true, because: () => "their remotes differ and they share no history" },
];

export const matchOf = (here, there) => ((row) => ({ ...matchRow(row.match), because: row.because(here, there) }))(ROWS.find((r) => r.when(here, there)));

// How a person names the project a package came from when they say it is this one: short, printable, and read off a
// preview of that very package -- which names the package itself when the project has nothing to be named by.
export const projectIdOf = (there, packageId) => `prj-${String(there.bound ?? there.remote ?? there.lineage?.[0] ?? packageId).replace(/^(repo|pkg)-/, "").slice(0, 12)}`;

// Both sides as a person is told of them. `here` is what the composition root found this command in:
// { name, key, identity, relationTo(commit) } -- the folder's name for its own reader, and never put in a package.
export const projectOf = (here) => ({ name: here.name, id: projectIdOf(here.identity, here.key), confirmed: !unnamed(here.identity), branch: here.identity.branch ?? null, commit: here.identity.commit ?? null });

// Who a package is about, and -- inside a checkout -- how that project and that commit stand to this one.
export const aboutOf = (here, doc) => ({ project: projectIdOf(doc.project, doc.packageId), branch: doc.project.branch ?? null, commit: doc.project.commit ?? null, match: here ? matchOf(here.identity, doc.project) : null, revision: here ? here.relationTo(doc.project.commit) : null });

// What may be imported, given the match and what was asked for. -> { person, reuse, allows(provider) } or null
//   mapped    the project's id a person typed after --map
//   reuse     whether playbooks were asked for by name for ANOTHER project
const CROSSINGS = [
  { when: (match) => match.allows === "all", person: false, reuse: false, allows: () => true },
  { when: (match, asked) => match.allows === "mapped" && asked.mapped === asked.project, person: true, reuse: false, allows: () => true },
  { when: (match, asked) => asked.reuse, person: false, reuse: true, allows: (provider) => provider.projectFree === true },
];

export const crossingOf = (match, asked) => CROSSINGS.find((c) => c.when(match, asked)) ?? null;

// What could come in at all, once whoever has to say so has said it: what a look at a package compares.
export const couldCross = (match, provider) => match.allows !== "reuse" || provider.projectFree === true;

// What to ask for so that something of it may come in at all, and who may ask. `says` is for a reader of a comparison.
const WAYS = {
  all: { flags: () => [], says: null, how: null },
  mapped: { flags: (project) => [`--map=${project}`], says: "nothing of it comes in until a person says that the two are one project", how: "If they are one project, only a person can say so. This shows what would come in then, and what that person runs" },
  reuse: { flags: () => ["--reuse-skills"], says: "nothing of that project comes in here; its playbooks may, once they are asked for", how: "What is known of one project never crosses to another. Its playbooks may, once they are asked for. This shows what would come in" },
};

export const wayIn = (match, project) => ((way) => ({ flags: way.flags(project), says: way.says, how: way.how }))(WAYS[match.allows]);

// `line(flags)` says the same request with more after it, or null when it cannot be said on one.
export function crossingRefusal(match, { project, line }) {
  const { flags, how } = wayIn(match, project);
  return refused(`PROJECT_${match.name}`, `this package is not about this project, as far as anything here can tell: ${match.because}. ${how}:\n  ${line(flags) ?? `the same command again, with ${flags.join(" ")}`}`);
}
