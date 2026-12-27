// PURE SANDBOX VERIFICATION CHECK HYGIENE, DIFF SCANNING & RUNNER OUTPUT PARSING (Factory domain; ADR 0065 §14):
// Zero Node/framework imports (enforced by boundaries.spec.ts).
// Guarantees:
// - Every code candidate verification runs at least 1 build/typecheck check AND at least 1 real automated test check.
// - Rejects shell-bypass / no-op commands (`|| true`, `; true`, `exit 0`, `echo `, background `&`, subshell escapes).
// - Rejects newly introduced skipped/disabled tests (`.skip(`, `xit(`, `xdescribe(`, `it.todo(`, `{ skip: true }`) in diffs.
// - Parses structured test counts across node:test, jest, vitest, playwright, pytest, go test, cargo test, dotnet test
//   and fails closed if a test check ran zero tests or had any failures/skips.

export const VERIFICATION_CHECK_KINDS = [
  "build",
  "typecheck",
  "lint",
  "unit_test",
  "integration_test",
  "contract_test",
  "ui_test",
  "e2e_test",
] as const;

export type VerificationCheckKind = (typeof VERIFICATION_CHECK_KINDS)[number];

export const TEST_CHECK_KINDS: ReadonlySet<VerificationCheckKind> = new Set([
  "unit_test",
  "integration_test",
  "contract_test",
  "ui_test",
  "e2e_test",
]);

export const STATIC_CHECK_KINDS: ReadonlySet<VerificationCheckKind> = new Set([
  "build",
  "typecheck",
  "lint",
]);

export interface VerificationCheckInput {
  readonly name: string;
  readonly kind: VerificationCheckKind;
  readonly cwd: string;
  readonly command: string;
  readonly timeoutSeconds: number;
}

export interface ParsedTestCounts {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly detected: boolean;
  readonly runner: string;
}

const CHECK_NAME = /^[A-Za-z0-9._:/ -]{2,80}$/;
const SAFE_SUBDIR = /^(?:\.|[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/;
// eslint-disable-next-line no-control-regex -- reject NUL and control characters
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

// Shell tricks that would turn a failing check into exit 0 or run a no-op command pretending to pass.
const BYPASS_PATTERNS: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /\|\|\s*(?:true|:|exit\s+0)\b/i, why: "contains `|| true` / `|| exit 0` exit-code suppression" },
  { pattern: /[;\n]\s*(?:true|:|exit\s+0)\s*$/i, why: "ends with a no-op `; true` / `; exit 0` that masks failure" },
  { pattern: /^\s*(?:true|:|echo\b|printf\b|exit\s+0)\b/i, why: "is a no-op command (`true`, `echo`, `exit 0`), not a real build/test command" },
  { pattern: /(?:^|[^&])&\s*$/, why: "backgrounds the process (`&`), which hides exit status" },
  { pattern: /\b(?:rm\s+-rf\s+\/|curl\b|wget\b|nc\b|ssh\b)/i, why: "contains a forbidden network or destructive shell command" },
  { pattern: /`|\$\(/, why: "contains command substitution" },
];

// A check as it was run.
export interface CheckOutcome {
  readonly name: string;
  readonly kind: VerificationCheckKind;
  readonly cwd: string;
  readonly command: string;
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly outputDigest: string;
}

const COMMAND_SHOWN = 160;

function checkLine(c: CheckOutcome, room: number): string {
  const command = c.command.replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, room);
  const counts = [`pass=${c.passed}`, `fail=${c.failed}`, `skip=${c.skipped}`, ...(c.exitCode === null ? [] : [`exit=${c.exitCode}`]), `ms=${c.durationMs}`];
  const ran = [...(c.cwd === "" || c.cwd === "." ? [] : [`cwd=${c.cwd}`]), ...(command === "" ? [] : [`cmd=\`${command}\``]), `digest=${c.outputDigest.slice(0, 12)}`];
  return `${c.name} (${c.kind}): ${c.ok ? "PASS" : "FAIL"} [${[...counts, ...ran].join(", ")}]`;
}

// What a verification came to, as its evidence keeps it (delivery-review.ts reads the checks out of it again): every check
// with what it counted, and as much of its command as there is room for. Of more than fit, how many are left out is said.
export function verificationSummary(head: string, checks: readonly CheckOutcome[], max: number): string {
  const said = (lines: readonly string[]): string => `${head}: ${lines.join(" | ")}`;
  const bare = said(checks.map((c) => checkLine(c, 0)));
  // (Each command stands in quotes of its own, with its name.)
  const room = Math.min(COMMAND_SHOWN, Math.floor((max - bare.length) / Math.max(1, checks.length)) - "cmd=``, ".length);
  if (room > 0) return said(checks.map((c) => checkLine(c, room)));
  for (let n = checks.length; n > 0; n -= 1) {
    const some = said([...checks.slice(0, n).map((c) => checkLine(c, 0)), ...(n === checks.length ? [] : [`and ${checks.length - n} more`])]);
    if (some.length <= max) return some;
  }
  return head.slice(0, max);
}

export function validateVerificationChecks(
  raw: unknown,
  opts: { requireBuildAndTest?: boolean } = {},
): { ok: true; checks: VerificationCheckInput[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 12) {
    return { ok: false, errors: ["checks must be a non-empty array of 1 to 12 verification checks."] };
  }

  const seenNames = new Set<string>();
  const checks: VerificationCheckInput[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      errors.push(`checks[${i}] must be an object.`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const kind = typeof rec.kind === "string" ? rec.kind.trim() : "";
    const cwdRaw = rec.cwd === undefined || rec.cwd === null || rec.cwd === "" ? "." : String(rec.cwd).trim();
    const command = typeof rec.command === "string" ? rec.command.trim() : "";
    const timeoutRaw = rec.timeout_seconds ?? rec.timeoutSeconds ?? 300;

    if (!CHECK_NAME.test(name)) errors.push(`checks[${i}].name must be 2–80 safe characters.`);
    else if (seenNames.has(name.toLowerCase())) errors.push(`checks[${i}].name "${name}" is duplicated.`);
    else seenNames.add(name.toLowerCase());

    if (!(VERIFICATION_CHECK_KINDS as readonly string[]).includes(kind)) {
      errors.push(`checks[${i}].kind must be one of ${VERIFICATION_CHECK_KINDS.join(", ")}.`);
    }

    const cwdNorm = cwdRaw.replace(/^\/+|\/+$/g, "") || ".";
    if (cwdNorm.split("/").includes("..") || !SAFE_SUBDIR.test(cwdNorm)) {
      errors.push(`checks[${i}].cwd "${cwdRaw}" must be "." or a safe relative directory inside the repository.`);
    }

    if (command.length === 0 || command.length > 1000 || CONTROL.test(command) || command.includes("\n")) {
      errors.push(`checks[${i}].command must be a single-line command of 1–1000 characters.`);
    } else {
      for (const b of BYPASS_PATTERNS) {
        if (b.pattern.test(command)) {
          errors.push(`checks[${i}] (${name || kind}) refused: command ${b.why}.`);
        }
      }
    }

    const timeoutSeconds = typeof timeoutRaw === "number" && Number.isInteger(timeoutRaw) && timeoutRaw >= 10 && timeoutRaw <= 600 ? timeoutRaw : null;
    if (timeoutSeconds === null) {
      errors.push(`checks[${i}].timeout_seconds must be an integer between 10 and 600.`);
    }

    if (errors.length === 0 && timeoutSeconds !== null) {
      checks.push({
        name,
        kind: kind as VerificationCheckKind,
        cwd: cwdNorm,
        command,
        timeoutSeconds,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  if (opts.requireBuildAndTest !== false) {
    const hasBuildOrTypecheck = checks.some((c) => c.kind === "build" || c.kind === "typecheck");
    const hasTest = checks.some((c) => TEST_CHECK_KINDS.has(c.kind));
    if (!hasBuildOrTypecheck) {
      errors.push("At least one `build` or `typecheck` verification check is required before a candidate can pass.");
    }
    if (!hasTest) {
      errors.push("At least one automated test check (`unit_test`, `integration_test`, `contract_test`, `ui_test`, or `e2e_test`) is required before a candidate can pass.");
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, checks };
}

const TEST_FILE_PATTERN = /(?:^|\/)(?:test|tests|__tests__|spec|specs|scripts)\/|(?:\.|-)(?:test|spec)\.[A-Za-z0-9]+$/i;
const DISABLED_TEST_PATTERNS: readonly { rx: RegExp; label: string }[] = [
  { rx: /\b(?:test|it|describe)\s*\.\s*(?:skip|todo)\s*\(/, label: ".skip() / .todo()" },
  { rx: /\b(?:xit|xdescribe|xtest)\s*\(/, label: "xit/xdescribe/xtest" },
  { rx: /\{\s*skip\s*:\s*true\b/, label: "{ skip: true }" },
  { rx: /@(?:Disabled|Ignore|pytest\.mark\.skip)\b/, label: "skip/disabled test annotation" },
];

// Scans a unified git diff for newly added lines in test files that disable or skip tests.
export function detectDisabledTestsInDiff(diffText: string): string[] {
  const findings: string[] = [];
  let currentFile = "";
  for (const line of diffText.split("\n")) {
    const fileMatch = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fileMatch) {
      currentFile = fileMatch[1] as string;
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    if (!TEST_FILE_PATTERN.test(currentFile)) continue;
    const content = line.slice(1);
    for (const p of DISABLED_TEST_PATTERNS) {
      if (p.rx.test(content)) {
        findings.push(`${currentFile}: added disabled/skipped test marker (${p.label})`);
        break;
      }
    }
  }
  return findings;
}

const lastNum = (text: string, rx: RegExp): number | null => {
  let last: number | null = null;
  for (const m of text.matchAll(rx)) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n >= 0) last = n;
  }
  return last;
};

// Extracts real executed test counts from standard runner outputs. Fail-closed for test kinds when no test passed.
export function parseTestRunnerCounts(
  kind: VerificationCheckKind,
  stdout: string,
  stderr: string,
  exitCode: number | null,
): ParsedTestCounts {
  const combined = `${stdout}\n${stderr}`;

  if (STATIC_CHECK_KINDS.has(kind)) {
    return exitCode === 0
      ? { passed: 1, failed: 0, skipped: 0, detected: true, runner: kind }
      : { passed: 0, failed: 1, skipped: 0, detected: true, runner: kind };
  }

  // 1. Node built-in test runner (`# pass N` / `ℹ pass N`)
  const nodePass = lastNum(combined, /(?:^|\n)\s*[#ℹ]\s+pass\s+(\d+)\b/gm);
  const nodeFail = lastNum(combined, /(?:^|\n)\s*[#ℹ]\s+fail\s+(\d+)\b/gm);
  const nodeSkip = lastNum(combined, /(?:^|\n)\s*[#ℹ]\s+(?:skipped|todo)\s+(\d+)\b/gm);
  if (nodePass !== null || nodeFail !== null) {
    return {
      passed: nodePass ?? 0,
      failed: nodeFail ?? (exitCode === 0 ? 0 : 1),
      skipped: nodeSkip ?? 0,
      detected: true,
      runner: "node:test",
    };
  }

  // 2. Jest (`Tests:       1 failed, 2 skipped, 10 passed, 13 total`)
  const jestLines = [...combined.matchAll(/(?:^|\n)\s*Tests:\s+([^\n]+)/g)];
  const jestLine = jestLines.at(-1)?.[1];
  if (jestLine !== undefined && /\b(?:passed|failed|skipped|total)\b/.test(jestLine)) {
    const passed = Number(/(\d+)\s+passed/.exec(jestLine)?.[1] ?? 0);
    const failed = Number(/(\d+)\s+failed/.exec(jestLine)?.[1] ?? 0);
    const skipped = Number(/(\d+)\s+(?:skipped|pending|todo)/.exec(jestLine)?.[1] ?? 0);
    return { passed, failed, skipped, detected: true, runner: "jest" };
  }

  // 3. Vitest (`Tests  6 passed (6)`)
  const vitestLines = [...combined.matchAll(/(?:^|\n)\s*Tests\s+([^\n]*(?:passed|failed)[^\n]*)/g)];
  const vitestLine = vitestLines.at(-1)?.[1];
  if (vitestLine !== undefined) {
    const passed = Number(/(\d+)\s+passed/.exec(vitestLine)?.[1] ?? 0);
    const failed = Number(/(\d+)\s+failed/.exec(vitestLine)?.[1] ?? 0);
    const skipped = Number(/(\d+)\s+(?:skipped|todo)/.exec(vitestLine)?.[1] ?? 0);
    return { passed, failed, skipped, detected: true, runner: "vitest" };
  }

  // 4. Playwright / Pytest (`12 passed`, `1 failed`, `2 skipped`)
  const genericPass = lastNum(combined, /\b(\d+)\s+passed\b/gi);
  const genericFail = lastNum(combined, /\b(\d+)\s+failed\b/gi);
  const genericSkip = lastNum(combined, /\b(\d+)\s+skipped\b/gi);
  if (genericPass !== null || genericFail !== null) {
    return {
      passed: genericPass ?? 0,
      failed: genericFail ?? 0,
      skipped: genericSkip ?? 0,
      detected: true,
      runner: "pytest/playwright",
    };
  }

  // 5. Cargo test (`test result: ok. 12 passed; 0 failed; 0 ignored`)
  const cargoMatch = /test result:\s+\w+\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored/i.exec(combined);
  if (cargoMatch !== null) {
    return {
      passed: Number(cargoMatch[1]),
      failed: Number(cargoMatch[2]),
      skipped: Number(cargoMatch[3]),
      detected: true,
      runner: "cargo-test",
    };
  }

  // 6. Go test (`--- PASS:` / `--- FAIL:` / `--- SKIP:`)
  const goPass = [...combined.matchAll(/---\s+PASS:/g)].length;
  const goFail = [...combined.matchAll(/---\s+FAIL:/g)].length;
  const goSkip = [...combined.matchAll(/---\s+SKIP:/g)].length;
  if (goPass > 0 || goFail > 0 || goSkip > 0) {
    return { passed: goPass, failed: goFail, skipped: goSkip, detected: true, runner: "go-test" };
  }

  // 7. Dotnet test (`Passed: 5, Failed: 0, Skipped: 0`)
  const dotnetMatch = /Passed:\s*(\d+),\s*Failed:\s*(\d+),\s*Skipped:\s*(\d+)/i.exec(combined);
  if (dotnetMatch !== null) {
    return {
      passed: Number(dotnetMatch[1]),
      failed: Number(dotnetMatch[2]),
      skipped: Number(dotnetMatch[3]),
      detected: true,
      runner: "dotnet-test",
    };
  }

  // Fail closed: no recognizable test count was emitted.
  return {
    passed: 0,
    failed: exitCode === 0 ? 0 : 1,
    skipped: 0,
    detected: false,
    runner: "unknown",
  };
}

// Builds the clean `git archive` materialization script for isolated control-plane verification.
// Reuses already-installed `node_modules` ONLY when `package.json` & `package-lock.json` match byte-for-byte,
// preferring zero-copy hardlinks (`cp -al`) over out-of-root symlinks (`ln -s`) so hermetic bundlers such as
// Next.js 15/16 Turbopack never fail with "symlink points outside project root".
export function buildCleanArchiveScript(params: {
  readonly gitDir: string;
  readonly repoDir: string;
  readonly verifyAbs: string;
  readonly candidateCommit: string;
}): string {
  return [
    `mkdir -p "${params.verifyAbs}"`,
    `git --git-dir="${params.gitDir}" archive --format=tar "${params.candidateCommit}" | tar -xf - -C "${params.verifyAbs}"`,
    `link_nm() {`,
    `  local src="$1"; local dst="$2"`,
    `  if [ -d "$src/node_modules" ] && [ -f "$src/package.json" ] && [ -f "$dst/package.json" ] && cmp -s "$src/package.json" "$dst/package.json"; then`,
    `    if [ ! -f "$dst/package-lock.json" ] || { [ -f "$src/package-lock.json" ] && cmp -s "$src/package-lock.json" "$dst/package-lock.json"; }; then`,
    `      cp -al "$src/node_modules" "$dst/node_modules" 2>/dev/null || { rm -rf "$dst/node_modules"; ln -s "$src/node_modules" "$dst/node_modules"; }`,
    `    fi`,
    `  fi`,
    `}`,
    `link_nm "${params.repoDir}" "${params.verifyAbs}"`,
    `for sub in "${params.verifyAbs}"/*; do`,
    `  if [ -d "$sub" ]; then`,
    `    name=$(basename "$sub")`,
    `    link_nm "${params.repoDir}/$name" "$sub"`,
    `  fi`,
    `done`,
  ].join("\n");
}
