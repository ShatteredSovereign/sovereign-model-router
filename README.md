# sovereign-model-router

[![CI](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/ci.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/ci.yml)
[![PR Gate](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/pr-gate.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-model-router/actions/workflows/pr-gate.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Zero-dependency TypeScript LLM model router with deterministic complexity scoring, local-only privacy enforcement, and verify-then-escalate execution for Grok Build and Node.js.

![sovereign-model-router terminal demo](docs/demo.gif)

## Why This Exists

Sending every extraction, classification, or reconciliation task straight to a frontier model wastes budget and leaks sensitive documents when a local parser or local GPU model would have succeeded. `sovereign-model-router` separates routing into three deterministic stages:

1. **Score & Plan (`scoreTaskComplexity`, `planRoute`):** Deterministically scores task volume, vision/multimodal needs, strict schema or math/accounting invariants, and multi-step reasoning, then ranks eligible models across four tiers:
   - **Tier 0 (Deterministic / No-LLM):** local parser or rule engine bypass
   - **Tier 1 (Local / Fast / Cheap):** local GPU servers (Ollama, vLLM, llama.cpp, OpenAI-compatible loopback) or low-cost models
   - **Tier 2 (Balanced):** mid-tier structured extraction and reasoning models
   - **Tier 3 (Frontier Reasoning):** high-capability models reserved for ambiguous tasks or failed-verification escalations
2. **Enforce Hard Constraints:** `localOnly: true` blocks non-local models and also rejects models claiming `local: true` whose endpoint resolves outside loopback or RFC1918 private networks. Hard caps enforce `maxCostUsd`, `maxLatencyMs`, context windows, and required capabilities.
3. **Verify-Then-Escalate (`routeAndExecute`):** Tries the cheapest eligible candidate first, runs a caller-supplied deterministic verifier (for example, JSON schema validation or debit=credit tie-out), and escalates to the next tier only on verification failure or transient provider errors (429, 5xx, timeout), with bounded retries, per-model circuit breakers, and a structured `RoutingAuditLog`.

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

## CLI Usage

```bash
# Score task complexity deterministically
npx sovereign-model-router score --tokens 12000 --schema --math

# Dry-run routing plan with local-only privacy enforcement
npx sovereign-model-router plan --tokens 2000 --local-only

# Plan against a custom router config file as JSON
npx sovereign-model-router plan --config router.json --input signals.json --json

# Validate a router configuration file
npx sovereign-model-router verify router.json

# Manual-only npm registry update check (never runs automatically)
npx sovereign-model-router check-update

# Explicit opt-in self-update (global installs only; local/npx prints the exact upgrade command)
sovereign-model-router update --dry-run
sovereign-model-router update

# Generate a redacted pre-filled GitHub issue URL
npx sovereign-model-router feedback --bug --title "Adapter timeout"
```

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

- Built-in ceilings: `intern`/`bookkeeper` -> `fast`; `staff_accountant`/`senior_accountant` -> `standard`; `manager`/`partner`/`owner` -> `frontier_reasoning`. `local_only` additionally restricts routing to local models.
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

All built-in adapters use native Node.js `fetch` with explicit `AbortController` timeouts and streaming `maxResponseBytes` caps. Pure library functions never read `process.env` implicitly; pass API keys and endpoints explicitly in `ModelProfile`.

- `deterministic` (Tier 0 local handler hook)
- `openai-compatible` (OpenAI, vLLM, llama.cpp, LM Studio, OpenRouter, Together)
- `xai` (xAI Grok)
- `anthropic` (Claude `/v1/messages`)
- `gemini` (Google Gemini `generateContent`)
- `ollama` (Local Ollama `/api/chat`)
- `custom` (register your own `ProviderAdapter` via `RouterConfig.adapters`)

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

`sovereign-model-router` is the **BYOK AI** model router for the Infinite Systems Sovereign Suite. You bring your own API keys. The router scores each task, applies your constraints, and escalates only when verification fails.

- [Infinite Systems home](https://infinitesystems.org)
- [Open-source packages](https://infinitesystems.org/open-source)
- [Live interactive browser sandboxes](https://infinitesystems.org/demo) (no signup required)
- [Scale x Module pricing](https://infinitesystems.org/pricing)

## Support

- Star on GitHub: https://github.com/ShatteredSovereign/sovereign-model-router
- Report a bug or request a feature: `sovereign-model-router feedback --bug` or [GitHub Issues](https://github.com/ShatteredSovereign/sovereign-model-router/issues)
