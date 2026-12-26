/**
 * Deterministic complexity scorer and candidate routing planner.
 *
 * @packageDocumentation
 */
import {
  DEFAULT_PROVIDER_ENDPOINTS,
  MAX_COMPLEXITY_SCORE,
  VALID_PROVIDERS,
  RANK_COST_WEIGHT,
  RANK_PRIORITY_WEIGHT,
  RANK_TIER_MISMATCH_PENALTY,
  RANK_TIER_WEIGHT,
  SCORE_MATH_INVARIANTS,
  SCORE_MULTI_STEP,
  SCORE_PAGES_BONUS,
  SCORE_STRICT_SCHEMA,
  SCORE_VISION,
  SCORE_VOLUME_EXTREME,
  SCORE_VOLUME_HIGH,
  SCORE_VOLUME_MEDIUM,
  TIER_2_SCORE_THRESHOLD,
  TIER_3_SCORE_THRESHOLD,
  VOLUME_PAGES_HIGH,
  VOLUME_PAGES_MEDIUM,
  VOLUME_TOKEN_EXTREME,
  VOLUME_TOKEN_HIGH,
  VOLUME_TOKEN_MEDIUM,
} from "./constants.js";
import type {
  CandidateModel,
  FilteredModel,
  ModelCapability,
  ModelProfile,
  ModelTier,
  RoutingDecision,
  ScoreBreakdown,
  TaskSignals,
} from "./types.js";
import { estimateInputTokens, estimateOutputTokens, isLocalEndpointUrl } from "./validation.js";

function safePageCount(raw: number | undefined): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function computeVolumeScore(signals: TaskSignals, reasons: string[]): number {
  const inputTokens = estimateInputTokens(signals);
  let score = 0;
  if (inputTokens >= VOLUME_TOKEN_EXTREME) {
    score = SCORE_VOLUME_EXTREME;
    reasons.push(`High token volume (${inputTokens} input tokens, +${SCORE_VOLUME_EXTREME})`);
  } else if (inputTokens >= VOLUME_TOKEN_HIGH) {
    score = SCORE_VOLUME_HIGH;
    reasons.push(`Large token volume (${inputTokens} input tokens, +${SCORE_VOLUME_HIGH})`);
  } else if (inputTokens >= VOLUME_TOKEN_MEDIUM) {
    score = SCORE_VOLUME_MEDIUM;
    reasons.push(`Moderate token volume (${inputTokens} input tokens, +${SCORE_VOLUME_MEDIUM})`);
  }
  const pages = safePageCount(signals.pageCount);
  if (pages >= VOLUME_PAGES_HIGH) {
    score = Math.min(SCORE_VOLUME_EXTREME, score + SCORE_PAGES_BONUS);
    reasons.push(`Large multi-page document (${pages} pages, +${SCORE_PAGES_BONUS})`);
  } else if (pages >= VOLUME_PAGES_MEDIUM) {
    score = Math.min(SCORE_VOLUME_EXTREME, score + Math.floor(SCORE_PAGES_BONUS / 2));
    reasons.push(`Multi-page document (${pages} pages, +${Math.floor(SCORE_PAGES_BONUS / 2)})`);
  }
  return score;
}

function computeInvariantScore(signals: TaskSignals, reasons: string[]): number {
  let score = 0;
  if (signals.requiresStrictSchema === true) {
    score += SCORE_STRICT_SCHEMA;
    reasons.push(`Strict schema invariant required (+${SCORE_STRICT_SCHEMA})`);
  }
  if (signals.requiresMathInvariants === true) {
    score += SCORE_MATH_INVARIANTS;
    reasons.push(`Math/accounting invariant verification required (+${SCORE_MATH_INVARIANTS})`);
  }
  return score;
}

function resolveRecommendedTier(totalScore: number, signals: TaskSignals): ModelTier {
  if (signals.deterministicEligible === true && totalScore < TIER_2_SCORE_THRESHOLD) {
    return 0;
  }
  if (totalScore >= TIER_3_SCORE_THRESHOLD) {
    return 3;
  }
  if (totalScore >= TIER_2_SCORE_THRESHOLD) {
    return 2;
  }
  return 1;
}

/**
 * Deterministically scores task complexity from {@link TaskSignals}.
 */
export function scoreTaskComplexity(signals: TaskSignals): ScoreBreakdown {
  const reasons: string[] = [];
  const volumeScore = computeVolumeScore(signals, reasons);
  const multimodalScore = signals.requiresVision === true ? SCORE_VISION : 0;
  if (multimodalScore > 0) {
    reasons.push(`Vision/multimodal capability required (+${SCORE_VISION})`);
  }
  const invariantScore = computeInvariantScore(signals, reasons);
  const reasoningScore = signals.requiresMultiStepReasoning === true ? SCORE_MULTI_STEP : 0;
  if (reasoningScore > 0) {
    reasons.push(`Multi-step reasoning required (+${SCORE_MULTI_STEP})`);
  }
  const totalScore = Math.min(
    MAX_COMPLEXITY_SCORE,
    volumeScore + multimodalScore + invariantScore + reasoningScore,
  );
  const recommendedTier = resolveRecommendedTier(totalScore, signals);
  if (reasons.length === 0) {
    reasons.push("Baseline simple text task (score 0)");
  }
  return {
    volumeScore,
    multimodalScore,
    invariantScore,
    reasoningScore,
    totalScore,
    recommendedTier,
    reasons,
  };
}

/**
 * Estimates USD cost for running a task against a specific model profile.
 */
function isValidNonNeg(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/**
 * Estimates USD cost for running a task against a specific model profile.
 * Returns `Number.POSITIVE_INFINITY` when model pricing fields are non-finite or negative.
 */
export function estimateRequestCostUsd(model: ModelProfile, signals: TaskSignals): number {
  if (!isValidNonNeg(model.inputCostPer1kUsd) || !isValidNonNeg(model.outputCostPer1kUsd)) {
    return Number.POSITIVE_INFINITY;
  }
  const inputTokens = estimateInputTokens(signals);
  const outputTokens = estimateOutputTokens(signals);
  const total = (inputTokens / 1000) * model.inputCostPer1kUsd + (outputTokens / 1000) * model.outputCostPer1kUsd;
  return Number.isFinite(total) ? Number(total.toFixed(6)) : Number.POSITIVE_INFINITY;
}

function collectRequiredCapabilities(signals: TaskSignals): ModelCapability[] {
  const required = new Set<ModelCapability>(signals.requiredCapabilities ?? []);
  if (signals.requiresVision === true) {
    required.add("vision");
  }
  if (signals.requiresStrictSchema === true) {
    required.add("json-schema");
  }
  if (signals.requiresMathInvariants === true) {
    required.add("math-accounting");
  }
  return [...required];
}

function checkLocalOnlyFilter(model: ModelProfile, signals: TaskSignals, reasons: string[]): void {
  const localOnly = (signals as { localOnly?: unknown }).localOnly;
  if (localOnly === undefined || localOnly === false) {
    return;
  }
  if (!model.local) {
    reasons.push("Blocked by localOnly privacy constraint (non-local model)");
    return;
  }
  if (model.provider === "deterministic") {
    return;
  }
  const effectiveEndpoint = model.endpoint ?? DEFAULT_PROVIDER_ENDPOINTS.get(model.provider);
  if (effectiveEndpoint !== undefined && !isLocalEndpointUrl(effectiveEndpoint)) {
    reasons.push("Blocked by localOnly privacy constraint (endpoint is not loopback/private)");
  }
}

function checkTierFilters(model: ModelProfile, signals: TaskSignals, reasons: string[]): void {
  if (signals.minTier !== undefined && model.tier < signals.minTier) {
    reasons.push(`Tier ${model.tier} is below minTier ${signals.minTier}`);
  }
  if (signals.maxTier !== undefined && model.tier > signals.maxTier) {
    reasons.push(`Tier ${model.tier} exceeds maxTier ${signals.maxTier}`);
  }
}

function checkNumericCap(
  spec: { actual: number; limit: number | undefined; label: string; fmt: (n: number) => string },
  reasons: string[],
): void {
  if (!isValidNonNeg(spec.actual)) { reasons.push(`Model has invalid non-finite or negative ${spec.label}`); return; }
  if (spec.limit === undefined) return;
  if (!isValidNonNeg(spec.limit)) { reasons.push(`Invalid non-finite or negative ${spec.label} budget`); return; }
  if (spec.actual > spec.limit) reasons.push(`Estimated ${spec.label} ${spec.fmt(spec.actual)} exceeds limit ${spec.fmt(spec.limit)}`);
}

function checkBudgetFilters(
  model: ModelProfile,
  signals: TaskSignals,
  estimatedCostUsd: number,
  reasons: string[],
): void {
  checkNumericCap({ actual: estimatedCostUsd, limit: signals.maxCostUsd, label: "cost", fmt: (n) => n.toFixed(6) }, reasons);
  checkNumericCap({ actual: model.estimatedLatencyMs, limit: signals.maxLatencyMs, label: "latency", fmt: (n) => `${n}ms` }, reasons);
}

interface FilterContext {
  readonly signals: TaskSignals;
  readonly requiredCaps: readonly ModelCapability[];
  readonly totalTokens: number;
  readonly estimatedCostUsd: number;
}

function checkContextLimit(model: ModelProfile, totalTokens: number, reasons: string[]): void {
  if (!Number.isFinite(model.maxContextTokens) || model.maxContextTokens <= 0) {
    reasons.push("Model has invalid non-finite or non-positive maxContextTokens");
    return;
  }
  if (totalTokens > model.maxContextTokens) {
    reasons.push(`Estimated ${totalTokens} tokens exceeds maxContextTokens ${model.maxContextTokens}`);
  }
}

function evaluateModelFilters(model: ModelProfile, ctx: FilterContext): string[] {
  const reasons: string[] = [];
  if (!VALID_PROVIDERS.has(model.provider)) {
    reasons.push(`Unknown provider "${String(model.provider)}"`);
  }
  checkLocalOnlyFilter(model, ctx.signals, reasons);
  checkTierFilters(model, ctx.signals, reasons);
  checkBudgetFilters(model, ctx.signals, ctx.estimatedCostUsd, reasons);
  checkContextLimit(model, ctx.totalTokens, reasons);
  const modelCaps = new Set<ModelCapability>(model.capabilities);
  for (const cap of ctx.requiredCaps) {
    if (!modelCaps.has(cap)) {
      reasons.push(`Missing required capability "${cap}"`);
    }
  }
  if (model.tier === 0 && ctx.signals.deterministicEligible !== true && ctx.signals.minTier !== 0) {
    reasons.push("Tier 0 deterministic model requires deterministicEligible=true");
  }
  return reasons;
}

function computeCandidateRank(
  model: ModelProfile,
  estimatedCostUsd: number,
  recommendedTier: ModelTier,
): number {
  const underTierPenalty = model.tier < recommendedTier ? RANK_TIER_MISMATCH_PENALTY : 0;
  const rawPriority = model.priority ?? 0;
  const priorityOffset = (Number.isFinite(rawPriority) ? rawPriority : 0) * RANK_PRIORITY_WEIGHT;
  return Number(
    (model.tier * RANK_TIER_WEIGHT + underTierPenalty + estimatedCostUsd * RANK_COST_WEIGHT - priorityOffset).toFixed(6),
  );
}

function compareCandidates(a: CandidateModel, b: CandidateModel): number {
  if (a.rankScore !== b.rankScore) {
    return a.rankScore - b.rankScore;
  }
  if (a.estimatedCostUsd !== b.estimatedCostUsd) {
    return a.estimatedCostUsd - b.estimatedCostUsd;
  }
  if (a.model.id < b.model.id) return -1;
  return a.model.id > b.model.id ? 1 : 0;
}

/**
 * Produces an explainable, deterministic {@link RoutingDecision} ranking eligible models
 * from cheapest eligible tier upward and recording every filtered-out model with reasons.
 */
export function planRoute(models: readonly ModelProfile[], signals: TaskSignals): RoutingDecision {
  const score = scoreTaskComplexity(signals);
  const requiredCaps = collectRequiredCapabilities(signals);
  const totalTokens = estimateInputTokens(signals) + estimateOutputTokens(signals);
  const candidates: CandidateModel[] = [];
  const filteredOut: FilteredModel[] = [];

  for (const model of models) {
    const estimatedCostUsd = estimateRequestCostUsd(model, signals);
    const filterReasons = evaluateModelFilters(model, { signals, requiredCaps, totalTokens, estimatedCostUsd });
    if (filterReasons.length > 0) {
      filteredOut.push({ modelId: model.id, tier: model.tier, reasons: filterReasons });
      continue;
    }
    const rankScore = computeCandidateRank(model, estimatedCostUsd, score.recommendedTier);
    candidates.push({
      model,
      estimatedCostUsd,
      rankScore,
      reasons: [
        `Tier ${model.tier} (${model.local ? "local" : "cloud"})`,
        `Estimated cost $${estimatedCostUsd.toFixed(6)}`,
      ],
    });
  }

  candidates.sort(compareCandidates);
  const top = candidates[0];
  const selectedTier: ModelTier = top ? top.model.tier : score.recommendedTier;
  const deterministicBypass = top !== undefined && top.model.tier === 0;
  const reasons = top
    ? [`Selected ${top.model.id} (tier ${top.model.tier}) from ${candidates.length} eligible candidate(s)`]
    : [`No eligible models matched constraints (${filteredOut.length} filtered out)`];

  return { selectedTier, score, candidates, filteredOut, deterministicBypass, reasons };
}
