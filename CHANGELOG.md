# Changelog

All notable changes to `sovereign-model-router` are documented here.

## [0.2.0] - 2026-12-24

### Added
- Zero-telemetry offline build-age hint on interactive stderr once a build is >90 days old (baked `TOOL_RELEASE_DATE`; silent in CI, pipes, `--json`, `--quiet`, and `NO_UPDATE_NOTIFIER`; zero network calls or state files).
- Explicit opt-in `update [--dry-run] [--json]` and `check-update --apply [--dry-run] [--json]` commands that upgrade global installs without a shell and never modify local `node_modules` or source checkouts.

## [0.1.1] - 2026-12-24

### Changed
- Patch release with no code or behavior changes beyond the version number. It lets the GitHub Actions release workflow publish to npm through OIDC Trusted Publishing, with provenance.

## [0.1.0] - 2026-12-24

### Added
- Deterministic complexity scorer (`scoreTaskComplexity`) and candidate planner (`planRoute`) across Tiers 0, 1, 2, and 3.
- Hard privacy enforcement for `localOnly: true` (blocks non-local models and spoofed non-loopback/non-private endpoints).
- Zero-dependency provider adapters (`deterministic`, `openai-compatible`, `xai`, `anthropic`, `gemini`, `ollama`) using native `fetch` with `AbortController` timeouts and streaming `maxResponseBytes` caps.
- Verify-then-escalate execution harness (`routeAndExecute`, `createRouter`) with per-model `CircuitBreaker`, bounded retries/attempts, and structured `RoutingAuditLog`.
- CLI (`score`, `plan`, `verify`, `check-update`, `feedback`) with redacted GitHub issue URLs and neutral stderr cross-hints for unsupported document inputs.
- Reproducible seeded benchmark suite (`scripts/benchmark.mjs`, `docs/BENCHMARK.md`) and red-team test suite.
