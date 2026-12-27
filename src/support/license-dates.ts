/**
 * Strict date and semver parsing shared by license entitlement checks.
 *
 * @packageDocumentation
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SEMVER = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+][0-9A-Za-z.-]{0,64})?$/;
const MONTHS_PER_YEAR = 12;
const EARLY_ADOPTER_YEARS = 2;

/** Parsed `major.minor` branch and patch number of a semantic version. */
export interface SemverParts {
  readonly branch: string;
  readonly patch: number;
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = ISO_DATE.exec(value);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Parses a semantic version, or returns null when malformed. */
export function parseSemver(value: unknown): SemverParts | null {
  if (typeof value !== "string") return null;
  const m = SEMVER.exec(value.trim());
  if (m === null) return null;
  return { branch: `${String(Number(m[1]))}.${String(Number(m[2]))}`, patch: Number(m[3]) };
}

/** UTC calendar date of a moment, as YYYY-MM-DD. */
export function utcDayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Same UTC day `months` later, clamped to the last day of a shorter month. */
export function addUtcMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, last));
  return result;
}

/** Last day of the 2-Year Early Adopter Update Guarantee for an issue timestamp. */
export function earlyAdopterUpdatesThrough(issuedAt: Date): string {
  return utcDayOf(addUtcMonths(issuedAt, MONTHS_PER_YEAR * EARLY_ADOPTER_YEARS));
}
