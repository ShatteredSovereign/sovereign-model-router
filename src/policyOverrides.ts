/**
 * Temporary per-seat and per-engagement tier elevation overrides with
 * strict expiry validation and scope matching that fails closed.
 *
 * @packageDocumentation
 */
import { isPolicyTierName, isSafePolicyId, parseStrictIsoTimestamp } from "./policyTiers.js";
import type { PolicyTierName } from "./policyTiers.js";

/** Stored temporary tier elevation granted by an owner or partner. */
export interface TierOverride {
  readonly overrideId: string;
  readonly seatId: string;
  readonly maxTier: PolicyTierName;
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly expiresAt: string;
  readonly grantedBySeatId: string;
  readonly reason: string;
  readonly grantedAt: string;
  readonly revokedAt?: string;
  readonly revokedBySeatId?: string;
}

/** Owner/partner request to grant a temporary tier elevation. */
export interface TierOverrideGrant {
  readonly seatId: string;
  readonly maxTier: PolicyTierName;
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly expiresAt: string;
  readonly grantedBySeatId: string;
  readonly reason: string;
  readonly workstation?: string;
}

/** Client/engagement scope carried by a routed request. */
export interface PolicyScope {
  readonly clientId?: string;
  readonly engagementId?: string;
}

const MAX_REASON_LENGTH = 500;

function optionalScopeOk(value: string | undefined): boolean {
  return value === undefined || isSafePolicyId(value);
}

/** Returns a validation error message for a grant, or null when the grant is well-formed. */
export function validateOverrideGrant(grant: TierOverrideGrant, nowMs: number): string | null {
  if (!grant || typeof grant !== "object") return "Override grant must be an object";
  return identityProblem(grant) ?? scopeProblem(grant) ?? reasonProblem(grant.reason) ?? expiryProblem(grant.expiresAt, nowMs);
}

function identityProblem(grant: TierOverrideGrant): string | null {
  if (!isSafePolicyId(grant.seatId)) return "Override seatId is invalid";
  if (!isSafePolicyId(grant.grantedBySeatId)) return "Override grantedBySeatId is invalid";
  if (!isPolicyTierName(grant.maxTier)) return "Override maxTier is not a known policy tier";
  return null;
}

function scopeProblem(grant: TierOverrideGrant): string | null {
  if (!optionalScopeOk(grant.clientId) || !optionalScopeOk(grant.engagementId)) return "Override scope identifier is invalid";
  return null;
}

function reasonProblem(reason: unknown): string | null {
  if (typeof reason !== "string" || reason.trim().length === 0 || reason.length > MAX_REASON_LENGTH) {
    return "Override reason is required (1..500 characters)";
  }
  return null;
}

function expiryProblem(expiresAt: unknown, nowMs: number): string | null {
  const expiry = parseStrictIsoTimestamp(expiresAt);
  if (expiry === null) return "Override expiresAt is not a strict ISO-8601 timestamp with zone";
  if (!Number.isFinite(nowMs) || expiry <= nowMs) return "Override expiresAt must be in the future";
  return null;
}

/** True when an override is neither revoked nor expired at nowMs; malformed expiry counts as expired. */
export function isOverrideActive(override: TierOverride, nowMs: number): boolean {
  if (override.revokedAt !== undefined) return false;
  const expiry = parseStrictIsoTimestamp(override.expiresAt);
  if (expiry === null || !Number.isFinite(nowMs)) return false;
  return nowMs < expiry;
}

function scopeFieldMatches(required: string | undefined, actual: string | undefined): boolean {
  if (required === undefined) return true;
  return actual !== undefined && actual === required;
}

/**
 * True when an override applies to the request scope. A client- or
 * engagement-scoped override never applies when the request omits or
 * mismatches that scope (prevents cross-client leakage).
 */
export function overrideMatchesScope(override: TierOverride, scope: PolicyScope): boolean {
  return (
    scopeFieldMatches(override.clientId, scope.clientId) &&
    scopeFieldMatches(override.engagementId, scope.engagementId)
  );
}
