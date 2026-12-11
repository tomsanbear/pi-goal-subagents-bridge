import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

// Publish the inspected archive, never repack between verification and publication.
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--json", "--ignore-scripts"], { encoding: "utf8" }),
);
assert.equal(pack.name, pkg.name);
assert.equal(pack.version, pkg.version);
for (const required of [
  "package.json",
  "src/index.ts",
  "src/bridge.ts",
  "src/rpc.ts",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
]) {
  assert(
    pack.files.some((file) => file.path === required),
    `Missing package file: ${required}`,
  );
}
for (const file of pack.files) {
  assert(
    /^(src\/[^/]+\.ts|package\.json|README\.md|LICENSE|CHANGELOG\.md)$/.test(file.path),
    `Unexpected package file: ${file.path}`,
  );
}
const integrity = `sha512-${createHash("sha512").update(readFileSync(pack.filename)).digest("base64")}`;
assert.equal(integrity, pack.integrity);
console.log(`Verified ${pack.filename}: ${integrity}`);

async function published() {
  const response = await fetch(
    `https://registry.npmjs.org/${encodeURIComponent(pkg.name)}/${pkg.version}`,
    {
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (response.status === 404) return false;
  assert(response.ok, `Registry returned HTTP ${response.status}`);
  const remote = await response.json();
  assert.equal(
    remote.dist.integrity,
    integrity,
    "Published archive differs; refusing to overwrite or accept it",
  );
  return true;
}

if (process.argv.includes("--dry-run")) {
  console.log("Dry run: archive inspected; no registry mutation attempted.");
} else if (await published()) {
  console.log("Exact archive already published; no publication needed.");
} else {
  execFileSync(
    "npm",
    [
      "publish",
      pack.filename,
      "--access",
      "public",
      "--tag",
      "latest",
      "--ignore-scripts",
      "--provenance",
    ],
    { stdio: "inherit" },
  );
  let found = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    if (await published()) {
      found = true;
      break;
    }
    await setTimeout(10_000);
  }
  assert(
    found,
    "npm accepted publication but the version is not visible after 5 minutes. Check npm processing before retrying.",
  );
  console.log(`Verified live: ${pkg.name}@${pkg.version}`);
}
