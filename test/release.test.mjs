import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyRelease } from "../scripts/verify-release.mjs";

const pkg = { version: "1.2.3" };
const lock = { version: "1.2.3", packages: { "": { version: "1.2.3" } } };
const changelog = "# Changelog\n\n## 1.2.3 - 2026-12-11\n\n- Release.\n";
test("release accepts matching stable metadata", () => {
  verifyRelease("v1.2.3", pkg, lock, changelog);
  verifyRelease("v1.2.3", pkg, lock, "## [1.2.3]\n");
});
test("release rejects mismatched or non-stable tags and prereleases", () => {
  for (const tag of [
    undefined,
    "1.2.3",
    "v1.2.4",
    "v01.2.3",
    "v1.2.3-beta.1",
    "v1.2.3\nmalicious",
  ]) {
    assert.throws(() => verifyRelease(tag, pkg, lock, changelog));
  }
  assert.throws(() => verifyRelease("v1.2.3", pkg, lock, changelog, true));
});
test("release rejects stale lockfile and missing changelog entries", () => {
  assert.throws(() => verifyRelease("v1.2.3", pkg, { ...lock, version: "1.2.2" }, changelog));
  assert.throws(() =>
    verifyRelease("v1.2.3", pkg, { ...lock, packages: { "": { version: "1.2.2" } } }, changelog),
  );
  for (const text of ["", "## 1.2.30\n", "## 1.2.3-beta.1\n"]) {
    assert.throws(() => verifyRelease("v1.2.3", pkg, lock, text));
  }
});
