import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { onlyPrints, speaksForAll } from "./command-line.js";

describe("whether the exit code of a command line is that of everything in it", () => {
  const all: string[] = [
    "npm test",
    "cd web && npm ci && npm test",
    "npm test > /tmp/log 2>&1",
    "npm test &> /tmp/log",
    "CI=1 npm test -- --grep 'a | b; c'",
    'grep -c "a || b" notes.md',
    "npm test \\\n  --workspace api",
    "npm test;",
    "npm test\n\n",
    "# the tests; all | of them\nnpm test",
    "set -e\nnpm ci\nnpm test",
    "set -euo pipefail; npm test | tail -n 20",
    "set -o errexit -o pipefail\nnpm test | tee log",
    "python3 - <<'EOF'\nprint('a | b'); print(2)\nEOF",
    "cat > /work/x.sh <<EOF && bash /work/x.sh\nset -e; a | b\nEOF",
    "psql <<-SQL\n\tselect 1;\n\tSQL",
    "set -e; for f in a b; do test -s $f; done",
    "test -f a.txt\n",
    "grep -q x <<< 'a | b'",
    "grep -q x <<< 'a' && npm test",
    ". .venv/bin/activate; pytest",
    "export CI=1\nnpm test",
    "export CI=1; set -eo pipefail\nnpm test | tee log\nnpm run lint",
  ];
  for (const line of all) it(`is: ${JSON.stringify(line)}`, () => assert.equal(speaksForAll(line), true));
  const last: string[] = [
    "npm test | tail -n 20",
    "npm test |& tee log",
    "npm test; echo done",
    "npm test\ntail log",
    "npm test || true",
    "npm test &",
    "npm test & wait",
    "set -e; npm test | tail",
    "set -e; npm test || true",
    "set -e; if npm test; then echo ok; fi",
    "set -e\nset +e\nnpm test\necho ok",
    "! npm test",
    "set -e; ! npm test",
    "python3 - <<'EOF'\nprint(1)\nEOF\necho ok",
    "grep -q x <<< 'a'\nnpm test\necho ok",
    "x=$((1<<2))\nnpm test\necho ok",
    "python3 - <<'EOF'\nprint(1)",
    "cd /work; npm test",
    "set -o pipefail; npm test | tail -n 20; echo ok",
    "set -o pipefail; set +o pipefail; set -e; npm test | tail",
    "",
    "   ",
    "# nothing",
  ];
  for (const line of last) it(`is not: ${JSON.stringify(line)}`, () => assert.equal(speaksForAll(line), false));
  it("is found in time that grows with the line and no faster", () => {
    const of = (n: number): number => {
      const line = `${"echo 'a' <<X ".repeat(n)}\n${"y\n".repeat(n)}`;
      const from = performance.now();
      speaksForAll(line);
      return performance.now() - from;
    };
    of(2_000);
    assert.ok(of(5_000) < 2_000);
  });
});

it("a line that only prints what it was told to shows nothing", () => {
  for (const line of ["echo 'all tests pass'", "true", ":", "cd /work && echo ok", "printf 'ok\\n'; exit 0", "sleep 1 && date"]) assert.equal(onlyPrints(line), true, line);
  for (const line of ["npm test", "echo start && npm test", "cd web && make", "test -s out.json", "A=1 node x.js"]) assert.equal(onlyPrints(line), false, line);
});
