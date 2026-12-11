import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

import { releaseAction } from "./release-registry.mjs";

// Stage the inspected archive; only a maintainer can approve publication in npm.
const args = process.argv.slice(2);
assert(
  args.length <= 1 && args.every((arg) => ["--dry-run", "--verify-only"].includes(arg)),
  "Expected no arguments, --dry-run, or --verify-only",
);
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

const result = await releaseAction({
  mode: args.includes("--dry-run")
    ? "dry-run"
    : args.includes("--verify-only")
      ? "verify"
      : "stage",
  published,
  stage: () =>
    execFileSync(
      "npm",
      [
        "stage",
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
    ),
  wait: () => setTimeout(10_000),
});
console.log(result);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `## ${pkg.name}@${pkg.version}\n\n${result}\n\n- Expected dist-tag: latest\n- SHA-1: \`${pack.shasum}\`\n- Integrity: \`${integrity}\`\n`,
  );
}
