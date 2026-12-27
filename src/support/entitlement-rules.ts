/**
 * Per-account versioning rule: which releases a signed license may install.
 * Includes the 2-Year Early Adopter Update Guarantee and perpetual snapshot fallback.
 *
 * @packageDocumentation
 */
import { isIsoDate, parseSemver, type SemverParts } from "./license-dates.js";

export type PaidLicenseType = "perpetual_snapshot" | "subscription";
export type LicenseType = "community" | PaidLicenseType;
export type EntitlementTier = "free" | "core" | "standard" | "complex" | "full_practice";

/** Versioning entitlement embedded in (or derived from) a signed license key. */
export interface VersionEntitlement {
  readonly license_type: PaidLicenseType;
  /** Last release date covered by the paid term, or null when unbounded. */
  readonly entitled_through: string | null;
  /** `major.minor` branch that keeps receiving critical patches, or null. */
  readonly snapshot_branch: string | null;
  /** Last day of the included early-adopter updates window, or null. */
  readonly updatesThrough?: string | null;
  /** Explicit critical patch versions; when absent, patch releases (> 0) on the branch qualify. */
  readonly critical_patches?: readonly string[];
}

function onSnapshotBranch(parts: SemverParts, ent: VersionEntitlement): boolean {
  return ent.snapshot_branch !== null && parts.branch === ent.snapshot_branch;
}

function listedPatch(releaseSemver: string, listed: readonly string[]): boolean {
  return listed.includes(releaseSemver.trim().replace(/^v/, ""));
}

function isCriticalPatch(releaseSemver: string, parts: SemverParts, ent: VersionEntitlement): boolean {
  if (!onSnapshotBranch(parts, ent)) return false;
  const listed = ent.critical_patches;
  if (listed !== undefined) return listedPatch(releaseSemver, listed);
  return parts.patch > 0;
}

function dateCovered(releaseDate: string, through: string | null): boolean | null {
  if (through === null) return null;
  if (!isIsoDate(through)) return null;
  return releaseDate <= through;
}

function withinEntitlement(releaseDate: string, ent: VersionEntitlement): boolean | null {
  const through = dateCovered(releaseDate, ent.entitled_through);
  if (through !== null) return through;
  if (ent.entitled_through !== null) return null;
  return ent.license_type === "subscription";
}

function withinEarlyAdopter(releaseDate: string, ent: VersionEntitlement): boolean {
  const through = ent.updatesThrough ?? null;
  if (through === null) return false;
  return dateCovered(releaseDate, through) === true;
}

/**
 * Decides whether a release may be installed under an entitlement.
 * Releases on or before `entitled_through` or `updatesThrough` are allowed,
 * plus critical patches on the same `snapshot_branch`. After the early-adopter
 * window the installed snapshot remains usable (perpetual fallback).
 * Malformed dates or versions fail closed.
 */
export function isVersionEntitled(
  releaseDate: string,
  releaseSemver: string,
  entitlement: VersionEntitlement,
): boolean {
  const parts = parseSemver(releaseSemver);
  if (parts === null || !isIsoDate(releaseDate)) return false;
  const within = withinEntitlement(releaseDate, entitlement);
  if (within === null) return false;
  if (within || withinEarlyAdopter(releaseDate, entitlement)) return true;
  return isCriticalPatch(releaseSemver, parts, entitlement);
}

/** True when the current install remains licensed after the updates window ends. */
export function perpetualFallbackActive(entitlement: VersionEntitlement, today: string): boolean {
  if (!isIsoDate(today)) return false;
  if (entitlement.license_type !== "perpetual_snapshot") return false;
  const through = entitlement.updatesThrough ?? entitlement.entitled_through;
  if (through === null) return true;
  if (!isIsoDate(through)) return false;
  return today > through;
}
