# sovereign-model-router

[![CI](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/ci.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/ci.yml)
[![PR Gate](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/pr-gate.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/pr-gate.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Zero-dependency TypeScript BYOK LLM model router for OpenAI, Anthropic, xAI, and Gemini, with deterministic complexity scoring and verify-then-escalate execution for Grok Build and Node.js.

![sovereign-model-router terminal demo](docs/demo.gif)

## Why This Exists

Sending every extraction, classification, or reconciliation task straight to a frontier model wastes budget. `sovereign-model-router` is **BYOK out of the box**: you supply API keys for OpenAI, Anthropic, xAI, and Gemini, and the router scores each task, applies your constraints, and escalates only when verification fails.

Routing has three deterministic stages:

1. **Score & Plan (`scoreTaskComplexity`, `planRoute`):** Deterministically scores task volume, vision/multimodal needs, strict schema or math/accounting invariants, and multi-step reasoning, then ranks eligible models across four tiers:
   - **Tier 0 (Deterministic / No-LLM):** parser or rule engine bypass
   - **Tier 1 (Fast / Cheap):** low-cost BYOK models
   - **Tier 2 (Balanced):** mid-tier structured extraction and reasoning models
   - **Tier 3 (Frontier Reasoning):** high-capability models reserved for ambiguous tasks or failed-verification escalations
2. **Enforce Hard Constraints:** optional `localOnly: true` restricts routing to profiles whose endpoint is loopback or RFC1918. Hard caps enforce `maxCostUsd`, `maxLatencyMs`, context windows, and required capabilities.
3. **Verify-Then-Escalate (`routeAndExecute`):** Tries the cheapest eligible candidate first, runs a caller-supplied deterministic verifier (for example, JSON schema validation or debit=credit tie-out), and escalates to the next tier only on verification failure or transient provider errors (429, 5xx, timeout), with bounded retries, per-model circuit breakers, and a structured `RoutingAuditLog`.

Custom adapters and self-hosted endpoints are available via consultation at `inquiries@infinitesystems.org`.

## Install

```bash
npm install sovereign-model-router
```

Requires Node.js `>= 22.12.0`. Zero runtime dependencies.

## Quick Start (Library)

```ts
import {
  createRouter,
  DEFAULT_REFERENCE_MODELS,
  planRoute,
} from "sovereign-model-router";

// 1. Deterministic dry-run routing decision
const decision = planRoute(DEFAULT_REFERENCE_MODELS, {
  estimatedInputTokens: 6_000,
  requiresStrictSchema: true,
  requiresMathInvariants: true,
  localOnly: false,
});

console.log(decision.selectedTier, decision.candidates.map((c) => c.model.id));

// 2. Verify-then-escalate execution with an accounting tie-out verifier
const router = createRouter({
  models: DEFAULT_REFERENCE_MODELS,
  circuitBreaker: { failureThreshold: 3, cooldownMs: 60_000 },
});

const result = await router.execute(
  {
    prompt: "Extract debits and credits as JSON.",
    signals: { estimatedInputTokens: 1_200, requiresStrictSchema: true },
    responseFormat: "json",
  },
  {
    verifier(response) {
      const data = JSON.parse(response.content) as { debits: number; credits: number };
      return data.debits === data.credits
        ? { ok: true }
        : { ok: false, reason: `Unbalanced ledger: ${data.debits} != ${data.credits}` };
    },
  },
);

console.log(result.ok, result.auditLog.selectedModelId, result.auditLog.totalEstimatedCostUsd);
```

Pass BYOK credentials explicitly on each `ModelProfile.apiKey`. Library code never reads `process.env`.

## CLI Usage

```bash
# Score task complexity deterministically
npx sovereign-model-router score --tokens 12000 --schema --math

# Dry-run routing plan
npx sovereign-model-router plan --tokens 2000

# Plan against a custom router config file as JSON
npx sovereign-model-router plan --config router.json --input signals.json --json

# Validate a router configuration file
npx sovereign-model-router verify router.json

# Manual-only update check (never runs automatically; no background phone-home)
npx sovereign-model-router check-update
npx sovereign-model-router check-update --changelog CHANGELOG.md
npx sovereign-model-router check-update --manifest releases.json

# Dismissible What's New notes (local state only; vault/secret paths are refused)
npx sovereign-model-router whats-new
npx sovereign-model-router whats-new --dismiss --state ./whats-new.json

# Explicit opt-in self-update (global installs only; local/npx prints the exact upgrade command)
sovereign-model-router update --dry-run
sovereign-model-router update

# Generate a redacted pre-filled GitHub issue URL
npx sovereign-model-router feedback --bug --title "Adapter timeout"

# Offline Ed25519 license status, activation, and deactivation (never phones home)
npx sovereign-model-router license status
npx sovereign-model-router license activate --key "SOV1.<payload>.<signature>"
npx sovereign-model-router license deactivate

# Loopback local UI (binds 127.0.0.1 only; --no-open for headless/CI)
npx smr ui --no-open
npx sovereign-model-router ui --port 8787 --no-open
```

Unknown CLI flags, short flags such as `-Z`, invalid subcommands, missing flag values, and trailing arguments after `--help` or `--version` exit `2` and print a usage hint on stderr.

## Offline License Verification

`license status`, `license activate`, and `license deactivate` verify `SOV1.<payload>.<signature>` keys with Node `crypto` Ed25519. Verification uses the embedded Infinite Systems LLC production public key by default. `--public-key-file` or `SOVEREIGN_LICENSE_PUBLIC_KEY` override that key for tests and air-gapped custom keys. Activation writes a local PII-free `license-activation.json` file and never contacts a license server.

Accepted product SKUs:

- Standalone `sovereign-model-router`
- Full Scale Bundle `sovereign-suite` at Personal (`core`, 1 seat), Business (`standard`, 3 seats), Solo CPA (`complex`, 3 seats), and Multi-Partner Firm (`full-practice`, up to 10 seats)

Paid keys include a 2-Year Early Adopter Update Guarantee derived from `issuedAt`. After that window, the installed snapshot remains usable (perpetual fallback) and critical patches on the signed `snapshot_branch` stay entitled.

## Local UI

`smr ui` starts a detached loopback server on `127.0.0.1` with an ephemeral port or `--port`. Each process gets a random session token and CSRF token. Mutating endpoints require same-origin `Origin`/`Referer` plus the CSRF token. `POST /api/shutdown` stops the server. `--no-open` skips launching a browser.

The UI has three tabs:

- **BYOK Provider Configuration** for OpenAI, Anthropic, Google Gemini, and xAI. Stored keys are masked on display and never echoed or logged. Custom self-hosted or local adapters are available via consultation at `inquiries@infinitesystems.org`.
- **Routing Policy & Budget Guard** for session/daily caps, tier budgets, circuit breaker settings, and the cost ledger summary.
- **License & Updates** for Community / Free vs Activated status, seats, updates-until date, perpetual fallback notice, offline SOV1 activation, and a manual Check for Updates / What's New delta.

## Owner Role and Seat Model Tier Policies

`SeatPolicyEngine` lets firm owners cap which model tiers each seat role may use. Enforcement runs before any model is selected or provider called.

```ts
import { SeatPolicyEngine, createByokSession, DEFAULT_REFERENCE_MODELS } from "sovereign-model-router";

const seatPolicy = new SeatPolicyEngine({
  seats: [
    { seatId: "owner-1", role: "owner" },
    { seatId: "book-1", role: "bookkeeper", dailyCapCents: 200 },
  ],
});
const session = createByokSession({ routerConfig: { models: DEFAULT_REFERENCE_MODELS }, seatPolicy });

// Throws TierPolicyDeniedError (code TIER_POLICY_DENIED) before any provider call.
await session.execute({ intent: "complex-reconcile", prompt: "...", seatId: "book-1", requestedModel: "tier3-frontier-reasoning" });
```

- Built-in ceilings: `intern`/`bookkeeper` -> `fast`; `staff_accountant`/`senior_accountant` -> `standard`; `manager`/`partner`/`owner` -> `frontier_reasoning`. `local_only` additionally restricts routing to loopback or RFC1918 endpoints.
- A partner or owner can grant a temporary elevation with `grantOverride({ seatId, maxTier, expiresAt, grantedBySeatId, reason, clientId?, engagementId? })`. A client-scoped override never applies to another client or to a request without that client.
- When a seat policy engine is configured, a request that carries `seatId`, `role`, or `requestedModel` is checked. Requests without a registered `seatId` are denied. Requests that carry none of those fields keep the previous routing behavior.

```bash
sovereign-model-router policy register-seat --seat owner-1 --role owner
sovereign-model-router policy register-seat --seat book-1 --role bookkeeper
sovereign-model-router policy check --seat book-1 --model tier3-frontier-reasoning   # exit 3 when denied
sovereign-model-router policy grant-override --seat book-1 --tier frontier_reasoning --expires 2026-12-27T00:00:00Z --granted-by owner-1 --reason "review crunch" --client client-a
sovereign-model-router policy revoke-override --override ovr-1 --revoked-by owner-1
sovereign-model-router policy inspect --seat book-1
```

Policy state defaults to `.sovereign-model-router-policy.json` (override with `--state`).

## Built-In Provider Adapters

All built-in adapters use native Node.js `fetch` with explicit `AbortController` timeouts and streaming `maxResponseBytes` caps. Pure library functions never read `process.env` implicitly; pass API keys and endpoints explicitly in `ModelProfile`. Missing or rejected BYOK keys fail closed with a clear error. Keys are redacted from thrown errors, audit logs, and CLI diagnostics.

- `openai` (OpenAI Chat Completions)
- `anthropic` (Claude `/v1/messages`)
- `xai` (xAI Grok)
- `gemini` (Google Gemini `generateContent`; key sent as `x-goog-api-key`, never in the URL)
- `openai-compatible` / `openrouter` (OpenAI-compatible HTTPS APIs)
- `custom` (OpenAI-compatible custom endpoint via `customBaseUrl`, optional headers, and per-model `timeoutMs`)
- `deterministic` (Tier 0 handler hook)

### Custom OpenAI-compatible endpoints

```ts
const customModel = {
  id: "contract-llm",
  name: "Contracted gateway",
  provider: "custom",
  tier: 2,
  local: false,
  customBaseUrl: "https://llm.examplecorp.com/v1",
  apiKey: "<YOUR_API_KEY>", // host app supplies the key; the library never reads process.env
  headers: { "x-tenant": "acme" },
  timeoutMs: 20_000,
  modelId: "gateway-model",
  capabilities: ["text", "json-schema"],
  maxContextTokens: 32_768,
  inputCostPer1kUsd: 0.001,
  outputCostPer1kUsd: 0.002,
  estimatedLatencyMs: 800,
};
```

The custom adapter enforces HTTPS by default and a fail-closed SSRF guard that blocks non-HTTP(S) schemes plus private, loopback, link-local, and metadata destinations. Contracted self-hosted deployments may set `allowPrivateNetwork: true` and, only when required, `allowInsecureHttp: true`. Contact `inquiries@infinitesystems.org` for custom endpoint integration.

## Benchmark Highlights

From [docs/BENCHMARK.md](docs/BENCHMARK.md) (seed `20261224`, Node `v24.24.0`, reproduce with `npm run build && npm run benchmark`):

- **Deterministic routing throughput:** `202,392` routes/sec (10,000 `planRoute` calls in 49.41 ms, peak RSS 62.7 MB).
- **Verify-then-escalate cost simulation (1,000 accounting tasks):** **84.3% cost reduction** vs always-frontier ($3.4930 routed vs $22.2919 always-frontier), with 293 tasks escalated after deterministic verification failures.

## Limits and Known Gaps

- Complexity scoring is intentionally heuristic and deterministic rather than learned; tune `minTier`, `maxTier`, or `requiredCapabilities` when domain-specific tasks need overrides.
- `localOnly: true` validates endpoint hostnames (loopback and RFC1918 IPv4 literals), not DNS resolution of arbitrary hostnames that might point to external servers or local proxies that forward externally.
- Streaming token-by-token responses are out of scope for v0.1; all built-in adapters execute bounded request/response JSON calls.
- Seat policy trusts the `seatId` supplied by the host application; authenticating which seat is making a request is the host firm server's responsibility. The engine state (seats, overrides, audit log) is in-memory unless persisted by the caller or the CLI state file.
- `CircuitBreaker` state is in-memory per process; distributed multi-worker deployments should share breaker state externally if needed.

## Documentation

- [Architecture](ARCHITECTURE.md)
- [Benchmark Report](docs/BENCHMARK.md)
- [Security Policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Part of Infinite Systems

`sovereign-model-router` is the **BYOK AI** model router for the Infinite Systems Sovereign Suite. You bring your own API keys for OpenAI, Anthropic, xAI, and Gemini. The router scores each task, applies your constraints, and escalates only when verification fails. Custom adapters and self-hosted endpoints are available via consultation at `inquiries@infinitesystems.org`.

- [Infinite Systems home](https://infinitesystems.org)
- [Open-source packages](https://infinitesystems.org/open-source)
- [Live interactive browser sandboxes](https://infinitesystems.org/demo) (no signup required)
- [Scale x Module pricing](https://infinitesystems.org/pricing)

## Support

- Star on GitHub: https://github.com/ShatteredSovereign/sovereign-model-router
- Report a bug or request a feature: `sovereign-model-router feedback --bug` or [GitHub Issues](https://github.com/ShatteredSovereign/sovereign-model-router/issues)
- Custom endpoint integration: `inquiries@infinitesystems.org`
