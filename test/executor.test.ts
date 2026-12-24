import { describe, expect, it } from "vitest";
import {
  CircuitBreaker,
  createRouter,
  DEFAULT_REFERENCE_MODELS,
  ProviderHttpError,
  routeAndExecute,
} from "../src/index.js";
import type { ProviderAdapter, ProviderKind, RouterConfig } from "../src/index.js";

describe("CircuitBreaker", () => {
  it("opens after threshold failures, closes after cooldown, and resets cleanly", () => {
    let clock = 1000;
    const breaker = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 5000 }, () => clock);
    expect(breaker.isOpen("m1")).toBe(false);
    breaker.recordFailure("m1");
    expect(breaker.isOpen("m1")).toBe(false);
    breaker.recordFailure("m1");
    expect(breaker.isOpen("m1")).toBe(true);
    expect(breaker.getState("m1").consecutiveFailures).toBe(2);

    clock += 5001;
    expect(breaker.isOpen("m1")).toBe(false);
    breaker.recordFailure("m1");
    breaker.recordSuccess("m1");
    expect(breaker.getState("m1").consecutiveFailures).toBe(0);

    breaker.recordFailure("m2");
    breaker.reset("m2");
    expect(breaker.getState("m2").consecutiveFailures).toBe(0);
    breaker.recordFailure("m3");
    breaker.reset();
    expect(breaker.getState("m3").consecutiveFailures).toBe(0);
  });
});

describe("routeAndExecute & createRouter", () => {
  it("completes via Tier 0 deterministic bypass with zero LLM cost", async () => {
    const res = await routeAndExecute(
      { models: DEFAULT_REFERENCE_MODELS },
      { prompt: "csv-row", signals: { inputChars: 100, deterministicEligible: true } },
      { deterministicHandler: () => '{"ok":true}' },
    );
    expect(res.ok).toBe(true);
    expect(res.auditLog.finalOutcome).toBe("deterministic-bypass");
    expect(res.auditLog.selectedModelId).toBe("tier0-deterministic");
    expect(res.auditLog.totalEstimatedCostUsd).toBe(0);
  });

  it("escalates from Tier 1 to Tier 2 when accounting debit=credit verifier fails", async () => {
    const mockAdapters = new Map<ProviderKind, ProviderAdapter>([
      [
        "ollama",
        {
          kind: "ollama",
          async invoke(model) {
            return {
              content: JSON.stringify({ debits: 100, credits: 90 }),
              modelId: model.id,
              provider: model.provider,
              inputTokens: 200,
              outputTokens: 30,
              latencyMs: 40,
            };
          },
        },
      ],
      [
        "openai-compatible",
        {
          kind: "openai-compatible",
          async invoke(model) {
            return {
              content: JSON.stringify({ debits: 100, credits: 100 }),
              modelId: model.id,
              provider: model.provider,
              inputTokens: 200,
              outputTokens: 30,
              latencyMs: 85,
            };
          },
        },
      ],
    ]);

    const config: RouterConfig = {
      models: DEFAULT_REFERENCE_MODELS.filter((m) => m.id === "tier1-local-ollama" || m.id === "tier2-balanced-cloud"),
      adapters: mockAdapters,
    };

    const res = await routeAndExecute(
      config,
      { prompt: "Extract trial balance", signals: { estimatedInputTokens: 200 } },
      {
        verifier(response) {
          const parsed = JSON.parse(response.content) as { debits: number; credits: number };
          return parsed.debits === parsed.credits
            ? { ok: true }
            : { ok: false, reason: `Unbalanced: ${parsed.debits} != ${parsed.credits}` };
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.auditLog.selectedModelId).toBe("tier2-balanced-cloud");
    expect(res.auditLog.attempts).toHaveLength(2);
    expect(res.auditLog.attempts[0]?.outcome).toBe("verification-failed");
    expect(res.auditLog.attempts[1]?.outcome).toBe("success");
  });

  it("retries transient provider errors then opens circuit breaker and skips on next call", async () => {
    let calls = 0;
    const flakyOllama: ProviderAdapter = {
      kind: "ollama",
      async invoke() {
        calls += 1;
        throw new ProviderHttpError("HTTP 503", true, 503);
      },
    };
    const healthyCloud: ProviderAdapter = {
      kind: "openai-compatible",
      async invoke(model) {
        return {
          content: "recovered",
          modelId: model.id,
          provider: model.provider,
          inputTokens: 100,
          outputTokens: 20,
          latencyMs: 60,
        };
      },
    };

    const router = createRouter({
      models: DEFAULT_REFERENCE_MODELS.slice(1, 4).filter((m) => m.id !== "tier1-local-vllm-vision"),
      circuitBreaker: { failureThreshold: 2, cooldownMs: 30_000 },
      maxRetriesPerModel: 1,
      adapters: new Map<ProviderKind, ProviderAdapter>([
        ["ollama", flakyOllama],
        ["openai-compatible", healthyCloud],
      ]),
    });

    const first = await router.execute({ prompt: "hello", signals: { estimatedInputTokens: 100 } });
    expect(first.ok).toBe(true);
    expect(calls).toBe(2);
    expect(router.circuitBreaker.isOpen("tier1-local-ollama")).toBe(true);

    const second = await router.execute({ prompt: "hello again", signals: { estimatedInputTokens: 100 } });
    expect(second.ok).toBe(true);
    expect(calls).toBe(2);
    expect(second.auditLog.attempts[0]?.outcome).toBe("skipped-circuit-open");
    expect(router.estimateCost("tier2-balanced-cloud", { estimatedInputTokens: 1000 })).toBeGreaterThan(0);
    expect(router.estimateCost("missing", {})).toBeNull();
    expect(router.plan({ estimatedInputTokens: 100 }).candidates.length).toBeGreaterThan(0);
  });

  it("returns structured failure on invalid config or no eligible models", async () => {
    const bad = await routeAndExecute({ models: [] }, { prompt: "x", signals: {} });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("Invalid router config");

    const none = await routeAndExecute(
      { models: DEFAULT_REFERENCE_MODELS },
      { prompt: "x", signals: { estimatedInputTokens: 9_999_999 } },
    );
    expect(none.ok).toBe(false);
    expect(none.error).toContain("No eligible models");
  });
});
