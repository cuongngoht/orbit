import assert from "node:assert/strict";
import { test } from "node:test";
import { agingMinutesOf, DEFAULT_AGING_MINUTES } from "./scheduling-config.js";

test("one aging setting: ORBIT_WEB_AGING_MINUTES when it is a whole number of minutes, else the default", () => {
  assert.equal(agingMinutesOf({}), DEFAULT_AGING_MINUTES);
  assert.equal(agingMinutesOf({ ORBIT_WEB_AGING_MINUTES: "12" }), 12);
  for (const bad of ["", " ", "0", "-5", "1.5", "soon"]) assert.equal(agingMinutesOf({ ORBIT_WEB_AGING_MINUTES: bad }), DEFAULT_AGING_MINUTES, bad);
});
