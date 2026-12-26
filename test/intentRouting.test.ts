import { describe, expect, it } from "vitest";
import {
  buildSignalsForIntent,
  DEFAULT_INTENT_TIER_MAP,
  planRouteForIntent,
  resolveIntentTier,
} from "../src/index.js";
import type { ModelProfile, RouterConfig, TaskIntent } from "../src/index.js";

const SIX_PROVIDER_MODELS: readonly ModelProfile[] = [
  {
    id: "local-ollama",
    name: "Local Ollama",
    provider: "ollama",
    tier: 1,
    local: true,
    endpoint: "http://127.0.0.1:11434/api/chat",
    modelId: "qwen2.5:7b",
    capabilities: ["text", "json-schema"],
    maxContextTokens: 32_000,
    inputCostPer1kUsd: 0,
    outputCostPer1kUsd: 0,
    estimatedLatencyMs: 250,
    priority: 50,
  },
  {
    id: "fast-gemini",
    name: "Gemini Flash",
    provider: "gemini",
    tier: 1,
    local: false,
    modelId: "gemini-2.5-flash",
    capabilities: ["text", "json-schema", "long-context"],
    maxContextTokens: 128_000,
    inputCostPer1kUsd: 0.00015,
    outputCostPer1kUsd: 0.0006,
    estimatedLatencyMs: 400,
    priority: 60,
  },
  {
    id: "balanced-openai",
    name: "OpenAI Mini",
    provider: "openai",
    tier: 2,
    local: false,
    modelId: "gpt-4.1-mini",
    capabilities: ["text", "vision", "json-schema", "tool-calling", "math-accounting"],
    maxContextTokens: 128_000,
    inputCostPer1kUsd: 0.0004,
    outputCostPer1kUsd: 0.0016,
    estimatedLatencyMs: 900,
    priority: 55,
  },
  {
    id: "frontier-anthropic",
    name: "Anthropic Opus",
    provider: "anthropic",
    tier: 3,
    local: false,
    modelId: "claude-opus-4-5",
    capabilities: ["text", "vision", "json-schema", "tool-calling", "long-context", "math-accounting"],
    maxContextTokens: 200_000,
    inputCostPer1kUsd: 0.015,
    outputCostPer1kUsd: 0.075,
    estimatedLatencyMs: 2400,
    priority: 80,
  },
];

const ROUTER_CONFIG: RouterConfig = { models: SIX_PROVIDER_MODELS };

describe("intent-aware tiered routing", () => {
  it("maps support-chat, qa-help, and bulk-classify to fast-cheap and never escalates to frontier", () => {
    expect(DEFAULT_INTENT_TIER_MAP.get("support-chat")).toBe("fast-cheap");
    expect(DEFAULT_INTENT_TIER_MAP.get("qa-help")).toBe("fast-cheap");
    expect(DEFAULT_INTENT_TIER_MAP.get("bulk-classify")).toBe("fast-cheap");
    expect(DEFAULT_INTENT_TIER_MAP.get("extract-document")).toBe("balanced");
    expect(DEFAULT_INTENT_TIER_MAP.get("complex-reconcile")).toBe("frontier");

    const chatPlan = planRouteForIntent(ROUTER_CONFIG, "support-chat", {
      requiresMultiStepReasoning: true,
      minTier: 3,
      maxTier: 3,
    });
    expect(chatPlan.tierName).toBe("fast-cheap");
    expect(chatPlan.effectiveSignals.maxTier).toBe(1);
    expect(chatPlan.effectiveSignals.minTier).toBe(1);
    expect(chatPlan.decision.candidates.every((c) => c.model.tier <= 1)).toBe(true);
    expect(chatPlan.decision.candidates.some((c) => c.model.id === "frontier-anthropic")).toBe(false);
  });

  it("routes support-chat and qa-help strictly to local-free when preferLocalForSupportChat is enabled", () => {
    const policy = { preferLocalForSupportChat: true };
    const helpPlan = planRouteForIntent(ROUTER_CONFIG, "qa-help", {}, policy);
    expect(helpPlan.tierName).toBe("local-free");
    expect(helpPlan.effectiveSignals.localOnly).toBe(true);
    expect(helpPlan.decision.candidates.map((c) => c.model.id)).toEqual(["local-ollama"]);

    const extractPlan = planRouteForIntent(ROUTER_CONFIG, "extract-document", {}, policy);
    expect(extractPlan.tierName).toBe("balanced");
    expect(extractPlan.effectiveSignals.requiresStrictSchema).toBe(true);
    expect(extractPlan.decision.candidates.every((c) => c.model.tier <= 2)).toBe(true);
  });

  it("routes complex-reconcile to frontier with math and reasoning hints", () => {
    const plan = planRouteForIntent(ROUTER_CONFIG, "complex-reconcile");
    expect(plan.tierName).toBe("frontier");
    expect(plan.effectiveSignals.requiresMathInvariants).toBe(true);
    expect(plan.effectiveSignals.requiresMultiStepReasoning).toBe(true);
    expect(plan.decision.candidates.some((c) => c.model.id === "frontier-anthropic")).toBe(true);
  });

  it("honors explicit per-intent policy overrides and preserves caller tighter maxTier", () => {
    const policy = {
      intentTierOverrides: new Map<TaskIntent, "balanced">([["bulk-classify", "balanced"]]),
    };
    expect(resolveIntentTier("bulk-classify", policy)).toBe("balanced");
    const signals = buildSignalsForIntent("extract-document", { maxTier: 1 });
    expect(signals.maxTier).toBe(1);
    expect(signals.minTier).toBe(1);
  });

  it("fails closed on unknown intents or unknown override tier names", () => {
    expect(() => resolveIntentTier("not-an-intent" as TaskIntent)).toThrow(RangeError);
    expect(() =>
      resolveIntentTier("support-chat", {
        intentTierOverrides: new Map([["support-chat", "ultra" as "frontier"]]),
      }),
    ).toThrow(RangeError);
  });
});
