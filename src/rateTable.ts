/**
 * Versioned, user-editable local API rate table using exact integer micro-cent
 * math, pre-flight batch cost estimation, and mandatory BYOK cost disclosures.
 *
 * @packageDocumentation
 */
import type { RoutingTierName } from "./intentRouting.js";
import type { ModelProfile, ProviderKind } from "./types.js";

/** Micro-cents per single US cent (1 cent = 1,000,000 micro-cents). */
export const MICRO_CENTS_PER_CENT = 1_000_000;

/** Micro-cents per single US dollar (1 USD = 100,000,000 micro-cents). */
export const MICRO_CENTS_PER_USD = 100_000_000;
const USD_PER_1K_TO_CENTS_PER_MILLION = 100_000;

/** Version identifier for the bundled default local rate table. */
export const DEFAULT_RATE_TABLE_VERSION = "2026-12-25.v1";

/**
 * Mandatory disclosure shown wherever token-based estimated API costs are
 * displayed or exported for client pass-through billing.
 */
export const BYOK_COST_DISCLOSURE =
  "ESTIMATED API COST ONLY: Token-based costs are estimates calculated from local published rate tables (not verified provider invoices). Actual billed charges may differ. Reconcile against your monthly provider billing statement before client pass-through billing.";

/** Disclosure note when a provider explicitly reports exact cost in the API response. */
export const BYOK_PROVIDER_REPORTED_DISCLOSURE =
  "Provider-reported cost from API response; still reconcile against your monthly provider billing statement.";

/** Whether a recorded cost came from the provider API response or local estimation. */
export type CostSource = "provider-reported" | "estimated";

/** Rate entry in integer US cents per 1,000,000 tokens. */
export interface ModelRateEntry {
  readonly provider: ProviderKind;
  readonly modelId: string;
  readonly inputPerMillionCents: number;
  readonly outputPerMillionCents: number;
  readonly cachedInputPerMillionCents: number;
}

/** Input for computing exact micro-cent cost for one model call. */
export interface TokenCostInput {
  readonly provider: ProviderKind;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly providerReportedCostUsd?: number;
  readonly fallbackProfile?: ModelProfile;
}

/** Result of computing cost for a single call. */
export interface ComputedTokenCost {
  readonly costMicroCents: number;
  readonly costCents: number;
  readonly costSource: CostSource;
  readonly rateFound: boolean;
  readonly disclosure: string;
}

/** Input for pre-flight batch cost estimation. */
export interface BatchCostEstimateInput {
  readonly itemCount: number;
  readonly avgInputTokensPerItem: number;
  readonly avgOutputTokensPerItem: number;
  readonly avgCachedTokensPerItem?: number;
  readonly provider: ProviderKind;
  readonly modelId: string;
  readonly tierName?: RoutingTierName;
  readonly rateTable?: LocalRateTable;
  readonly variancePct?: number;
}

/** Pre-flight batch cost projection with mandatory disclosure. */
export interface BatchCostEstimate {
  readonly itemCount: number;
  readonly provider: ProviderKind;
  readonly modelId: string;
  readonly tierName?: RoutingTierName;
  readonly estimatedCostMicroCents: number;
  readonly estimatedCostCents: number;
  readonly minCostCents: number;
  readonly maxCostCents: number;
  readonly estimatedCostUsd: number;
  readonly minCostUsd: number;
  readonly maxCostUsd: number;
  readonly rateFound: boolean;
  readonly rateTableVersion: string;
  readonly disclosure: string;
}

/** Bundled published rates for BYOK providers plus $0 deterministic and contracted loopback adapters. */
export const DEFAULT_MODEL_RATES: readonly ModelRateEntry[] = [
  { provider: "openai", modelId: "gpt-4.1-nano", inputPerMillionCents: 10, outputPerMillionCents: 40, cachedInputPerMillionCents: 3 },
  { provider: "openai", modelId: "gpt-4.1-mini", inputPerMillionCents: 40, outputPerMillionCents: 160, cachedInputPerMillionCents: 10 },
  { provider: "openai", modelId: "gpt-4.1", inputPerMillionCents: 200, outputPerMillionCents: 800, cachedInputPerMillionCents: 50 },
  { provider: "openai", modelId: "o4-mini", inputPerMillionCents: 110, outputPerMillionCents: 440, cachedInputPerMillionCents: 28 },
  { provider: "openai-compatible", modelId: "gpt-4.1-mini", inputPerMillionCents: 40, outputPerMillionCents: 160, cachedInputPerMillionCents: 10 },
  { provider: "anthropic", modelId: "claude-haiku-4-5", inputPerMillionCents: 80, outputPerMillionCents: 400, cachedInputPerMillionCents: 8 },
  { provider: "anthropic", modelId: "claude-sonnet-4-5", inputPerMillionCents: 300, outputPerMillionCents: 1500, cachedInputPerMillionCents: 30 },
  { provider: "anthropic", modelId: "claude-opus-4-5", inputPerMillionCents: 1500, outputPerMillionCents: 7500, cachedInputPerMillionCents: 150 },
  { provider: "xai", modelId: "grok-3-mini", inputPerMillionCents: 30, outputPerMillionCents: 50, cachedInputPerMillionCents: 8 },
  { provider: "xai", modelId: "grok-3", inputPerMillionCents: 300, outputPerMillionCents: 1500, cachedInputPerMillionCents: 75 },
  { provider: "gemini", modelId: "gemini-2.5-flash", inputPerMillionCents: 15, outputPerMillionCents: 60, cachedInputPerMillionCents: 4 },
  { provider: "gemini", modelId: "gemini-2.5-pro", inputPerMillionCents: 125, outputPerMillionCents: 1000, cachedInputPerMillionCents: 31 },
  { provider: "openrouter", modelId: "openai/gpt-4.1-mini", inputPerMillionCents: 40, outputPerMillionCents: 160, cachedInputPerMillionCents: 10 },
  { provider: "openrouter", modelId: "anthropic/claude-sonnet-4-5", inputPerMillionCents: 300, outputPerMillionCents: 1500, cachedInputPerMillionCents: 30 },
  { provider: "openrouter", modelId: "google/gemini-2.5-flash", inputPerMillionCents: 15, outputPerMillionCents: 60, cachedInputPerMillionCents: 4 },
  { provider: "ollama", modelId: "*", inputPerMillionCents: 0, outputPerMillionCents: 0, cachedInputPerMillionCents: 0 },
  { provider: "deterministic", modelId: "*", inputPerMillionCents: 0, outputPerMillionCents: 0, cachedInputPerMillionCents: 0 },
];

function assertNonNegFinite(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return value;
}

function assertNonNegInteger(value: number, label: string): number {
  const checked = assertNonNegFinite(value, label);
  if (!Number.isSafeInteger(checked)) {
    throw new RangeError(`${label} must be a safe non-negative integer`);
  }
  return checked;
}

/** Rounds micro-cents half-up to whole US cents using integer math. */
export function microCentsToCents(microCents: number): number {
  const checked = assertNonNegFinite(microCents, "microCents");
  return Math.floor((checked + MICRO_CENTS_PER_CENT / 2) / MICRO_CENTS_PER_CENT);
}

/** Formats whole cents as a numeric USD value with 2 decimal places. */
export function centsToUsd(cents: number): number {
  const checked = assertNonNegFinite(cents, "cents");
  return Number((checked / 100).toFixed(2));
}

function makeRateKey(provider: ProviderKind, modelId: string): string {
  return `${provider}::${modelId}`;
}

function validateRateEntry(entry: ModelRateEntry): ModelRateEntry {
  if (!entry.modelId.trim()) {
    throw new RangeError("Rate entry modelId must be a non-empty string");
  }
  return {
    provider: entry.provider,
    modelId: entry.modelId.trim(),
    inputPerMillionCents: assertNonNegInteger(entry.inputPerMillionCents, "inputPerMillionCents"),
    outputPerMillionCents: assertNonNegInteger(entry.outputPerMillionCents, "outputPerMillionCents"),
    cachedInputPerMillionCents: assertNonNegInteger(
      entry.cachedInputPerMillionCents,
      "cachedInputPerMillionCents",
    ),
  };
}

function rateFromProfile(profile: ModelProfile): ModelRateEntry {
  return {
    provider: profile.provider,
    modelId: profile.modelId,
    inputPerMillionCents: Math.round(assertNonNegFinite(profile.inputCostPer1kUsd, "inputCostPer1kUsd") * USD_PER_1K_TO_CENTS_PER_MILLION),
    outputPerMillionCents: Math.round(assertNonNegFinite(profile.outputCostPer1kUsd, "outputCostPer1kUsd") * USD_PER_1K_TO_CENTS_PER_MILLION),
    cachedInputPerMillionCents: 0,
  };
}

/**
 * Editable local rate table storing cents-per-million-token rates in a Map.
 */
export class LocalRateTable {
  readonly version: string;
  private readonly rates = new Map<string, ModelRateEntry>();

  constructor(
    initialRates: readonly ModelRateEntry[] = DEFAULT_MODEL_RATES,
    version: string = DEFAULT_RATE_TABLE_VERSION,
  ) {
    this.version = version;
    for (const entry of initialRates) {
      this.setRate(entry);
    }
  }

  /** Adds or overrides a model rate entry. */
  setRate(entry: ModelRateEntry): void {
    const clean = validateRateEntry(entry);
    this.rates.set(makeRateKey(clean.provider, clean.modelId), clean);
  }

  /** Removes a model rate entry. Returns true if it existed. */
  removeRate(provider: ProviderKind, modelId: string): boolean {
    return this.rates.delete(makeRateKey(provider, modelId));
  }

  /** Looks up exact provider+modelId rate, falling back to provider wildcard "*". */
  getRate(provider: ProviderKind, modelId: string): ModelRateEntry | null {
    return this.rates.get(makeRateKey(provider, modelId)) ?? this.rates.get(makeRateKey(provider, "*")) ?? null;
  }

  /** Returns a shallow snapshot of all configured rate entries. */
  listRates(): readonly ModelRateEntry[] {
    return Array.from(this.rates.values());
  }

  /** Computes exact micro-cent and rounded cent cost for a single call. */
  computeTokenCost(input: TokenCostInput): ComputedTokenCost {
    const inTokens = assertNonNegFinite(input.inputTokens, "inputTokens");
    const outTokens = assertNonNegFinite(input.outputTokens, "outputTokens");
    const cachedTokens = assertNonNegFinite(input.cachedInputTokens ?? 0, "cachedInputTokens");

    if (input.providerReportedCostUsd !== undefined) {
      const usd = assertNonNegFinite(input.providerReportedCostUsd, "providerReportedCostUsd");
      const costMicroCents = Math.round(usd * MICRO_CENTS_PER_USD);
      return {
        costMicroCents,
        costCents: microCentsToCents(costMicroCents),
        costSource: "provider-reported",
        rateFound: true,
        disclosure: BYOK_PROVIDER_REPORTED_DISCLOSURE,
      };
    }

    const rate = this.getRate(input.provider, input.modelId) ?? (input.fallbackProfile ? rateFromProfile(input.fallbackProfile) : null);
    if (!rate) {
      return { costMicroCents: 0, costCents: 0, costSource: "estimated", rateFound: false, disclosure: BYOK_COST_DISCLOSURE };
    }
    const costMicroCents = Math.round(
      inTokens * rate.inputPerMillionCents +
        outTokens * rate.outputPerMillionCents +
        cachedTokens * rate.cachedInputPerMillionCents,
    );
    return {
      costMicroCents,
      costCents: microCentsToCents(costMicroCents),
      costSource: "estimated",
      rateFound: true,
      disclosure: BYOK_COST_DISCLOSURE,
    };
  }
}

/**
 * Pre-flight cost estimator for a batch of items before launching concurrent API calls.
 */
export function estimateBatchCost(input: BatchCostEstimateInput): BatchCostEstimate {
  const itemCount = assertNonNegInteger(input.itemCount, "itemCount");
  const avgIn = assertNonNegFinite(input.avgInputTokensPerItem, "avgInputTokensPerItem");
  const avgOut = assertNonNegFinite(input.avgOutputTokensPerItem, "avgOutputTokensPerItem");
  const avgCached = assertNonNegFinite(input.avgCachedTokensPerItem ?? 0, "avgCachedTokensPerItem");
  const variancePct = assertNonNegFinite(input.variancePct ?? 25, "variancePct");
  if (variancePct > 100) {
    throw new RangeError("variancePct must be between 0 and 100");
  }

  const table = input.rateTable ?? new LocalRateTable();
  const perItem = table.computeTokenCost({
    provider: input.provider,
    modelId: input.modelId,
    inputTokens: avgIn,
    outputTokens: avgOut,
    cachedInputTokens: avgCached,
  });

  const estimatedCostMicroCents = perItem.costMicroCents * itemCount;
  const estimatedCostCents = microCentsToCents(estimatedCostMicroCents);
  const minMicro = Math.round((estimatedCostMicroCents * (100 - variancePct)) / 100);
  const maxMicro = Math.round((estimatedCostMicroCents * (100 + variancePct)) / 100);
  const minCostCents = microCentsToCents(minMicro);
  const maxCostCents = microCentsToCents(maxMicro);

  return {
    itemCount,
    provider: input.provider,
    modelId: input.modelId,
    ...(input.tierName ? { tierName: input.tierName } : {}),
    estimatedCostMicroCents,
    estimatedCostCents,
    minCostCents,
    maxCostCents,
    estimatedCostUsd: centsToUsd(estimatedCostCents),
    minCostUsd: centsToUsd(minCostCents),
    maxCostUsd: centsToUsd(maxCostCents),
    rateFound: perItem.rateFound,
    rateTableVersion: table.version,
    disclosure: BYOK_COST_DISCLOSURE,
  };
}
