/**
 * Intent-aware tiered routing: separates conversational support/Q&A chat
 * from bulk classification, document extraction, and frontier reconciliation
 * so help-desk chat never burns frontier reasoning tokens.
 *
 * @packageDocumentation
 */
import { planRoute } from "./scorer.js";
import type { ModelTier, RouterConfig, RoutingDecision, TaskSignals } from "./types.js";

/** Semantic task intent for tiered BYOK routing. */
export type TaskIntent =
  | "support-chat"
  | "qa-help"
  | "bulk-classify"
  | "extract-document"
  | "complex-reconcile";

/** Named routing tier controlling cost/capability bounds. */
export type RoutingTierName =
  | "local-free"
  | "fast-cheap"
  | "balanced"
  | "frontier";

/** Optional caller overrides for intent-to-tier mapping. */
export interface IntentRoutingPolicy {
  /** Optional explicit per-intent tier overrides. */
  readonly intentTierOverrides?: ReadonlyMap<TaskIntent, RoutingTierName>;
  /** When true, routes support-chat and qa-help strictly to local-free ($0). */
  readonly preferLocalForSupportChat?: boolean;
}

/** Combined intent resolution and deterministic routing plan. */
export interface IntentRoutingDecision {
  readonly intent: TaskIntent;
  readonly tierName: RoutingTierName;
  readonly effectiveSignals: TaskSignals;
  readonly decision: RoutingDecision;
}

interface TierSignalBounds {
  readonly minTier: ModelTier;
  readonly maxTier: ModelTier;
  readonly localOnly?: boolean;
}

const VALID_INTENTS: ReadonlySet<TaskIntent> = new Set<TaskIntent>([
  "support-chat",
  "qa-help",
  "bulk-classify",
  "extract-document",
  "complex-reconcile",
]);

const VALID_TIER_NAMES: ReadonlySet<RoutingTierName> = new Set<RoutingTierName>([
  "local-free",
  "fast-cheap",
  "balanced",
  "frontier",
]);

/** Default intent-to-tier mapping protecting chat/help from frontier spend. */
export const DEFAULT_INTENT_TIER_MAP: ReadonlyMap<TaskIntent, RoutingTierName> = new Map<
  TaskIntent,
  RoutingTierName
>([
  ["support-chat", "fast-cheap"],
  ["qa-help", "fast-cheap"],
  ["bulk-classify", "fast-cheap"],
  ["extract-document", "balanced"],
  ["complex-reconcile", "frontier"],
]);

const TIER_SIGNAL_BOUNDS: ReadonlyMap<RoutingTierName, TierSignalBounds> = new Map<
  RoutingTierName,
  TierSignalBounds
>([
  ["local-free", { minTier: 0, maxTier: 1, localOnly: true }],
  ["fast-cheap", { minTier: 1, maxTier: 1 }],
  ["balanced", { minTier: 1, maxTier: 2 }],
  ["frontier", { minTier: 2, maxTier: 3 }],
]);

const INTENT_SIGNAL_HINTS: ReadonlyMap<TaskIntent, Partial<TaskSignals>> = new Map<
  TaskIntent,
  Partial<TaskSignals>
>([
  ["support-chat", { requiresMultiStepReasoning: false, requiresMathInvariants: false }],
  ["qa-help", { requiresMultiStepReasoning: false, requiresMathInvariants: false }],
  ["bulk-classify", { requiresStrictSchema: true, requiresMultiStepReasoning: false }],
  ["extract-document", { requiresStrictSchema: true }],
  ["complex-reconcile", { requiresMathInvariants: true, requiresMultiStepReasoning: true }],
]);

function assertValidIntent(intent: TaskIntent): void {
  if (!VALID_INTENTS.has(intent)) {
    throw new RangeError(`Unknown task intent "${String(intent)}"`);
  }
}

function assertValidTierName(tierName: RoutingTierName): void {
  if (!VALID_TIER_NAMES.has(tierName)) {
    throw new RangeError(`Unknown routing tier "${String(tierName)}"`);
  }
}

function isSupportIntent(intent: TaskIntent): boolean {
  return intent === "support-chat" || intent === "qa-help";
}

/**
 * Resolves the target named tier for a semantic task intent under an optional policy.
 */
export function resolveIntentTier(
  intent: TaskIntent,
  policy?: IntentRoutingPolicy,
): RoutingTierName {
  assertValidIntent(intent);
  const override = policy?.intentTierOverrides?.get(intent);
  if (override !== undefined) {
    assertValidTierName(override);
    return override;
  }
  if (policy?.preferLocalForSupportChat && isSupportIntent(intent)) {
    return "local-free";
  }
  return DEFAULT_INTENT_TIER_MAP.get(intent) ?? "fast-cheap";
}

function clampTierBound(a: ModelTier | undefined, b: ModelTier, mode: "min" | "max"): ModelTier {
  if (a === undefined) {
    return b;
  }
  return mode === "min" ? (a > b ? a : b) : (a < b ? a : b);
}

/**
 * Merges intent-derived tier ceilings and capability hints into caller TaskSignals.
 * Tightens maxTier so support/help chat never escalates into frontier models.
 */
export function buildSignalsForIntent(
  intent: TaskIntent,
  baseSignals: TaskSignals = {},
  policy?: IntentRoutingPolicy,
): TaskSignals {
  const tierName = resolveIntentTier(intent, policy);
  const bounds = TIER_SIGNAL_BOUNDS.get(tierName) ?? { minTier: 1, maxTier: 1 };
  const hints = INTENT_SIGNAL_HINTS.get(intent) ?? {};
  const maxTier = clampTierBound(baseSignals.maxTier, bounds.maxTier, "max");
  const rawMin = clampTierBound(baseSignals.minTier, bounds.minTier, "min");
  const minTier = rawMin > maxTier ? maxTier : rawMin;
  const localOnly = bounds.localOnly === true || baseSignals.localOnly === true;

  return {
    ...hints,
    ...baseSignals,
    minTier,
    maxTier,
    ...(localOnly ? { localOnly: true } : {}),
  };
}

/**
 * Plans a deterministic model route for a semantic task intent.
 */
export function planRouteForIntent(
  config: RouterConfig,
  intent: TaskIntent,
  baseSignals: TaskSignals = {},
  policy?: IntentRoutingPolicy,
): IntentRoutingDecision {
  const tierName = resolveIntentTier(intent, policy);
  const effectiveSignals = buildSignalsForIntent(intent, baseSignals, policy);
  const decision = planRoute(config.models, effectiveSignals);
  return { intent, tierName, effectiveSignals, decision };
}
