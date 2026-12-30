import assert from "node:assert/strict";
import test from "node:test";
import { baseVersionOf, nextReleaseVersion } from "./set-version.mjs";

test("extracts base x.y.z from releases and prereleases", () => {
  assert.equal(baseVersionOf("0.9.0"), "0.9.0");
  assert.equal(baseVersionOf("0.9.0-rc01"), "0.9.0");
  assert.equal(baseVersionOf("not-a-version"), null);
});

test("auto-increments rc01 -> rc02 -> rc03 on release branches", () => {
  const first = nextReleaseVersion({ ref: "refs/heads/0.9.0", baseVersion: "0.9.0", existingTags: ["v0.6.0"] });
  assert.deepEqual(first, { skip: false, version: "0.9.0-rc01", kind: "prerelease", latest: false, reason: null });

  const second = nextReleaseVersion({ ref: "refs/heads/0.9.0", baseVersion: "0.9.0-rc01", existingTags: ["v0.9.0-rc01"] });
  assert.deepEqual(second, { skip: false, version: "0.9.0-rc02", kind: "prerelease", latest: false, reason: null });

  const third = nextReleaseVersion({
    ref: "refs/heads/release/0.9.0",
    baseVersion: "0.9.0-rc02",
    existingTags: ["v0.9.0-rc01", "orbit-web-v0.9.0-rc02"],
  });
  assert.deepEqual(third, { skip: false, version: "0.9.0-rc03", kind: "prerelease", latest: false, reason: null });
});

test("drops -rcXX for final release on main and skips once v<base> already exists", () => {
  const fresh = nextReleaseVersion({ ref: "refs/heads/main", baseVersion: "0.9.0-rc03", existingTags: ["v0.9.0-rc01", "v0.9.0-rc03"] });
  assert.deepEqual(fresh, { skip: false, version: "0.9.0", kind: "release", latest: true, reason: null });

  const already = nextReleaseVersion({ ref: "refs/heads/main", baseVersion: "0.9.0", existingTags: ["v0.9.0"] });
  assert.equal(already.skip, true);
  assert.equal(already.version, "0.9.0");
});

test("resolves pushed version tags and ignores unrelated branches", () => {
  const tag = nextReleaseVersion({ ref: "refs/tags/v0.9.0-rc01", baseVersion: "0.9.0-rc01", existingTags: [] });
  assert.deepEqual(tag, { skip: false, version: "0.9.0-rc01", kind: "prerelease", latest: false, reason: null });

  const feat = nextReleaseVersion({ ref: "refs/heads/feat/something", baseVersion: "0.9.0-rc01", existingTags: [] });
  assert.equal(feat.skip, true);
});
