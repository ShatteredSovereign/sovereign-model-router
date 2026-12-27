# Changelog

All notable changes to `sovereign-model-router` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to Semantic Versioning.

## [Unreleased]

### Features
- Embedded Infinite Systems LLC production Ed25519 public verification key for zero-config offline `license status`, `license activate`, and `license deactivate`. `--public-key-file` and `SOVEREIGN_LICENSE_PUBLIC_KEY` still override the embedded key for tests and air-gapped custom keys.
- PII-free `license-activation.json` persistence of the verified `SOV1` token plus tier, seats, modules, updatesUntil, issuedAt, and activatedAt. Buyer email, TIN, SSN, and private keys are never stored.
- CSRF-protected `GET`/`POST`/`DELETE /api/license` on the loopback UI, with a License & Updates panel for Community / Free vs Activated status, offline key activation, and clear error feedback.
- Offline Ed25519 license verification (`SOV1` keys) for the standalone `sovereign-model-router` SKU and the four `sovereign-suite` scales, including the 2-Year Early Adopter Update Guarantee and perpetual snapshot fallback. CLI: `license status` and `license activate`. Verification never phones home.
- Hardened loopback local UI (`smr ui` / `sovereign-model-router ui`) bound strictly to `127.0.0.1`, with a per-session auth token, CSRF/Origin checks on mutating endpoints, `/api/shutdown`, and `--no-open`. Tabs cover BYOK provider keys (masked), routing policy and budget guard, and license/updates.
- Structured Keep a Changelog notes grouped as Features, Bug fixes, and Tax-law updates.
- User-initiated `check-update` compares the installed version against a local `CHANGELOG.md` or a caller-specified `--changelog` / `--manifest` file and prints a multi-version delta grouped by Features, Bug fixes, and Tax-law updates. The command never runs on startup and never phones home in the background.
- Dismissible `whats-new` / `whats-new --dismiss` stores the last seen version in a user-chosen state file and refuses vault or secret directories.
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
- Package positioning is BYOK out of the box for OpenAI, Anthropic, xAI, and Gemini. Custom adapters and self-hosted endpoints are available via consultation at `inquiries@infinitesystems.org`.
- `--help` and `--version` are accepted on every subcommand, including `check-update`, `update`, and `whats-new`.

### Bug fixes
- CLI fail-closed parsing: unknown flags, short flags such as `-Z`, missing flag values, invalid numeric/tier values (`NaN`, `Infinity`, negatives, non-numeric strings), invalid subcommands, and trailing arguments after `--help`/`--version` now exit `2` with a stderr usage hint.
- `--input` TaskSignals JSON is schema-validated so non-boolean `localOnly` and invalid budgets cannot silently disable privacy or cost caps.
- `verify` rejects invalid `circuitBreaker` thresholds and prototype keys on the config object.
- Policy state load/save refuses symlink paths (FM-031), matching config and signal file reads.
- Config, signal, policy, and provider JSON is rejected when malformed, truncated, NUL-bearing, or nested beyond 32 levels.
- CLI and library file paths reject NUL bytes and encoded traversal sequences while still accepting explicit user-provided relative paths.
- Execution rejects NUL or oversized prompts, system prompts, and image payloads before any provider call.
- Unknown provider kinds are filtered from routing and rejected by config validation; adapter lookup throws instead of falling back to another provider.
- Built CLI binary tests rebuild `dist/` through Node and the local TypeScript compiler, so coverage runs on Windows without spawning `npm`.
- BYOK adapters fail closed when API keys are missing, too short, or rejected with HTTP 401/403.
- API keys and credential headers are redacted from provider errors, audit logs, and CLI diagnostics.
- Requests that claim a role without a registered `seatId` are denied, so a lower-tier seat cannot elevate itself by naming a higher role.

### Tax-law updates
- None in this release.

## [0.3.0] - 2026-12-27

- Clean Alpha release. Includes the embedded production Ed25519 key for zero-config offline licensing and the Wave 1-3 fresh-buyer fixes.

## [0.2.0] - 2026-12-24

### Features
- Zero-telemetry offline build-age hint on interactive stderr once a build is >90 days old (baked `TOOL_RELEASE_DATE`; silent in CI, pipes, `--json`, `--quiet`, and `NO_UPDATE_NOTIFIER`; zero network calls or state files).
- Explicit opt-in `update [--dry-run] [--json]` and `check-update --apply [--dry-run] [--json]` commands that upgrade global installs without a shell and never modify local `node_modules` or source checkouts.

### Bug fixes
- None in this release.

### Tax-law updates
- None in this release.

## [0.1.1] - 2026-12-24

### Features
- None in this release.

### Bug fixes
- Patch release with no code or behavior changes beyond the version number. It lets the GitHub Actions release workflow publish to npm through OIDC Trusted Publishing, with provenance.

### Tax-law updates
- None in this release.

## [0.1.0] - 2026-12-24

### Features
- Deterministic complexity scorer (`scoreTaskComplexity`) and candidate planner (`planRoute`) across Tiers 0, 1, 2, and 3.
- Hard privacy enforcement for `localOnly: true` (blocks non-local models and spoofed non-loopback/non-private endpoints).
- Zero-dependency BYOK provider adapters (`deterministic`, `openai`, `openai-compatible`, `xai`, `anthropic`, `gemini`, `custom`) using native `fetch` with `AbortController` timeouts and streaming `maxResponseBytes` caps.
- Verify-then-escalate execution harness (`routeAndExecute`, `createRouter`) with per-model `CircuitBreaker`, bounded retries/attempts, and structured `RoutingAuditLog`.
- CLI (`score`, `plan`, `verify`, `check-update`, `feedback`) with redacted GitHub issue URLs and neutral stderr cross-hints for unsupported document inputs.
- Reproducible seeded benchmark suite (`scripts/benchmark.mjs`, `docs/BENCHMARK.md`) and red-team test suite.

### Bug fixes
- None in this release.

### Tax-law updates
- None in this release.
