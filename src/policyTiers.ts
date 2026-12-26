/**
 * Owner-controlled seat roles and model tier ceilings: role vocabulary,
 * built-in firm defaults, tier ranking, and identifier/timestamp validation.
 *
 * @packageDocumentation
 */
import { isPrototypeKey } from "./validation.js";
import type { ModelTier } from "./types.js";

/** Firm seat roles, ordered from least to most privileged. */
export type SeatRole =
  | "intern"
  | "bookkeeper"
  | "staff_accountant"
  | "senior_accountant"
  | "manager"
  | "partner"
  | "owner";

/** Named policy tier ceiling an owner assigns to a role or temporary override. */
export type PolicyTierName = "local_only" | "fast" | "standard" | "frontier_reasoning";

/** Action taken when an explicit model request exceeds the effective ceiling. */
export type OnExceedAction = "deny" | "downgrade";

/** Numeric routing bounds implied by a policy tier ceiling. */
export interface PolicyTierBounds {
  readonly maxTier: ModelTier;
  readonly localOnly: boolean;
}

const TIER_RANKS: ReadonlyMap<PolicyTierName, number> = new Map<PolicyTierName, number>([
  ["local_only", 0],
  ["fast", 1],
  ["standard", 2],
  ["frontier_reasoning", 3],
]);

const POLICY_TIER_NAMES: ReadonlySet<string> = new Set<string>(TIER_RANKS.keys());

const TIER_BOUNDS: ReadonlyMap<PolicyTierName, PolicyTierBounds> = new Map<PolicyTierName, PolicyTierBounds>([
  ["local_only", { maxTier: 1, localOnly: true }],
  ["fast", { maxTier: 1, localOnly: false }],
  ["standard", { maxTier: 2, localOnly: false }],
  ["frontier_reasoning", { maxTier: 3, localOnly: false }],
]);

const SEAT_ROLES: ReadonlySet<string> = new Set<string>([
  "intern",
  "bookkeeper",
  "staff_accountant",
  "senior_accountant",
  "manager",
  "partner",
  "owner",
]);

/** Roles permitted to grant or revoke temporary tier overrides. */
export const OVERRIDE_GRANTOR_ROLES: ReadonlySet<SeatRole> = new Set<SeatRole>(["partner", "owner"]);

/** Built-in firm defaults: interns/bookkeepers capped at fast, staff/seniors at standard, managers+ unlocked. */
export const DEFAULT_ROLE_TIER_CEILINGS: ReadonlyMap<SeatRole, PolicyTierName> = new Map<SeatRole, PolicyTierName>([
  ["intern", "fast"],
  ["bookkeeper", "fast"],
  ["staff_accountant", "standard"],
  ["senior_accountant", "standard"],
  ["manager", "frontier_reasoning"],
  ["partner", "frontier_reasoning"],
  ["owner", "frontier_reasoning"],
]);

/** Maximum accepted length for seat, client, engagement, model, and workstation identifiers. */
export const MAX_POLICY_ID_LENGTH = 128;

/** True when value is a known {@link SeatRole}. */
export function isSeatRole(value: unknown): value is SeatRole {
  return typeof value === "string" && SEAT_ROLES.has(value);
}

/** True when value is a known {@link PolicyTierName}. */
export function isPolicyTierName(value: unknown): value is PolicyTierName {
  return typeof value === "string" && POLICY_TIER_NAMES.has(value);
}

/** Returns the routing bounds for a policy tier ceiling. */
export function policyTierBounds(tier: PolicyTierName): PolicyTierBounds {
  return TIER_BOUNDS.get(tier) ?? { maxTier: 1, localOnly: true };
}

/** Returns the higher of two policy tier ceilings. */
export function maxPolicyTier(a: PolicyTierName, b: PolicyTierName): PolicyTierName {
  const rankA = TIER_RANKS.get(a) ?? 0;
  const rankB = TIER_RANKS.get(b) ?? 0;
  return rankB > rankA ? b : a;
}

/** True when a model profile fits within a policy tier ceiling. */
export function modelFitsCeiling(model: { readonly tier: ModelTier; readonly local: boolean }, tier: PolicyTierName): boolean {
  const bounds = policyTierBounds(tier);
  if (model.tier > bounds.maxTier) return false;
  return !bounds.localOnly || model.local;
}

const INVISIBLE_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];

function isInvisibleCodePoint(cp: number): boolean {
  return INVISIBLE_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
}

function hasControlOrInvisible(value: string): boolean {
  for (const ch of value) {
    if (isInvisibleCodePoint(ch.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

/**
 * Validates an untrusted identifier: non-empty trimmed string, bounded length,
 * no control/invisible/bidi characters, and not a prototype-pollution key.
 */
export function isSafePolicyId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_POLICY_ID_LENGTH) return false;
  if (value.trim() !== value) return false;
  if (hasControlOrInvisible(value)) return false;
  return !isPrototypeKey(value);
}

const MAX_HOUR = 23;
const MAX_MINUTE_OR_SECOND = 59;

function isValidClockTime(hh: number, mm: number, ss: number): boolean {
  return hh <= MAX_HOUR && mm <= MAX_MINUTE_OR_SECOND && ss <= MAX_MINUTE_OR_SECOND;
}

const MAX_ISO_TIMESTAMP_LENGTH = 40;

const STRICT_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/u;

function isRealCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function matchStrictIso(value: unknown): RegExpExecArray | null {
  if (typeof value !== "string" || value.length > MAX_ISO_TIMESTAMP_LENGTH) return null;
  const match = STRICT_ISO.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return null;
  return match;
}

function groupNumber(match: RegExpExecArray, index: number): number {
  return Number(match[index] ?? "-1");
}

function partsAreValidCalendar(match: RegExpExecArray): boolean {
  const dateOk = isRealCalendarDate(groupNumber(match, 1), groupNumber(match, 2), groupNumber(match, 3));
  const timeOk = isValidClockTime(groupNumber(match, 4), groupNumber(match, 5), groupNumber(match, 6));
  return dateOk && timeOk;
}

/**
 * Parses a strict ISO-8601 timestamp with an explicit zone into epoch ms.
 * Returns null for malformed, zone-less, or impossible calendar values (fail closed).
 */
export function parseStrictIsoTimestamp(value: unknown): number | null {
  const match = matchStrictIso(value);
  if (match === null || typeof value !== "string") return null;
  return partsAreValidCalendar(match) ? Date.parse(value) : null;
}
