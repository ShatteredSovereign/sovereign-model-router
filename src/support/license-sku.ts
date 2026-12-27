/**
 * Product SKU and signed-key scale checks for sovereign-model-router.
 * Accepts the standalone SKU and the four Full Scale Bundle tiers.
 *
 * @packageDocumentation
 */
import type { EntitlementTier } from "./entitlement-rules.js";

/** Standalone Model Router product SKU. */
export const MODEL_ROUTER_SKU = "sovereign-model-router";

/** Full Scale Bundle SKU that includes Model Router at every scale. */
export const SUITE_SKU = "sovereign-suite";

const ACCEPTED_SKUS: ReadonlySet<string> = new Set<string>([MODEL_ROUTER_SKU, SUITE_SKU]);

/** Seat ceiling for each signed-key scale. Multi-Partner Firm is capped at 10. */
export const SCALE_MAX_SEATS: ReadonlyMap<EntitlementTier, number> = new Map<EntitlementTier, number>([
  ["free", 1],
  ["core", 1],
  ["standard", 3],
  ["complex", 3],
  ["full_practice", 10],
]);

/** Display names for the four signed-key bundle scales. */
export const SCALE_LABELS: ReadonlyMap<EntitlementTier, string> = new Map<EntitlementTier, string>([
  ["free", "Community"],
  ["core", "Personal"],
  ["standard", "Business"],
  ["complex", "Solo CPA"],
  ["full_practice", "Multi-Partner Firm"],
]);

const TIER_ALIASES: ReadonlyMap<string, EntitlementTier> = new Map<string, EntitlementTier>([
  ["free", "free"],
  ["core", "core"],
  ["standard", "standard"],
  ["complex", "complex"],
  ["full_practice", "full_practice"],
  ["full-practice", "full_practice"],
  ["personal", "core"],
  ["business", "standard"],
  ["solo", "standard"],
  ["solo-cpa", "complex"],
  ["practice", "complex"],
  ["small-firm", "complex"],
  ["multi-preparer", "full_practice"],
  ["firm", "full_practice"],
]);

/** True when the signed SKU may activate sovereign-model-router. */
export function isAcceptedProductSku(sku: unknown): sku is string {
  return typeof sku === "string" && ACCEPTED_SKUS.has(sku.trim());
}

/** Maps a signed tier string onto a known scale, defaulting unknown values to core. */
export function resolveEntitlementTier(tier: unknown): EntitlementTier {
  if (typeof tier !== "string") return "core";
  return TIER_ALIASES.get(tier.trim().toLowerCase()) ?? "core";
}

/** True when `seats` is an integer within the scale ceiling (Firm max 10). */
export function seatsAllowedForTier(tier: EntitlementTier, seats: unknown): boolean {
  if (typeof seats !== "number" || !Number.isInteger(seats) || seats < 1) return false;
  const max = SCALE_MAX_SEATS.get(tier) ?? 1;
  return seats <= max;
}

/** Default seat count when a signed payload omits seats. */
export function defaultSeatsForTier(tier: EntitlementTier): number {
  if (tier === "full_practice") return 9;
  if (tier === "standard" || tier === "complex") return 3;
  return 1;
}
