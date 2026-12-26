/**
 * Pure decision logic for seat tier enforcement: resolves the effective
 * ceiling and decides allow / downgrade / deny for an explicit model request.
 *
 * @packageDocumentation
 */
import { modelPassesLists } from "./policyConfig.js";
import type { RoleTierPolicy } from "./policyConfig.js";
import { isOverrideActive, overrideMatchesScope } from "./policyOverrides.js";
import type { PolicyScope, TierOverride } from "./policyOverrides.js";
import { maxPolicyTier, modelFitsCeiling, policyTierBounds } from "./policyTiers.js";
import type { OnExceedAction, PolicyTierName } from "./policyTiers.js";
import type { ModelProfile, TaskSignals } from "./types.js";

/** Effective ceiling for a seat plus the override that elevated it, if any. */
export interface EffectiveCeiling {
  readonly ceiling: PolicyTierName;
  readonly overrideId?: string;
}

/** Resolves the highest active, in-scope override for a seat on top of its role ceiling. */
export function resolveEffectiveCeiling(
  base: PolicyTierName,
  seatOverrides: readonly TierOverride[],
  scope: PolicyScope,
  nowMs: number,
): EffectiveCeiling {
  let ceiling = base;
  let overrideId: string | undefined;
  for (const override of seatOverrides) {
    if (!isOverrideActive(override, nowMs) || !overrideMatchesScope(override, scope)) continue;
    const elevated = maxPolicyTier(ceiling, override.maxTier);
    if (elevated !== ceiling) {
      ceiling = elevated;
      overrideId = override.overrideId;
    }
  }
  return overrideId === undefined ? { ceiling } : { ceiling, overrideId };
}

/** Outcome of evaluating an explicit requested model against the effective policy. */
export type RequestedModelVerdict = "none" | "permitted" | "exceeds";

/** Finds a requested model by profile id or upstream model id. */
export function findRequestedModel(models: readonly ModelProfile[], requested: string): ModelProfile | undefined {
  return models.find((m) => m.id === requested) ?? models.find((m) => m.modelId === requested);
}

/** Classifies an explicit requested model; unknown models count as exceeding (fail closed). */
export function classifyRequestedModel(
  models: readonly ModelProfile[],
  requested: string | undefined,
  ceiling: PolicyTierName,
  policy: RoleTierPolicy,
): RequestedModelVerdict {
  if (requested === undefined) return "none";
  const model = findRequestedModel(models, requested);
  if (!model) return "exceeds";
  if (!modelFitsCeiling(model, ceiling) || !modelPassesLists(model, policy)) return "exceeds";
  return "permitted";
}

/** Filters the catalog to models allowed by the ceiling and the role's allow/deny lists. */
export function filterModelsForPolicy(
  models: readonly ModelProfile[],
  ceiling: PolicyTierName,
  policy: RoleTierPolicy,
): readonly ModelProfile[] {
  return models.filter((m) => modelFitsCeiling(m, ceiling) && modelPassesLists(m, policy));
}

/** Tightens caller signals so routing can never exceed the effective ceiling. */
export function tightenSignalsForCeiling(signals: TaskSignals, ceiling: PolicyTierName): TaskSignals {
  const bounds = policyTierBounds(ceiling);
  const callerMax = signals.maxTier;
  const maxTier = callerMax !== undefined && callerMax < bounds.maxTier ? callerMax : bounds.maxTier;
  const localOnly = bounds.localOnly || signals.localOnly === true;
  const out: TaskSignals = { ...signals, maxTier };
  return localOnly ? { ...out, localOnly: true } : out;
}

/** Resolves the exceed behavior: role policy first, then engine default, then "deny". */
export function resolveOnExceed(policy: RoleTierPolicy, engineDefault: OnExceedAction | undefined): OnExceedAction {
  return policy.onExceed ?? engineDefault ?? "deny";
}
