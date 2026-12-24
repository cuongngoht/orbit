// Whether a package is about THIS project (src/project/identity.mjs, src/transfer/identity.mjs), over real clones: a
// branch, a commit, a machine and a folder change nothing; a remote and a declared id decide; a shared history only
// earns a question to a person; and what is true on one disk is never offered as an identity at all.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { projectIdentity, revisionRelation } from "../src/project/identity.mjs";
import { offline, repositoryPaths } from "../src/project/repository.mjs";
import { machineContext } from "../src/store/context.mjs";
import { crossingOf, crossingRefusal, matchOf, projectIdOf } from "../src/transfer/identity.mjs";
import { MATCHES } from "../src/transfer/vocab.mjs";
import { committed, machineAt, repositoryAt, roomOf, twoMachines, written } from "./fakes/two-machines.mjs";
import { rmSync } from "node:fs";

const rooms = [];
after(() => rooms.forEach((r) => rmSync(r, { recursive: true, force: true })));
const pair = (opts) => ((m) => (rooms.push(m.room), m))(twoMachines(undefined, opts));

const pathsOf = (m, projectId = null) => repositoryPaths(m.checkout, m.env, projectId);
const identityOf = (m, projectId) => projectIdentity(pathsOf(m, projectId));
const bind = (m, projectId) => machineContext({ project: pathsOf(m, projectId), config: {} }, m.env).prepare();
const match = (a, b) => matchOf(identityOf(b), identityOf(a)).name;

test("two clones of one remote are one project, whatever their users, homes and folders are called", () => {
  const { a, b } = pair();
  assert.notEqual(pathsOf(a).root, pathsOf(b).root);
  assert.equal(match(a, b), "SAME");
  assert.deepEqual(identityOf(a), identityOf(b), "nothing in the identity is either machine's own");
});

test("27, 28: another branch and another commit are the same project, and how the two commits stand is said", () => {
  const { a, b } = pair();
  const read = a.git("rev-parse", "HEAD");
  b.git("checkout", "-q", "-b", "feature/đơn-hàng");
  written(b.checkout, { "src/new.mjs": "export const x = 1;\n" });
  committed(b.checkout);
  assert.equal(match(a, b), "SAME");
  assert.equal(identityOf(b).branch, "feature/đơn-hàng");
  assert.equal(revisionRelation(b.checkout, read), "ahead");
  assert.equal(revisionRelation(a.checkout, read), "same");
  assert.equal(revisionRelation(a.checkout, b.git("rev-parse", "HEAD")), "unknown", "a commit this clone never fetched");
  committed(a.checkout);
  b.git("fetch", "-q", a.checkout, "HEAD");
  assert.equal(revisionRelation(b.checkout, a.git("rev-parse", "HEAD")), "diverged");
  assert.equal(revisionRelation(a.checkout, read), "ahead");
});

test("a commit out of a package reaches git only as plain hex, so it can never be an option", () => {
  const asked = [];
  const git = (root, args) => (asked.push(args), "");
  for (const word of ["--upload-pack=x", "HEAD", "", null, "abc", "g".repeat(40)]) assert.equal(revisionRelation("/r", word, git), "unknown");
  assert.deepEqual(asked, []);
});

test("26: a repository with another history and another remote is a different project, and is refused whole", () => {
  const { a } = pair();
  const room = roomOf();
  rooms.push(room);
  const stranger = machineAt(room, { user: "carol", at: "other", upstream: repositoryAt(join(room, "up"), { "README.md": "another\n" }, "another first commit"), remote: "https://git.example.test/team/other.git" });
  const found = matchOf(identityOf(stranger), identityOf(a));
  assert.equal(found.name, "DIFFERENT");
  assert.equal(crossingOf(found, { project: "prj-a", mapped: "prj-a", reuse: false }), null, "not even a person's mapping crosses it");
  const refusal = crossingRefusal(found, { project: "prj-a", line: (flags) => `import it ${flags.join(" ")}` });
  assert.match(refusal.message, /never crosses to another[^]*import it --reuse-skills$/, "it says what may, and how");
  assert.equal(refusal.code, "PROJECT_DIFFERENT");
});

test("a fork shares its first commit and not its remote: a person says whether it is the same project", () => {
  const { a, b } = pair({ b: { remote: "https://git.example.test/somebody/product.git" } });
  const found = matchOf(identityOf(b), identityOf(a));
  const project = projectIdOf(identityOf(a), "pkg-0");
  assert.equal(found.name, "RELATED");
  assert.equal(crossingOf(found, { project, mapped: undefined }), null);
  assert.equal(crossingOf(found, { project, mapped: "prj-something0" }), null, "another project's id maps nothing");
  assert.equal(crossingOf(found, { project, mapped: project }).person, true, "and it is a person's to say");
});

test("a remote renamed after the checkout was bound is still the same project to a fresh clone of the new address", () => {
  const { a, b } = pair();
  bind(a);
  const moved = "https://git.example.test/new-team/product.git";
  a.git("remote", "set-url", "origin", moved);
  b.git("remote", "set-url", "origin", moved);
  assert.notEqual(identityOf(a).bound, identityOf(a).remote, "the store keeps the key it was bound under");
  assert.equal(match(a, b), "SAME");
  b.git("remote", "set-url", "origin", "https://git.example.test/third/product.git");
  assert.equal(match(a, b), "RELATED", "known by two different addresses, it is asked about");
});

test("one declared id on both machines is one project with no remote at all; two ids over one remote are two", () => {
  const { a, b } = pair({ remote: null });
  bind(a, "acme-orders");
  bind(b, "acme-orders");
  assert.equal(match(a, b), "SAME");
  const other = pair();
  bind(other.a, "acme-orders");
  bind(other.b, "acme-billing");
  assert.equal(match(other.a, other.b), "RELATED", "the same remote does not overrule two people");
  const half = pair();
  bind(half.a, "acme-orders");
  assert.equal(match(half.a, half.b), "SAME", "and one id over a shared remote contradicts nothing");
});

test("without a remote or an id, a checkout has no identity another machine could know — and offers no path as one", () => {
  const { a, b } = pair({ remote: null });
  const identity = identityOf(a);
  assert.equal(identity.bound, null);
  assert.equal(identity.remote, null);
  assert.equal(match(a, b), "RELATED", "their history still relates them");
  const folder = pair({ a: { remote: "../elsewhere" } });
  assert.equal(identityOf(folder.a).remote, null, "a remote that is a folder is one disk's");
  const cut = pair({ remote: null, b: { clone: ["--depth", "1"], remote: null } });
  assert.equal(identityOf(cut.b).lineage, null);
  assert.deepEqual([match(cut.a, cut.b), match(cut.b, cut.a)], ["UNKNOWN", "UNKNOWN"]);
});

test("a shallow clone under another remote is unknown, never declared a stranger", () => {
  const { a, b } = pair({ b: { clone: ["--depth", "1"], remote: "https://git.example.test/fork/product.git" } });
  assert.deepEqual([match(a, b), match(b, a)], ["UNKNOWN", "UNKNOWN"], "whichever of the two it came from");
  const why = (here, there) => matchOf(identityOf(here), identityOf(there)).because.split(" is a shallow clone")[0];
  assert.deepEqual([why(b, a), why(a, b)], ["this checkout", "the checkout it came from"]);
});

test("a project nothing names is still named to a person by the package it came in", () => {
  assert.equal(projectIdOf({}, "pkg-0123456789ab"), "prj-0123456789ab");
  assert.match(projectIdOf(identityOf(pair().a), "pkg-0123456789ab"), /^prj-[0-9a-f]{12}$/);
});

test("every match says what it allows, and only another project's playbooks may be asked for by name", () => {
  const playbooks = { projectFree: true };
  const facts = { projectFree: false };
  const asked = { project: "prj-1", reuse: true };
  for (const m of MATCHES.filter((x) => x.name !== "SAME")) {
    assert.equal(crossingOf(m, asked).allows(playbooks), true, m.name);
    assert.equal(crossingOf(m, asked).allows(facts), false, `${m.name}: facts never ride along`);
  }
});

test("41: git is handed over with every way to a network taken from it, and the rest of its environment as it was", () => {
  const given = offline({ PATH: process.env.PATH, HOME: "/home/somebody", GIT_ALLOW_PROTOCOL: "https" });
  const has = JSON.parse(given(process.execPath, ["-p", "JSON.stringify(process.env)"], { encoding: "utf8" }));
  assert.deepEqual([has.HOME, has.GIT_ALLOW_PROTOCOL, has.GIT_NO_LAZY_FETCH], ["/home/somebody", "none", "1"]);
});
