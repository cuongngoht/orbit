// WHAT A PROVIDER'S REFUSAL BECOMES: beside one repository a sentence that can stand next to another, the sign-in's own
// trouble thrown on to the connection, and to the person who asked an answer that says what to do. And a list worked
// through several at a time ends at the first failure, never leaving one under way behind.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PROVIDER_PROBLEMS, ProviderError, type ProviderFailure, type ProviderProblem } from "../../../infra/providers/transport.js";
import { DomainError } from "../../shared/domain.js";
import { asRequestError, asScopeError, inParallel, isAccessLost, refusalOf, troubleOf } from "./provider-refusals.js";

const failure = (problem: ProviderProblem, o: Partial<ProviderFailure> = {}): ProviderError => new ProviderError("github", "GitHub said something", { problem, ...o });

describe("a provider's refusal", () => {
  test("is a whole sentence with a stable code, the provider's own hint before the general word", () => {
    assert.deepEqual(troubleOf(failure("unavailable")), { code: "provider_unavailable", message: "GitHub said something." });
    assert.equal(troubleOf(failure("forbidden", { hint: "sso_required" })).code, "sso_required");
    assert.equal(troubleOf(new ProviderError("github", "It asks you to wait…", { problem: "rate_limited" })).message, "It asks you to wait…");
  });

  test("of the sign-in itself is not one repository's: it is thrown on", () => {
    const own = PROVIDER_PROBLEMS.filter((p) => {
      try {
        refusalOf(failure(p));
        return false;
      } catch (err) {
        return err instanceof ProviderError;
      }
    });
    assert.deepEqual(own, ["unauthorized", "rate_limited", "stopped"]);
    assert.throws(() => refusalOf(new Error("a fault of Orbit Web's own")), /own/);
  });

  test("says that the access is gone only where the provider said so, never where it could not answer", () => {
    const lost = PROVIDER_PROBLEMS.filter((p) => isAccessLost(troubleOf(failure(p))));
    assert.deepEqual(lost, ["forbidden", "not_found"]);
    assert.deepEqual([asScopeError(troubleOf(failure("not_found"))).code, asScopeError(troubleOf(failure("unavailable"))).code], ["provider_forbidden", "provider_unavailable"]);
  });

  test("answers whoever asked with what they can do about it", () => {
    const answers = PROVIDER_PROBLEMS.map((p) => {
      const err = asRequestError(failure(p, { retryAfterMs: 1_500 })) as DomainError;
      assert.ok(err instanceof DomainError && /[.]$/.test(err.message), err.message);
      return [p, err.kind, err.code];
    });
    assert.deepEqual(answers, [
      ["unauthorized", "conflict", "connection_reauth_required"],
      ["forbidden", "forbidden", "provider_forbidden"],
      ["not_found", "forbidden", "provider_forbidden"],
      ["rate_limited", "limited", "provider_throttled"],
      ["unavailable", "unavailable", "provider_unavailable"],
      ["invalid_answer", "unavailable", "provider_unavailable"],
      ["refused", "unprocessable", "provider_refused"],
      ["stopped", "conflict", "connection_changed"],
    ]);
    const own = new Error("a fault of Orbit Web's own");
    assert.equal(asRequestError(own), own);
  });
});

describe("a list worked through several at a time", () => {
  test("keeps its order, and never has more under way than it may", async () => {
    let [now, most] = [0, 0];
    const doubled = await inParallel([5, 1, 4, 2, 3], 2, async (n) => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((resolve) => setTimeout(resolve, n));
      now -= 1;
      return n * 2;
    });
    assert.deepEqual([doubled, most], [[10, 2, 8, 4, 6], 2]);
    assert.deepEqual(await inParallel([], 3, () => Promise.reject(new Error("never asked"))), []);
  });

  test("ends at the first failure, once what was under way has ended: nothing after it is begun", async () => {
    const began: number[] = [];
    let ended = false;
    const work = inParallel([1, 2, 3, 4], 2, async (n) => {
      began.push(n);
      if (n === 1) throw new Error("the first");
      await new Promise((resolve) => setTimeout(resolve, 5));
      ended = true;
      return n;
    });
    await assert.rejects(work, /the first/);
    assert.deepEqual([began, ended], [[1, 2], true]);
  });
});
