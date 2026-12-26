import { describe, expect, it } from "vitest";
import {
  BudgetExceededError,
  BudgetGuard,
  BYOK_COST_DISCLOSURE,
  BYOK_PROVIDER_REPORTED_DISCLOSURE,
  centsToUsd,
  DEFAULT_DAILY_CAP_CENTS,
  DEFAULT_MODEL_RATES,
  DEFAULT_RATE_TABLE_VERSION,
  DEFAULT_SESSION_CAP_CENTS,
  estimateBatchCost,
  LocalRateTable,
  MICRO_CENTS_PER_CENT,
  microCentsToCents,
} from "../src/index.js";
import type { ModelProfile } from "../src/index.js";

describe("LocalRateTable and pre-flight estimateBatchCost", () => {
  it("ships rates for all 6 BYOK providers plus $0 wildcard for ollama and deterministic", () => {
    const table = new LocalRateTable();
    expect(table.version).toBe(DEFAULT_RATE_TABLE_VERSION);
    expect(table.listRates().length).toBe(DEFAULT_MODEL_RATES.length);

    expect(table.getRate("openai", "gpt-4.1-mini")?.inputPerMillionCents).toBe(40);
    expect(table.getRate("anthropic", "claude-sonnet-4-5")?.outputPerMillionCents).toBe(1500);
    expect(table.getRate("xai", "grok-3")?.inputPerMillionCents).toBe(300);
    expect(table.getRate("gemini", "gemini-2.5-flash")?.inputPerMillionCents).toBe(15);
    expect(table.getRate("openrouter", "openai/gpt-4.1-mini")?.outputPerMillionCents).toBe(160);

    const ollamaRate = table.getRate("ollama", "any-local-llama-3.3:70b");
    expect(ollamaRate?.inputPerMillionCents).toBe(0);
    expect(ollamaRate?.outputPerMillionCents).toBe(0);
  });

  it("computes exact integer micro-cents with cached tokens and supports custom rate edits", () => {
    const table = new LocalRateTable();
    // gpt-4.1-mini: in=40c/M, out=160c/M, cached=10c/M
    // 1M in = 40c, 500k out = 80c, 250k cached = 2.5c => 122.5c => 122_500_000 micro-cents => rounds half-up to 123c
    const computed = table.computeTokenCost({
      provider: "openai",
      modelId: "gpt-4.1-mini",
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cachedInputTokens: 250_000,
    });
    expect(computed.costMicroCents).toBe(122_500_000);
    expect(computed.costCents).toBe(123);
    expect(computed.costSource).toBe("estimated");
    expect(computed.rateFound).toBe(true);
    expect(computed.disclosure).toBe(BYOK_COST_DISCLOSURE);

    // Override rate locally and verify immediate effect
    table.setRate({
      provider: "openai",
      modelId: "gpt-4.1-mini",
      inputPerMillionCents: 100,
      outputPerMillionCents: 200,
      cachedInputPerMillionCents: 0,
    });
    const overridden = table.computeTokenCost({
      provider: "openai",
      modelId: "gpt-4.1-mini",
      inputTokens: 1_000_000,
      outputTokens: 0,
    });
    expect(overridden.costCents).toBe(100);
    expect(table.removeRate("openai", "gpt-4.1-mini")).toBe(true);
    expect(table.removeRate("openai", "gpt-4.1-mini")).toBe(false);
  });

  it("marks provider-reported cost distinctly from estimated fallback and unknown models", () => {
    const table = new LocalRateTable();
    const reported = table.computeTokenCost({
      provider: "openrouter",
      modelId: "openai/gpt-4.1-mini",
      inputTokens: 1000,
      outputTokens: 500,
      providerReportedCostUsd: 0.025,
    });
    expect(reported.costSource).toBe("provider-reported");
    expect(reported.costMicroCents).toBe(2_500_000);
    expect(reported.costCents).toBe(3);
    expect(reported.disclosure).toBe(BYOK_PROVIDER_REPORTED_DISCLOSURE);

    const fallbackProfile: ModelProfile = {
      id: "custom-model",
      name: "Custom",
      provider: "custom",
      tier: 2,
      local: false,
      modelId: "custom-v1",
      capabilities: ["text"],
      maxContextTokens: 8192,
      inputCostPer1kUsd: 0.001,
      outputCostPer1kUsd: 0.002,
      estimatedLatencyMs: 500,
    };
    const fromProfile = table.computeTokenCost({
      provider: "custom",
      modelId: "custom-v1",
      inputTokens: 1_000_000,
      outputTokens: 0,
      fallbackProfile,
    });
    expect(fromProfile.rateFound).toBe(true);
    expect(fromProfile.costCents).toBe(100);
    expect(fromProfile.costSource).toBe("estimated");

    const unknown = table.computeTokenCost({
      provider: "custom",
      modelId: "unlisted-model",
      inputTokens: 10_000,
      outputTokens: 2_000,
    });
    expect(unknown.rateFound).toBe(false);
    expect(unknown.costCents).toBe(0);
    expect(unknown.costSource).toBe("estimated");
  });

  it("produces pre-flight batch cost range with mandatory disclosure and rejects invalid numbers", () => {
    const est = estimateBatchCost({
      itemCount: 100,
      avgInputTokensPerItem: 10_000,
      avgOutputTokensPerItem: 2_000,
      provider: "openai",
      modelId: "gpt-4.1-mini",
      tierName: "balanced",
      variancePct: 20,
    });
    // Per item: 10k * 40 + 2k * 160 = 400k + 320k = 720k micro-cents => 100 items = 72M micro-cents = 72 cents
    expect(est.estimatedCostCents).toBe(72);
    expect(est.minCostCents).toBe(58);
    expect(est.maxCostCents).toBe(86);
    expect(est.estimatedCostUsd).toBe(0.72);
    expect(est.tierName).toBe("balanced");
    expect(est.disclosure).toBe(BYOK_COST_DISCLOSURE);
    expect(microCentsToCents(500_000)).toBe(1);
    expect(centsToUsd(1234)).toBe(12.34);

    expect(() =>
      estimateBatchCost({
        itemCount: -1,
        avgInputTokensPerItem: 100,
        avgOutputTokensPerItem: 50,
        provider: "openai",
        modelId: "gpt-4.1-mini",
      }),
    ).toThrow(RangeError);
    expect(() =>
      estimateBatchCost({
        itemCount: 5,
        avgInputTokensPerItem: Number.NaN,
        avgOutputTokensPerItem: 50,
        provider: "openai",
        modelId: "gpt-4.1-mini",
      }),
    ).toThrow(RangeError);
    expect(() =>
      estimateBatchCost({
        itemCount: 5,
        avgInputTokensPerItem: 100,
        avgOutputTokensPerItem: 50,
        provider: "openai",
        modelId: "gpt-4.1-mini",
        variancePct: 150,
      }),
    ).toThrow(RangeError);
    expect(() =>
      new LocalRateTable().setRate({
        provider: "openai",
        modelId: "   ",
        inputPerMillionCents: 10,
        outputPerMillionCents: 20,
        cachedInputPerMillionCents: 0,
      }),
    ).toThrow(RangeError);
  });
});

describe("BudgetGuard hard spend caps", () => {
  it("enforces session and daily caps, resets daily on UTC day rollover, and fails closed on invalid caps", () => {
    let fakeNow = Date.parse("2026-12-25T23:55:00.000Z");
    const guard = new BudgetGuard({
      sessionCapCents: 10,
      dailyCapCents: 15,
      now: () => fakeNow,
    });

    expect(DEFAULT_SESSION_CAP_CENTS).toBe(500);
    expect(DEFAULT_DAILY_CAP_CENTS).toBe(2000);
    expect(guard.canAfford(5 * MICRO_CENTS_PER_CENT)).toBe(true);
    guard.checkBeforeCall(5 * MICRO_CENTS_PER_CENT);
    guard.recordSpend(6 * MICRO_CENTS_PER_CENT);

    // 6c spent + 5c attempted > 10c session cap
    expect(guard.canAfford(5 * MICRO_CENTS_PER_CENT)).toBe(false);
    expect(() => guard.checkBeforeCall(5 * MICRO_CENTS_PER_CENT)).toThrow(BudgetExceededError);

    // Hit exact session cap
    guard.recordSpend(4 * MICRO_CENTS_PER_CENT);
    try {
      guard.checkBeforeCall(0);
      expect.unreachable("Should have thrown BudgetExceededError");
    } catch (err) {
      expect(err).toBeInstanceOf(BudgetExceededError);
      const bErr = err as BudgetExceededError;
      expect(bErr.scope).toBe("session");
      expect(bErr.capCents).toBe(10);
      expect(bErr.currentCents).toBe(10);
    }

    // Reset session: daily still has 10c spent out of 15c
    guard.resetSession();
    expect(guard.getSnapshot().sessionSpentCents).toBe(0);
    expect(guard.getSnapshot().dailySpentCents).toBe(10);
    expect(() => guard.checkBeforeCall(6 * MICRO_CENTS_PER_CENT)).toThrow(BudgetExceededError);

    // Roll clock past UTC midnight -> daily resets to 0
    fakeNow = Date.parse("2026-12-26T00:01:00.000Z");
    const rolled = guard.getSnapshot();
    expect(rolled.dayKey).toBe("2026-12-26");
    expect(rolled.dailySpentCents).toBe(0);
    expect(guard.canAfford(9 * MICRO_CENTS_PER_CENT)).toBe(true);

    // Adversarial invalid caps (FM-029)
    expect(() => new BudgetGuard({ sessionCapCents: Number.NaN })).toThrow(RangeError);
    expect(() => new BudgetGuard({ dailyCapCents: -5 })).toThrow(RangeError);
    expect(() => new BudgetGuard({ sessionCapCents: 1.5 })).toThrow(RangeError);
    expect(() => guard.recordSpend(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
