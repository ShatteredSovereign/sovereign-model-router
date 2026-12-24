import { describe, expect, it } from "vitest";
import {
  DEFAULT_REFERENCE_MODELS,
  estimateRequestCostUsd,
  planRoute,
  scoreTaskComplexity,
} from "../src/index.js";
import type { ModelProfile } from "../src/index.js";

describe("scoreTaskComplexity", () => {
  it("scores simple text tasks at Tier 1 with baseline score 0", () => {
    const score = scoreTaskComplexity({ inputChars: 400 });
    expect(score.totalScore).toBe(0);
    expect(score.recommendedTier).toBe(1);
    expect(score.reasons[0]).toContain("Baseline simple text task");
  });

  it("recommends Tier 0 when deterministicEligible and low complexity", () => {
    const score = scoreTaskComplexity({ inputChars: 200, deterministicEligible: true });
    expect(score.recommendedTier).toBe(0);
  });

  it("escalates to Tier 2 on moderate volume + strict schema + math invariants", () => {
    const score = scoreTaskComplexity({
      estimatedInputTokens: 5_000,
      pageCount: 6,
      requiresStrictSchema: true,
      requiresMathInvariants: true,
    });
    expect(score.volumeScore).toBe(15);
    expect(score.invariantScore).toBe(25);
    expect(score.totalScore).toBe(40);
    expect(score.recommendedTier).toBe(2);
  });

  it("escalates to Tier 3 on extreme volume + vision + multi-step reasoning, clamped at 100", () => {
    const score = scoreTaskComplexity({
      estimatedInputTokens: 80_000,
      pageCount: 40,
      requiresVision: true,
      requiresStrictSchema: true,
      requiresMathInvariants: true,
      requiresMultiStepReasoning: true,
    });
    expect(score.volumeScore).toBe(35);
    expect(score.multimodalScore).toBe(25);
    expect(score.invariantScore).toBe(25);
    expect(score.reasoningScore).toBe(25);
    expect(score.totalScore).toBe(100);
    expect(score.recommendedTier).toBe(3);
  });

  it("handles large volume band (16k tokens)", () => {
    const score = scoreTaskComplexity({ estimatedInputTokens: 20_000 });
    expect(score.volumeScore).toBe(20);
  });
});

describe("estimateRequestCostUsd", () => {
  it("computes USD cost accurately from input and output token rates", () => {
    const model = DEFAULT_REFERENCE_MODELS[3] as ModelProfile;
    const cost = estimateRequestCostUsd(model, {
      estimatedInputTokens: 10_000,
      estimatedOutputTokens: 1_000,
    });
    expect(cost).toBeCloseTo(0.0056, 6);
  });
});

describe("planRoute", () => {
  it("selects Tier 0 deterministic bypass when deterministicEligible is true", () => {
    const decision = planRoute(DEFAULT_REFERENCE_MODELS, {
      inputChars: 500,
      deterministicEligible: true,
    });
    expect(decision.deterministicBypass).toBe(true);
    expect(decision.selectedTier).toBe(0);
    expect(decision.candidates[0]?.model.id).toBe("tier0-deterministic");
  });

  it("filters out all cloud models when localOnly is true", () => {
    const decision = planRoute(DEFAULT_REFERENCE_MODELS, {
      estimatedInputTokens: 2_000,
      localOnly: true,
    });
    expect(decision.candidates.every((c) => c.model.local)).toBe(true);
    const filteredIds = decision.filteredOut.map((f) => f.modelId);
    expect(filteredIds).toContain("tier2-balanced-cloud");
    expect(filteredIds).toContain("tier3-frontier-reasoning");
  });

  it("enforces vision, math, cost, latency, context, and tier constraints", () => {
    const decision = planRoute(DEFAULT_REFERENCE_MODELS, {
      estimatedInputTokens: 50_000,
      requiresVision: true,
      requiresMathInvariants: true,
      maxCostUsd: 0.05,
      maxLatencyMs: 2_000,
      minTier: 2,
      maxTier: 2,
    });
    expect(decision.candidates.map((c) => c.model.id)).toEqual(["tier2-balanced-cloud"]);
    expect(decision.filteredOut.length).toBe(4);
  });

  it("returns empty candidates with clear reason when constraints exclude all models", () => {
    const decision = planRoute(DEFAULT_REFERENCE_MODELS, {
      estimatedInputTokens: 500_000,
      requiresVision: true,
    });
    expect(decision.candidates).toHaveLength(0);
    expect(decision.reasons[0]).toContain("No eligible models matched constraints");
  });

  it("deterministically breaks ties by cost then id", () => {
    const base = DEFAULT_REFERENCE_MODELS[1] as ModelProfile;
    const models: ModelProfile[] = [
      { ...base, id: "b-model", priority: 10 },
      { ...base, id: "a-model", priority: 10 },
    ];
    const decision = planRoute(models, { estimatedInputTokens: 1_000 });
    expect(decision.candidates.map((c) => c.model.id)).toEqual(["a-model", "b-model"]);
  });
});
