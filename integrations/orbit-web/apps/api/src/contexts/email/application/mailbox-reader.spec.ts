// ONE WAY INTO A MAILBOX: a read asks for the connection's token and takes its turn among that mailbox's reads; a token
// the read refused is renewed once and the read asked again, and a sign-in whose renewed token is refused too is lost;
// any other trouble -- or a token that could not be had -- is the caller's to say, asked of the provider no more.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { EmailAccess, MailboxAccess } from "./email-access.js";
import { EmailProviderError, type EmailProvider, type MailboxCall } from "./email-provider.port.js";
import { MailboxReader } from "./mailbox-reader.js";
import { MailboxTurns } from "./mailbox-turns.js";

const ORBIT = "00000000-0000-4000-8000-0000000000a1";
const CONNECTION = "00000000-0000-4000-8000-0000000000c1";

// An access as EmailAccess hands one out: the token, and the connection and provider it is for.
function accessOf(token: string, sealed: string): MailboxAccess {
  return {
    accessToken: token,
    connection: { view: { id: CONNECTION }, subject: "ms-ada" } as unknown as MailboxAccess["connection"],
    provider: { kind: "microsoft", concurrency: 3 } as unknown as EmailProvider,
    sealed,
  };
}

// An EmailAccess that hands out the tokens it is given, in turn, and keeps what it was asked and told.
function scriptedAccess(tokens: Array<MailboxAccess | EmailProviderError>) {
  const asked: { fresh: boolean }[] = [];
  const failed: { token: string; problem: string }[] = [];
  const access = {
    token: async (orbitId: string, connectionId: string, o: { fresh?: boolean } = {}): Promise<MailboxAccess> => {
      assert.deepEqual([orbitId, connectionId], [ORBIT, CONNECTION]);
      asked.push({ fresh: o.fresh === true });
      const next = tokens.shift();
      if (next === undefined) throw new Error("no more tokens");
      if (next instanceof EmailProviderError) throw next;
      return next;
    },
    failed: async (orbitId: string, a: MailboxAccess, err: EmailProviderError): Promise<void> => {
      assert.equal(orbitId, ORBIT);
      failed.push({ token: a.accessToken, problem: err.problem });
    },
  };
  return { access: access as unknown as EmailAccess, asked, failed };
}

// A read that answers, or fails, as scripted -- each time with the token and the turn it was given.
function scriptedRead(answers: Array<string | EmailProviderError>) {
  const calls: string[] = [];
  const read = async (_provider: EmailProvider, call: MailboxCall): Promise<string> =>
    call.turn(async () => {
      calls.push(call.accessToken);
      const next = answers.shift();
      if (next === undefined) throw new Error("asked once too often");
      if (next instanceof EmailProviderError) throw next;
      return next;
    });
  return { read, calls };
}

const refusedToken = () => new EmailProviderError("auth", "Reading the mailbox: the provider no longer honours this sign-in (401)");

describe("MailboxReader", () => {
  test("a read is asked with the token held, in the mailbox's turns -- and asks for nothing more", async () => {
    const turns = new MailboxTurns(1_000);
    const { access, asked, failed } = scriptedAccess([accessOf("at-1", "s-1")]);
    let load: { running: number; waiting: number } | undefined;
    const reader = new MailboxReader(access, turns);
    const answer = await reader.read(ORBIT, CONNECTION, (provider, call) =>
      call.turn(async () => {
        load = turns.load("microsoft:ms-ada");
        assert.equal(provider.kind, "microsoft");
        return call.accessToken;
      }),
    );
    assert.equal(answer, "at-1");
    assert.deepEqual(load, { running: 1, waiting: 0 }, "the turn is the mailbox's own: its provider and its id there");
    assert.deepEqual(asked, [{ fresh: false }]);
    assert.deepEqual(failed, []);
  });

  test("a token the read refused is renewed once and the read asked again -- the sign-in kept", async () => {
    const { access, asked, failed } = scriptedAccess([accessOf("at-1", "s-1"), accessOf("at-2", "s-2")]);
    const { read, calls } = scriptedRead([refusedToken(), "answered"]);
    assert.equal(await new MailboxReader(access, new MailboxTurns(1_000)).read(ORBIT, CONNECTION, read), "answered");
    assert.deepEqual(asked, [{ fresh: false }, { fresh: true }]);
    assert.deepEqual(calls, ["at-1", "at-2"], "asked again with the renewed token");
    assert.deepEqual(failed, [], "nothing lost");
  });

  test("a renewed token refused too: the sign-in is no longer honoured -- lost, with the token that showed it, and said", async () => {
    const { access, asked, failed } = scriptedAccess([accessOf("at-1", "s-1"), accessOf("at-2", "s-2")]);
    const { read, calls } = scriptedRead([refusedToken(), refusedToken()]);
    await assert.rejects(new MailboxReader(access, new MailboxTurns(1_000)).read(ORBIT, CONNECTION, read), (err: unknown) => err instanceof EmailProviderError && err.problem === "auth");
    assert.deepEqual(asked, [{ fresh: false }, { fresh: true }], "renewed once, never twice");
    assert.deepEqual(calls, ["at-1", "at-2"]);
    assert.deepEqual(failed, [{ token: "at-2", problem: "auth" }]);
  });

  test("a renewal the provider refused is not asked again: what it learnt is EmailAccess's own, and the read is not repeated", async () => {
    const { access, asked, failed } = scriptedAccess([accessOf("at-1", "s-1"), refusedToken()]);
    const { read, calls } = scriptedRead([refusedToken()]);
    await assert.rejects(new MailboxReader(access, new MailboxTurns(1_000)).read(ORBIT, CONNECTION, read), (err: unknown) => err instanceof EmailProviderError && err.problem === "auth");
    assert.deepEqual(asked, [{ fresh: false }, { fresh: true }]);
    assert.deepEqual(calls, ["at-1"]);
    assert.deepEqual(failed, [], "EmailAccess said it while renewing");
  });

  test("any other trouble is the caller's to say: never renewed, never asked again, never news about the sign-in", async () => {
    for (const problem of ["throttled", "refused", "unavailable", "registration"] as const) {
      const { access, asked, failed } = scriptedAccess([accessOf("at-1", "s-1")]);
      const { read, calls } = scriptedRead([new EmailProviderError(problem, `the provider said ${problem}`, problem === "throttled" ? 5_000 : null)]);
      await assert.rejects(new MailboxReader(access, new MailboxTurns(1_000)).read(ORBIT, CONNECTION, read), (err: unknown) => err instanceof EmailProviderError && err.problem === problem, problem);
      assert.deepEqual([asked.length, calls.length, failed.length], [1, 1, 0], problem);
    }
    // Something that is no provider's answer at all is the caller's too.
    const { access, failed } = scriptedAccess([accessOf("at-1", "s-1")]);
    await assert.rejects(
      new MailboxReader(access, new MailboxTurns(1_000)).read(ORBIT, CONNECTION, async () => {
        throw new TypeError("a bug");
      }),
      TypeError,
    );
    assert.deepEqual(failed, []);
  });

  test("a connection that does not work is refused before the provider is asked", async () => {
    const { access, asked } = scriptedAccess([new EmailProviderError("auth", "This mailbox needs a sign-in again.")]);
    const { read, calls } = scriptedRead(["never"]);
    await assert.rejects(new MailboxReader(access, new MailboxTurns(1_000)).read(ORBIT, CONNECTION, read), /needs a sign-in again/);
    assert.deepEqual([asked.length, calls.length], [1, 0]);
  });
});
