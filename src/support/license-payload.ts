/**
 * Maps a signature-verified license payload to a PII-free entitlement.
 * Account email, license id, and notes are never copied into the result.
 *
 * @packageDocumentation
 */
import { earlyAdopterUpdatesThrough, isIsoDate, parseSemver } from "./license-dates.js";
import type { EntitlementTier, PaidLicenseType, VersionEntitlement } from "./entitlement-rules.js";
import {
  defaultSeatsForTier,
  isAcceptedProductSku,
  resolveEntitlementTier,
  seatsAllowedForTier,
} from "./license-sku.js";

const MAX_TEXT_FIELD = 254;
const SNAPSHOT_BRANCH = /^\d{1,6}\.\d{1,6}$/;
const MS_PER_SECOND = 1000;
const MAX_CRITICAL_PATCHES = 256;
const MAX_ISSUED_AT = 253_402_300_799;

/** Verified, PII-free view of a license key. */
export interface LicenseEntitlement extends VersionEntitlement {
  readonly tier: EntitlementTier;
  readonly productSku: string;
  readonly seats: number;
}

type Payload = Record<string, unknown>;

function field(record: Payload, name: string): unknown {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

function isBoundedText(value: unknown): boolean {
  return typeof value === "string" && value.length <= MAX_TEXT_FIELD;
}

function isSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function secondsToIsoDate(seconds: number): string | null {
  const dt = new Date(seconds * MS_PER_SECOND);
  return Number.isFinite(dt.getTime()) ? dt.toISOString().slice(0, 10) : null;
}

function issuedAtDate(p: Payload): Date | null {
  const issued = field(p, "issuedAt");
  if (!isSeconds(issued) || issued > MAX_ISSUED_AT) return null;
  return new Date(issued * MS_PER_SECOND);
}

function legacyShapeValid(p: Payload): boolean {
  const expires = field(p, "expiresAt");
  const checks = [
    isBoundedText(field(p, "licenseId")),
    isBoundedText(field(p, "productSku")),
    isBoundedText(field(p, "tier")),
    isSeconds(field(p, "issuedAt")),
    expires === null || isSeconds(expires),
  ];
  return checks.every(Boolean);
}

function readLicenseType(p: Payload): PaidLicenseType | null {
  const declared = field(p, "license_type");
  if (declared === "perpetual_snapshot" || declared === "subscription") return declared;
  if (declared !== undefined) return null;
  return field(p, "expiresAt") === null ? "perpetual_snapshot" : "subscription";
}

function readEntitledThrough(p: Payload): string | null | undefined {
  const declared = field(p, "entitled_through");
  if (declared === null) return null;
  if (declared !== undefined) return isIsoDate(declared) ? declared : undefined;
  const expires = field(p, "expiresAt");
  if (!isSeconds(expires)) return null;
  return secondsToIsoDate(expires) ?? undefined;
}

function readSnapshotBranch(p: Payload): string | null | undefined {
  const declared = field(p, "snapshot_branch");
  if (declared === undefined || declared === null) return null;
  return typeof declared === "string" && SNAPSHOT_BRANCH.test(declared) ? declared : undefined;
}

function readCriticalPatches(p: Payload): readonly string[] | undefined {
  const declared = field(p, "critical_patches");
  if (!Array.isArray(declared)) return undefined;
  return declared.filter((v): v is string => typeof v === "string" && parseSemver(v) !== null).slice(0, MAX_CRITICAL_PATCHES);
}

function readUpdatesThrough(p: Payload, licenseType: PaidLicenseType): string | null | undefined {
  const declared = field(p, "updatesThrough");
  if (declared === null) return null;
  if (declared !== undefined) return isIsoDate(declared) ? declared : undefined;
  if (licenseType !== "perpetual_snapshot") return null;
  const issued = issuedAtDate(p);
  return issued === null ? undefined : earlyAdopterUpdatesThrough(issued);
}

function readSeats(p: Payload, tier: EntitlementTier): number | null {
  const declared = field(p, "seats");
  const seats = declared === undefined ? defaultSeatsForTier(tier) : declared;
  return typeof seats === "number" && seatsAllowedForTier(tier, seats) ? seats : null;
}

function entitlementBase(
  p: Payload,
  licenseType: PaidLicenseType,
  through: string | null,
  branch: string | null,
): LicenseEntitlement | null {
  const sku = field(p, "productSku");
  if (!isAcceptedProductSku(sku)) return null;
  const tier = resolveEntitlementTier(field(p, "tier"));
  const seats = readSeats(p, tier);
  const updatesThrough = readUpdatesThrough(p, licenseType);
  if (seats === null || updatesThrough === undefined) return null;
  return {
    license_type: licenseType,
    entitled_through: through,
    snapshot_branch: branch,
    updatesThrough,
    tier,
    productSku: sku.trim(),
    seats,
  };
}

/** Builds the entitlement from a verified payload, or null when fields are invalid. */
export function toEntitlement(p: Payload): LicenseEntitlement | null {
  if (!legacyShapeValid(p)) return null;
  const licenseType = readLicenseType(p);
  const through = readEntitledThrough(p);
  const branch = readSnapshotBranch(p);
  if (licenseType === null || through === undefined || branch === undefined) return null;
  const base = entitlementBase(p, licenseType, through, branch);
  if (base === null) return null;
  const critical = readCriticalPatches(p);
  return critical === undefined ? base : { ...base, critical_patches: critical };
}
