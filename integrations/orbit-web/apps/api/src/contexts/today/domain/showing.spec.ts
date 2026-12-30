import assert from "node:assert/strict";
import { test } from "node:test";
import { proves, standingOf, type Watched } from "./showing.js";

const NOW = Date.parse("2026-12-26T08:00:00Z");
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const source = (o: Partial<Watched> = {}): Watched => ({ state: "active", lastSuccessAt: ago(0.2), failures: 0, trouble: null, syncMinutes: null, ...o });
const TROUBLE = { code: "provider_unavailable", message: "GitHub did not answer." };

test("what a source found is shown while the right to read it is proven, and not a minute longer", () => {
  assert.equal(proves(source(), "connected", NOW), true);
  assert.equal(proves(source({ lastSuccessAt: ago(72) }), "connected", NOW), true);
  assert.equal(proves(source({ lastSuccessAt: ago(72.1) }), "connected", NOW), false);
  // A source that fails still proves it for a while: another's trouble, or its own, takes nothing away at once.
  assert.equal(proves(source({ failures: 3, trouble: TROUBLE, lastSuccessAt: ago(20) }), "connected", NOW), true);
  assert.equal(proves(source({ lastSuccessAt: null }), "connected", NOW), false);
  for (const state of ["paused", "unconfirmed", "access_lost", "removed"] as const) assert.equal(proves(source({ state }), "connected", NOW), false, state);
  for (const connection of ["reauth_required", "ended"] as const) assert.equal(proves(source(), connection, NOW), false, connection);
});

test("only a source read whole, lately, says that what it holds is all listed", () => {
  const standing = (o: Partial<Watched>, connection: "connected" | "reauth_required" = "connected") => standingOf(source(o), connection, 30, NOW);
  assert.equal(standing({}), "updated");
  assert.equal(standing({ lastSuccessAt: null }), "reading");
  assert.equal(standing({ failures: 1, trouble: TROUBLE }), "failing");
  // Refused before it was asked: its failures do not count up, and it is as little up to date.
  assert.equal(standing({ trouble: TROUBLE }), "failing");
  assert.equal(standing({ state: "access_lost", trouble: TROUBLE }), "access_lost");
  assert.equal(standing({ state: "unconfirmed" }), "unconfirmed");
  assert.equal(standing({}, "reauth_required"), "signed_out");
  assert.equal(standing({ state: "paused" }, "reauth_required"), "paused", "the person's own doing is said first");
});

test("a source is late by its own interval, or the account's", () => {
  assert.equal(standingOf(source({ lastSuccessAt: ago(1.1) }), "connected", 30, NOW), "updated");
  assert.equal(standingOf(source({ lastSuccessAt: ago(1.2) }), "connected", 30, NOW), "late");
  assert.equal(standingOf(source({ lastSuccessAt: ago(1.2), syncMinutes: 120 }), "connected", 30, NOW), "updated");
  assert.equal(standingOf(source({ lastSuccessAt: ago(0.4), syncMinutes: 5 }), "connected", 30, NOW), "late");
});
