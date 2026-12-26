/**
 * Owner-configurable role tier policies: ceilings, model/provider allow and
 * deny lists, per-role spend caps, and exceed behavior.
 *
 * @packageDocumentation
 */
import {
  DEFAULT_ROLE_TIER_CEILINGS,
  isPolicyTierName,
  isSafePolicyId,
  isSeatRole,
} from "./policyTiers.js";
import type { OnExceedAction, PolicyTierName, SeatRole } from "./policyTiers.js";
import { validateOptionalCapCents } from "./seatSpend.js";
import type { SeatSpendCaps } from "./seatSpend.js";
import type { ProviderKind } from "./types.js";

/** Owner-configurable policy for one seat role. */
export interface RoleTierPolicy extends SeatSpendCaps {
  /** Maximum model tier this role may use. */
  readonly maxTier: PolicyTierName;
  /** Optional explicit allowlist of model profile ids or upstream model ids. */
  readonly allowedModelIds?: readonly string[];
  /** Optional explicit denylist of model profile ids or upstream model ids. */
  readonly deniedModelIds?: readonly string[];
  /** Optional explicit allowlist of providers. */
  readonly allowedProviders?: readonly ProviderKind[];
  /** Optional explicit denylist of providers. */
  readonly deniedProviders?: readonly ProviderKind[];
  /** Behavior when an explicitly requested model exceeds this policy (default "deny"). */
  readonly onExceed?: OnExceedAction;
}

/** Registered seat bound to a role, with optional per-seat spend cap overrides. */
export interface SeatRegistration extends SeatSpendCaps {
  readonly seatId: string;
  readonly role: SeatRole;
}

const MAX_MODEL_LIST_ENTRIES = 256;
const MAX_PROVIDER_LIST_ENTRIES = 32;

const PROVIDER_KINDS: ReadonlySet<string> = new Set<string>([
  "deterministic",
  "openai",
  "openai-compatible",
  "openrouter",
  "anthropic",
  "gemini",
  "xai",
  "ollama",
  "custom",
]);

function validateIdList(list: readonly string[] | undefined, label: string): readonly string[] | undefined {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > MAX_MODEL_LIST_ENTRIES) throw new RangeError(`${label} must be an array of at most ${MAX_MODEL_LIST_ENTRIES} ids`);
  for (const id of list) {
    if (!isSafePolicyId(id)) throw new RangeError(`${label} contains an invalid identifier`);
  }
  return Object.freeze([...list]);
}

function validateProviderList(
  list: readonly ProviderKind[] | undefined,
  label: string,
): readonly ProviderKind[] | undefined {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > MAX_PROVIDER_LIST_ENTRIES) throw new RangeError(`${label} must be an array of providers`);
  for (const kind of list) {
    if (typeof kind !== "string" || !PROVIDER_KINDS.has(kind)) throw new RangeError(`${label} contains an unknown provider`);
  }
  return Object.freeze([...list]);
}

function assignIfDefined<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
  if (value !== undefined) target[key] = value;
}

/** Validates and freezes an owner-supplied role policy (fails closed on malformed values). */
export function normalizeRolePolicy(policy: RoleTierPolicy): RoleTierPolicy {
  if (!policy || typeof policy !== "object" || !isPolicyTierName(policy.maxTier)) {
    throw new RangeError("Role policy maxTier must be a known policy tier");
  }
  if (policy.onExceed !== undefined && policy.onExceed !== "deny" && policy.onExceed !== "downgrade") {
    throw new RangeError('Role policy onExceed must be "deny" or "downgrade"');
  }
  const out: { -readonly [K in keyof RoleTierPolicy]: RoleTierPolicy[K] } = { maxTier: policy.maxTier };
  assignIfDefined(out, "allowedModelIds", validateIdList(policy.allowedModelIds, "allowedModelIds"));
  assignIfDefined(out, "deniedModelIds", validateIdList(policy.deniedModelIds, "deniedModelIds"));
  assignIfDefined(out, "allowedProviders", validateProviderList(policy.allowedProviders, "allowedProviders"));
  assignIfDefined(out, "deniedProviders", validateProviderList(policy.deniedProviders, "deniedProviders"));
  assignIfDefined(out, "dailyCapCents", validateOptionalCapCents(policy.dailyCapCents, "dailyCapCents"));
  assignIfDefined(out, "monthlyCapCents", validateOptionalCapCents(policy.monthlyCapCents, "monthlyCapCents"));
  assignIfDefined(out, "onExceed", policy.onExceed);
  return Object.freeze(out);
}

/** Builds the role policy table from firm defaults plus owner overrides. */
export function buildRolePolicies(
  overrides?: ReadonlyMap<SeatRole, RoleTierPolicy>,
): Map<SeatRole, RoleTierPolicy> {
  const table = new Map<SeatRole, RoleTierPolicy>();
  for (const [role, maxTier] of DEFAULT_ROLE_TIER_CEILINGS) {
    table.set(role, Object.freeze({ maxTier }));
  }
  if (!overrides) return table;
  for (const [role, policy] of overrides) {
    if (!isSeatRole(role)) throw new RangeError(`Unknown seat role "${String(role)}"`);
    table.set(role, normalizeRolePolicy(policy));
  }
  return table;
}

/** True when a model is permitted by the policy's model and provider allow/deny lists. */
export function modelPassesLists(
  model: { readonly id: string; readonly modelId: string; readonly provider: ProviderKind },
  policy: RoleTierPolicy,
): boolean {
  const ids = [model.id, model.modelId];
  if (!listAllows(policy.allowedModelIds, ids, false) || !listAllows(policy.deniedModelIds, ids, true)) return false;
  const providers = [model.provider];
  return listAllows(policy.allowedProviders, providers, false) && listAllows(policy.deniedProviders, providers, true);
}

function listAllows(list: readonly string[] | undefined, values: readonly string[], denyList: boolean): boolean {
  if (list === undefined) return true;
  const hit = values.some((v) => list.includes(v));
  return denyList ? !hit : hit;
}
