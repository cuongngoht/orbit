// WHAT A COMMAND WAS ASKED FOR, read one way (0.7.0, ADR 0066): a word nobody knows is refused and never ignored, the same
// request is one request however it was typed, and what is said again is only ever a line a shell reads as it is meant.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMAND_NAMES } from "../src/transfer/index.mjs";
import { requestOf, TAKES, typedAs } from "../src/transfer/request.mjs";
import { STRATEGY_NAMES, TRANSFER } from "../src/transfer/vocab.mjs";

const STOPPED = "trf-0123456789ab";

const refusal = (command, ...args) => {
  try { return void requestOf(command, args); }
  catch (e) { return { code: e.code, says: e.message, exit: e.exitCode ?? e.code }; }
};

test("every command reads its own row, and there is a row for each", () => {
  assert.deepEqual(Object.keys(TAKES), COMMAND_NAMES);
  for (const [command, row] of Object.entries(TAKES)) {
    const args = row.word ? ["./a.orbit"] : [];
    assert.doesNotThrow(() => requestOf(command, [...args, "--json"]), `${command} says its answer whole when it is asked to`);
    assert.match(refusal(command, ...args, "--dryrun").says, new RegExp(`${command} does not take --dryrun`), "a flag nobody knows is never quietly nothing");
    assert.match(refusal(command, ...args, "another").says, /does not know what to do with "another"/);
    if (row.word) assert.match(refusal(command).says, new RegExp(`${command} needs `));
  }
});

test("what is wrong with a request is said once, before anything is read, and says where to look", () => {
  const wrong = [
    [["import", "a.orbit", "--apply", "--apply"], /--apply is there twice/],
    [["import", "a.orbit", "--only"], /--only needs a value, as in --only=architecture,knowledge/],
    [["import", "a.orbit", "--only=, ,"], /--only needs a value/],
    [["import", "a.orbit", "--plan="], /--plan needs a value/],
    [["import", "a.orbit", "--apply=yes"], /--apply takes no value/],
    [["import", "a.orbit", "--apply", "--dry-run"], /--apply and --dry-run ask for two different things/],
    [["export", "--all", "--only=gaps"], /--all and --only ask for two different things/],
    [["export", "--all", "--skill=a-b"], /--all and --skill ask for two different things/],
    [["export", "--all", "--provides=a.b"], /--all and --provides ask for two different things/],
    [["import", "a.orbit", "--strategy=theirs"], new RegExp(`no such strategy — one of ${STRATEGY_NAMES.join(", ")}`)],
    [["inspect", "a.orbit", "--apply"], /inspect does not take --apply/],
    [["history", "--only=skills"], /history does not take --only/],
    [["export", "--all", "--except"], /--except needs a value, as in --except=k-0123456789ab/],
    [["import", "a.orbit", "--except=k-0123456789ab"], /import does not take --except/],
  ];
  for (const [[command, ...args], says] of wrong) {
    const found = refusal(command, ...args);
    assert.equal(found.code, "USAGE", args.join(" "));
    assert.match(found.says, says);
    assert.match(found.says, new RegExp(`\`${TRANSFER}\` alone says what every command takes$`));
  }
});

test("one request is one request, in whatever order it was typed", () => {
  const asked = (...args) => requestOf("import", ["a.orbit", ...args]).asked;
  assert.deepEqual(asked("--only=knowledge,gaps"), asked("--only=gaps, knowledge,gaps"));
  assert.deepEqual(asked("--skill=b,a", "--only=gaps"), asked("--only=gaps", "--skill=a,b"));
  assert.deepEqual(asked(), {}, "and what was not said is not there");
  assert.deepEqual(requestOf("export", ["--all"]).asked, {}, "`--all` is what nothing else says");
  assert.deepEqual(requestOf("export", ["--all", "--except=k-2, k-1,k-2"]).asked, { except: ["k-1", "k-2"] });
});

test("naming a playbook asks for the playbooks, whatever else is asked for beside them", () => {
  const asked = (...args) => requestOf("export", args).asked;
  assert.deepEqual(asked("--skill=pricing-review"), { only: ["skills"], skills: ["pricing-review"] });
  assert.deepEqual(asked("--provides=report.generate"), { only: ["skills"], provides: ["report.generate"] });
  assert.deepEqual(asked("--only=knowledge", "--skill=pricing-review", "--with-dependencies"), { only: ["knowledge", "skills"], skills: ["pricing-review"], dependencies: true });
});

test("an import that stopped goes on as it was planned: there is nothing left to choose about it", () => {
  assert.equal(requestOf("import", [STOPPED, "--apply"]).apply, true);
  for (const flag of ["--only=gaps", "--strategy=merge", "--plan=pln-0123456789ab", "--map=prj-1", "--human", "--reuse-skills"]) assert.match(refusal("import", STOPPED, flag).says, /import does not take/, flag);
});

test("a request said again keeps what it asked for and drops what belonged to one run of it", () => {
  const r = requestOf("import", ["my package.orbit", "--only=gaps", "--strategy=merge", "--plan=pln-0123456789ab", "--dry-run", "--json"]);
  assert.deepEqual(r.again("--apply"), { run: `${TRANSFER} import "my package.orbit" --only=gaps --strategy=merge --apply` });
  assert.deepEqual(requestOf("inspect", ["../gói-tri-thức.orbit"]).instead("import"), { run: `${TRANSFER} import ../gói-tri-thức.orbit` });
});

// Held against dash, bash, zsh and PowerShell when it was written: a bare word is one word to all four, and between double
// quotes nothing in the second list means anything to any of them.
test("a word is printed bare only where no shell sees more in it, and in quotes where quotes settle it", () => {
  const said = (word) => requestOf("inspect", [word]).again().run.slice(`${TRANSFER} inspect `.length);
  for (const word of ["project.orbit", "../gói-tri-thức.orbit", "/in/project.orbit", "C:/in/project.orbit", "a@b.orbit", "a=b.orbit", "a,b.orbit", "_.orbit"]) assert.equal(said(word), word);
  for (const word of ["C:\\Users\\bob\\project.orbit", ".\\project.orbit", "C:\\Users\\Bob Smith\\project.orbit", "my package.orbit", "a (1).orbit", "~/project.orbit", "~bob/project.orbit", "a=~/b.orbit", "=ls", "@x.orbit", "-x.orbit", "a,,b.orbit", "a,"]) assert.equal(said(word), `"${word}"`);
  assert.equal(requestOf("export", ["--only=knowledge,gaps", "--output=C:\\out"]).again("--apply").run, `${TRANSFER} export --only=knowledge,gaps "--output=C:\\out" --apply`);
});

test("a word a shell would read as more than a word is never printed inside a command", () => {
  for (const name of ["$(touch owned).orbit", "a;b.orbit", "a`b`.orbit", 'a"b.orbit', "a'b.orbit", "a|b.orbit", "a&b.orbit", "a>b.orbit", "a\nb.orbit", "a$HOME.orbit", "a!b.orbit", "a%PATH%.orbit", "folder\\", "folder with space\\", "\\\\server\\share\\project.orbit", "*.orbit", "a\u202eb.orbit"]) {
    const r = requestOf("inspect", [name]);
    assert.deepEqual([r.again().run, r.instead("import").run], [null, null], JSON.stringify(name));
  }
});

test("where no line can be printed, what to type is said in words, and there is always one of the two", () => {
  const r = requestOf("inspect", ["Pat O'Brien.orbit"]);
  const words = [r.again(), r.again("--apply", "--human"), r.instead("import"), r.instead("import", "--map=prj-1", "--human")].map(typedAs);
  assert.deepEqual(words, ["the same command again", "the same command again, with --apply --human", "the same command again, with `import` in the place of `inspect`", "the same command again, with `import` in the place of `inspect`, and --map=prj-1 --human"]);
  assert.equal(typedAs(requestOf("inspect", ["a.orbit"]).again("--apply")), `${TRANSFER} inspect a.orbit --apply`);
});

test("what was typed is quoted in a refusal as one short line, whatever it was", () => {
  const says = refusal("import", "a.orbit", `--${"x".repeat(500)}\u001b[31m\nnode evil.mjs`).says;
  assert.ok(says.length < 240, `${says.length} characters`);
  assert.doesNotMatch(says, /[\u001b\n]/);
  assert.doesNotMatch(refusal("history", "\u001b]0;title\u0007two\nlines").says, /[\u0000-\u001f]/);
});
