# Changelog

## 0.1.1 - 2026-12-11

- Automate release checks and npm staging through GitHub Actions with OIDC.
- Require maintainer approval in npm before a staged release becomes public.
- Add read-only post-approval archive verification and document the release process.
- No runtime behavior changes.

## 0.1.0 - 2026-12-11

- Bridge subagents' current-session status and lifecycle events to goal-x's busy hook.
- Coalesce updates, reject stale snapshots, and reconcile before parent settlement.
- Clean up on session replacement; fail open on unavailable or incompatible RPC.
- Add `/goal-subagents-bridge` diagnostics and unit/upstream contract tests.
