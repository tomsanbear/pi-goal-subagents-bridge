# pi-goal-subagents-bridge

Keep **pi-goal-x** from repeatedly waking an idle parent while **pi-subagents** is working. This Pi extension connects their public event-bus interfaces without modifying either plugin.

```text
pi-subagents lifecycle events → current-session status → pi-goal:busy
```

## Install

Install [pi-goal-x](https://github.com/tmonk/pi-goal-x) and [pi-subagents](https://github.com/nicobailon/pi-subagents) separately, then:

```sh
pi install npm:pi-goal-subagents-bridge
```

Alternatively, install from GitHub with `pi install git:github.com/tomsanbear/pi-goal-subagents-bridge`.

Run `/reload` or start a new Pi session. Use `/goal-subagents-bridge` to refresh the connection and see its active-work count without a model call. Installing the package does not resume a paused goal; use `/goal-resume` when ready.

For local development:

```sh
pi install /absolute/path/to/pi-goal-subagents-bridge
```

Tested against Pi **1.9.1**, pi-goal-x **0.36.1**, and pi-subagents **0.90.0**. Node **22.18+** is required. The bridge requires subagents' version-1 fleet/status and lifecycle-event capabilities, and goal-x's `pi-goal:busy` hook. Other versions are not yet certified.

## Behaviour

- Discovers lifecycle events through subagents' `ping` RPC, subscribes, then reads `status`. Uses the authoritative `fleet.totalActive`, not the truncated display list.
- Coalesces event bursts for 100 ms. A change during a status request triggers another read; stale replies cannot release a hold or cross a session change. There is no periodic status-polling loop.
- Reconciles after subagent tool calls and before agent settlement, so goal-x sees the hold before deciding whether to schedule another turn. Replays the count for goal-x's lazy loading.
- Reports zero when the current session's work drains. Goal-x decides whether to continue; a paused goal stays paused. A native completion turn already in progress consumes the release without a second dispatch from the bridge.
- Missing or incompatible RPC leaves the bridge inactive. Requests time out after 1.5 seconds. Losing an established connection releases the hold and shows a warning rather than leaving a goal stuck indefinitely. A later lifecycle/ready event or the diagnostic command can reconnect it.
- Cleans up subscriptions and requests on shutdown/reload. Does not activate inside a subagent child.

The bridge has **no runtime dependencies**, registers no model tools, changes no prompts, and sends no messages or model requests. It never starts, cancels, steers or resumes children, edits goal records, changes settings, or intercepts user input.

### Limits and ownership

This is a compatibility adapter, not a scheduler. Goal-x still owns its budgets, strict waits, pause policy and **60-minute busy-hold fallback**. Subagents still owns completion notifications. The bridge does not suppress those notifications or guarantee exactly-once delivery if a producer's notification arrives after goal-x has already dispatched a turn.

Any active fleet entry holds goal-x's *automatic* continuation, including an active workflow wrapper between children. It does not block the current parent turn, user prompts or child notifications. Independent work can continue within those turns, but this adapter cannot infer whether a new autonomous parent turn has useful independent work to do. Foreground fleet entries can also appear during reconciliation; they ordinarily finish before the parent settles.

Status and ownership are supplied by subagents; the adapter does not scan run files or other sessions. The connection status command confirms the subagents side, not whether goal-x is installed or a goal is active.

## Development and verification

```sh
npm ci --ignore-scripts
npm run check
```

Unit tests cover overlapping work, overflow counts, burst coalescing, stale replies, missing plugins, malformed responses, session replacement and cleanup. Type checking and linting are included.

Run compatibility tests against installed packages or prepared upstream checkouts:

```sh
GOAL_X_ROOT=/path/to/pi-goal-x \
SUBAGENTS_ROOT=/path/to/pi-subagents \
npm run test:upstream
```

These tests load the **real goal-x scheduler and subagents RPC implementation**, with test-owned state and a captured dispatch sink. The negative control reproduces the repeated continuations and four-idle-turn pause without the bridge. With the bridge, tests verify holding, partial completion, one release, native-completion ordering and preservation of a paused goal. They launch no agents and make no provider requests. This is contract testing, not a claim of a live end-to-end model run.

CI runs unit checks on Node 22/24 and compatibility tests against pinned upstream versions. Runtime code uses only public event contracts; integration tests load upstream implementation modules to catch protocol drift.

## Releasing

Releases use `.github/workflows/release.yml` and npm trusted publishing (OIDC), without a stored npm token. Publishing a **stable GitHub release** triggers metadata validation, the existing Node 22/24 and upstream compatibility checks, archive inspection, and **staging** of that exact archive with `npm stage publish`. A successful run means **awaiting npm approval**, not live. CI uses npm 11.21.0; staged publishing requires npm 11.15.0 or later.

Prepare each release on a branch:

```sh
npm version patch --no-git-tag-version
# Add the matching version heading and release notes to CHANGELOG.md.
npm run release:verify -- v0.1.1 # substitute the new version
npm run check
```

Commit `package.json`, `package-lock.json`, and `CHANGELOG.md`; merge after CI passes. Then create a GitHub release with the matching `vX.Y.Z` tag on that commit (or use `gh release create vX.Y.Z --target <commit-sha> --generate-notes`). The release commit must contain the release workflow. Drafts do not publish; prereleases are rejected. Do not reuse a published version or move release tags. For this initial automation change, use a new version rather than republishing `0.1.0` with different files.

The GitHub `npm` environment allows only `v*` tags. Publishing the GitHub release authorizes staging only. The independent npm approval is required before the package becomes public.

### Approve and verify each release

1. Wait for the **Release** workflow to pass. Its job summary records the expected package, version, dist-tag, SHA-1, and SHA-512 integrity.
2. Sign in to npmjs.com and open **Staged Packages** in your account settings. Review the package version, publisher, `latest` dist-tag, and SHASUM against the CI summary; inspect/download the contents as needed. Click **Approve** and complete 2FA. Never approve an unfamiliar or mismatched archive.
3. Run **Actions → Verify npm release → Run workflow**, entering the approved tag (for example `v0.1.1`). Alternatively:

   ```sh
   gh workflow run verify-release.yml --ref main -f tag=v0.1.1
   ```

The verification workflow has read-only permissions and no OIDC publishing access. It recreates the archive from the release tag using the same pinned npm and compares its SHA-512 integrity with the public registry, allowing roughly five minutes for visibility. A mismatch fails verification; it never stages or publishes anything.

If a staging run fails after submitting, inspect npm's staged packages before rerunning: OIDC cannot list or approve staged packages, so CI cannot deduplicate pending submissions. If the exact archive is already public, rerunning skips staging. Do not move tags or approve duplicate/obsolete staged submissions.

### One-time npm configuration

In the package's npm **Settings → Trusted publishing**, add GitHub Actions:

- Organization/user: `tomsanbear`
- Repository: `pi-goal-subagents-bridge`
- Workflow filename: `release.yml`
- Environment: `npm`
- Leave **Allow npm publish** and **Allow npm dist-tag** unchecked. Only staging is needed. If an existing connection grants direct publishing, replace it with a stage-only connection.

npm requires interactive account/2FA approval to manage this trust. A new trusted publisher must complete its first successful publish within **two days**, or it expires and must be recreated. See [npm's trusted publishing documentation](https://docs.npmjs.com/trusted-publishers).

A public `0.0.0-stage` placeholder means the package exists but a staged version still needs approval; it is not the released plugin. See [npm's staged publishing documentation](https://docs.npmjs.com/staged-publishing).

`node scripts/publish-release.mjs --dry-run` inspects the archive without registry access. `--verify-only` performs read-only registry verification. With no arguments, the script **stages** the archive and is intended for CI. An integrity mismatch is a hard failure: investigate rather than replacing the existing version.

## Background

- [Goal-x #100: repeated idle replies](https://github.com/tmonk/pi-goal-x/issues/100)
- [Goal-x #124: hold while subagents run](https://github.com/tmonk/pi-goal-x/issues/124)
- [Goal-x #183: generic busy hook](https://github.com/tmonk/pi-goal-x/pull/183)
- [Subagents integration API](https://github.com/nicobailon/pi-subagents/blob/main/docs/extension-api.md)
- [Goal-x background-work interface](https://github.com/tmonk/pi-goal-x/blob/main/docs/advanced-usage.md#holding-while-background-work-runs)

MIT licensed.
