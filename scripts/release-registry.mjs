import assert from "node:assert/strict";

export async function releaseAction({ mode, published, stage, wait, attempts = 30 }) {
  if (mode === "dry-run") return "Dry run: archive inspected; no registry mutation attempted.";
  if (mode === "verify") {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await published())
        return "Verified live: registry integrity matches the release archive.";
      if (attempt + 1 < attempts) await wait();
    }
    throw new Error(
      "Version is not publicly available. Approve it in npm, then rerun verification.",
    );
  }
  assert.equal(mode, "stage", "Unknown release mode");
  if (await published()) return "Exact archive already live; no staging needed.";
  await stage();
  return "Staged — awaiting npm approval. This version is NOT confirmed live. Review and approve with 2FA in npm, then run Verify npm release.";
}
