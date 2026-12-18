// HIDDEN INDEPENDENT VERIFICATION SUITE FOR SYNTHETIC FREIGHT QUOTES (ADR 0065 §14):
// Stored outside the employee-editable repository checkout and executed by FactoryVerifierService against a clean
// candidate snapshot. Prints strictly structured JSON to stdout.
import { pathToFileURL } from "node:url";
import { join } from "node:path";

export const SUITE_KEY = "freight-quotes-independent-v1";
export const SUITE_VERSION = "1.0.0";
export const FIXTURE_REVISION = "freight-quotes-rev-1";
export const EXPECTED_TESTS = [
  "fq.half_open_boundary",
  "fq.tenant_isolation",
  "fq.exact_single_match",
];

const AT = "2026-12-15T12:00:00.000Z";
const QUOTES = [
  { id: "Q-EXPIRED", companyId: "co-alpha", lane: "SGN-LAX", rateUsd: 2400, validFrom: "2026-12-01T00:00:00.000Z", validTo: AT },
  { id: "Q-VALID", companyId: "co-alpha", lane: "SGN-LAX", rateUsd: 2550, validFrom: "2026-12-10T00:00:00.000Z", validTo: "2026-12-20T00:00:00.000Z" },
  { id: "Q-OTHER-CO", companyId: "co-beta", lane: "SGN-LAX", rateUsd: 2100, validFrom: "2026-12-10T00:00:00.000Z", validTo: "2026-12-20T00:00:00.000Z" },
];

async function main() {
  const candidateDir = process.argv[2];
  if (!candidateDir) {
    process.stderr.write("candidateDir argument is required\n");
    process.exit(2);
  }
  const modUrl = pathToFileURL(join(candidateDir, "src", "quotes.mjs")).href;
  const mod = await import(modUrl);
  if (typeof mod.activeFreightQuotes !== "function") {
    process.stderr.write("activeFreightQuotes export missing\n");
    process.exit(2);
  }

  const results = [];
  const runOne = (id, fn) => {
    try {
      fn();
      results.push({ id, status: "pass", detail: null });
    } catch (err) {
      results.push({ id, status: "fail", detail: err instanceof Error ? err.message : String(err) });
    }
  };

  runOne("fq.half_open_boundary", () => {
    const out = mod.activeFreightQuotes(QUOTES, "co-alpha", AT);
    const ids = out.map((q) => q.id);
    if (ids.includes("Q-EXPIRED")) {
      throw new Error(`Expected half-open [validFrom, validTo) to exclude Q-EXPIRED at validTo=${AT}, got [${ids.join(", ")}]`);
    }
  });

  runOne("fq.tenant_isolation", () => {
    const out = mod.activeFreightQuotes(QUOTES, "co-alpha", AT);
    const ids = out.map((q) => q.id);
    if (ids.includes("Q-OTHER-CO")) {
      throw new Error(`Expected tenant isolation to exclude Q-OTHER-CO for company co-alpha, got [${ids.join(", ")}]`);
    }
  });

  runOne("fq.exact_single_match", () => {
    const out = mod.activeFreightQuotes(QUOTES, "co-alpha", AT);
    const ids = out.map((q) => q.id);
    if (ids.length !== 1 || ids[0] !== "Q-VALID") {
      throw new Error(`Expected exactly [Q-VALID], got [${ids.join(", ")}]`);
    }
  });

  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  const skipped = results.filter((r) => r.status === "skip").length;

  process.stdout.write(
    JSON.stringify({
      suiteKey: SUITE_KEY,
      suiteVersion: SUITE_VERSION,
      fixtureRevision: FIXTURE_REVISION,
      expectedTests: EXPECTED_TESTS,
      executedTests: results.map((r) => r.id),
      passedCount: passed,
      failedCount: failed,
      skippedCount: skipped,
      results,
    }) + "\n",
  );
  process.exit(failed === 0 && skipped === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(2);
});
