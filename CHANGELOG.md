# Changelog

All notable changes to `sovereign-model-router` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Built-in OpenAI BYOK adapter and OpenAI-compatible `custom` endpoint adapter (`customBaseUrl`, optional headers, per-model `timeoutMs`).
- Fail-closed SSRF guard and default TLS enforcement for outbound adapter URLs, with explicit `allowPrivateNetwork` / `allowInsecureHttp` opt-in for contracted self-hosted deployments.
- Owner-controlled role and seat model tier policies (`SeatPolicyEngine`): seat roles `intern`, `bookkeeper`, `staff_accountant`, `senior_accountant`, `manager`, `partner`, `owner` with built-in ceilings (`fast` for intern/bookkeeper, `standard` for staff/senior, `frontier_reasoning` for manager/partner/owner), owner-configurable ceilings, model/provider allow and deny lists, and `onExceed` (`deny` by default, optional `downgrade`).
- Temporary per-seat tier overrides, optionally scoped to one `clientId` and/or `engagementId`, with strict ISO-8601 `expiresAt`, `grantedBySeatId` (registered partner/owner only), and `reason`. Expired, revoked, malformed, or out-of-scope overrides fail closed.
- Per-seat daily (UTC day) and monthly (UTC month) spend ceilings layered with `BudgetGuard` session/daily caps.
- SHA-256 hash-chained policy audit log recording denials, downgrades, override grants/revocations, and seat budget blocks with seat, role, workstation, requested model, effective ceiling, and timestamp.
- `createByokSession({ seatPolicy })` enforces the seat policy before routing or calling any provider when a request carries `seatId`, `role`, or `requestedModel`.
- CLI: `policy inspect | check | register-seat | grant-override | revoke-override [--state <file>]`, persisting state atomically and refusing to load a tampered audit chain.
- Regression tests that invoke the built CLI binary for `--help`, `--version`, and unknown flags on every subcommand.
- Dedicated hostile-input regression tests for malformed JSON, NUL bytes, encoded path traversal, symlink escapes, invalid endpoints, oversized prompts, deep nesting, and unknown providers.

### Changed
- Package positioning is BYOK out of the box for OpenAI, Anthropic, xAI, and Gemini. Custom adapters and self-hosted endpoints are available via consultation at `inquiries@infinitesystems.org`.
- Public package keywords and benchmark tier labels describe BYOK routing for major providers rather than a local-only product story.
- `--help` and `--version` are accepted on every subcommand, including `check-update` and `update`.

### Fixed
- CLI fail-closed parsing: unknown flags, missing flag values, invalid numeric/tier values (`NaN`, `Infinity`, negatives, non-numeric strings), and trailing arguments after `--help`/`--version` now exit `2` with a stderr usage hint.
- `--input` TaskSignals JSON is schema-validated so non-boolean `localOnly` and invalid budgets cannot silently disable privacy or cost caps.
- `verify` rejects invalid `circuitBreaker` thresholds and prototype keys on the config object.
- Policy state load/save refuses symlink paths (FM-031), matching config and signal file reads.
- Config, signal, policy, and provider JSON is rejected when malformed, truncated, NUL-bearing, or nested beyond 32 levels.
- CLI and library file paths reject NUL bytes and encoded traversal sequences while still accepting explicit user-provided relative paths.
- Execution rejects NUL or oversized prompts, system prompts, and image payloads before any provider call.
- Unknown provider kinds are filtered from routing and rejected by config validation; adapter lookup throws instead of falling back to another provider.
- Built CLI binary tests rebuild `dist/` through Node and the local TypeScript compiler, so coverage runs on Windows without spawning `npm`.

### Security
- BYOK adapters fail closed when API keys are missing, too short, or rejected with HTTP 401/403.
- API keys and credential headers are redacted from provider errors, audit logs, and CLI diagnostics.
- Requests that claim a role without a registered `seatId` are denied, so a lower-tier seat cannot elevate itself by naming a higher role.
- Unknown CLI flags and hostile path/JSON/prompt inputs fail closed with typed errors and no stack traces.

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
