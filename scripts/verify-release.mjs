import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function verifyRelease(tag, pkg, lock, changelog, prerelease = false) {
  assert.equal(prerelease, false, "Prereleases are not supported by this workflow");
  assert.match(tag ?? "", /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "Use a stable vX.Y.Z tag");
  assert.equal(tag, `v${pkg.version}`, "Release tag must match package.json");
  assert.equal(lock.version, pkg.version, "Lockfile version must match");
  assert.equal(lock.packages[""].version, pkg.version, "Lockfile root version must match");
  const version = pkg.version.replaceAll(".", "\\.");
  assert.match(
    changelog,
    new RegExp(`^## (?:\\[${version}\\]|${version})(?: - \\d{4}-\\d{2}-\\d{2})?\\r?$`, "m"),
    "Add a version heading to CHANGELOG.md",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  verifyRelease(
    process.argv[2],
    json("package.json"),
    json("package-lock.json"),
    readFileSync("CHANGELOG.md", "utf8"),
    process.env.RELEASE_PRERELEASE === "true",
  );
  console.log(`Release metadata verified: ${process.argv[2]}`);
}
