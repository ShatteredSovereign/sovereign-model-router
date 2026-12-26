/**
 * Fail-closed validation for untyped TaskSignals JSON loaded by the CLI.
 *
 * @packageDocumentation
 */
import { VALID_CAPABILITIES, VALID_TIERS } from "./constants.js";
import type { ModelCapability, ModelTier, TaskSignals } from "./types.js";
import { isPrototypeKey } from "./validation.js";

const BOOLEAN_KEYS = [
  "requiresVision",
  "requiresStrictSchema",
  "requiresMathInvariants",
  "requiresMultiStepReasoning",
  "localOnly",
  "deterministicEligible",
] as const;

const NON_NEGATIVE_KEYS = [
  "inputChars",
  "estimatedInputTokens",
  "estimatedOutputTokens",
  "pageCount",
  "maxCostUsd",
  "maxLatencyMs",
] as const;

const TIER_KEYS = ["minTier", "maxTier"] as const;

const ALLOWED_KEYS = new Set<string>([
  ...BOOLEAN_KEYS,
  ...NON_NEGATIVE_KEYS,
  ...TIER_KEYS,
  "requiredCapabilities",
]);

/** Validation outcome for a TaskSignals payload. */
export interface TaskSignalsValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly signals: TaskSignals;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pushUnknownAndPrototypeKeys(record: Record<string, unknown>, errors: string[]): void {
  for (const key of Object.keys(record)) {
    if (isPrototypeKey(key)) errors.push(`Task signals contain forbidden key "${key}".`);
    else if (!ALLOWED_KEYS.has(key)) errors.push(`Unknown task signal "${key}".`);
  }
}

function validateBooleanFields(record: Record<string, unknown>, errors: string[]): void {
  for (const key of BOOLEAN_KEYS) {
    if (record[key] === undefined) continue;
    if (typeof record[key] !== "boolean") errors.push(`${key} must be a boolean.`);
  }
}

function validateNonNegativeFields(record: Record<string, unknown>, errors: string[]): void {
  for (const key of NON_NEGATIVE_KEYS) {
    const value = record[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      errors.push(`${key} must be a finite number >= 0.`);
    }
  }
}

function validateTierFields(record: Record<string, unknown>, errors: string[]): void {
  for (const key of TIER_KEYS) {
    const value = record[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !VALID_TIERS.has(value as ModelTier)) {
      errors.push(`${key} must be 0, 1, 2, or 3.`);
    }
  }
}

function validateRequiredCapabilities(record: Record<string, unknown>, errors: string[]): void {
  const caps = record["requiredCapabilities"];
  if (caps === undefined) return;
  if (!Array.isArray(caps)) {
    errors.push("requiredCapabilities must be an array.");
    return;
  }
  for (const cap of caps) {
    if (typeof cap !== "string" || !VALID_CAPABILITIES.has(cap as ModelCapability)) {
      errors.push(`requiredCapabilities contains unknown capability "${String(cap)}".`);
    }
  }
}

/**
 * Validates untyped JSON as {@link TaskSignals}. Invalid privacy, budget, or
 * numeric fields fail closed instead of being ignored (FM-001 / FM-029).
 */
export function validateTaskSignals(input: unknown): TaskSignalsValidationResult {
  if (!isPlainObject(input)) {
    return { valid: false, errors: ["Task signals must be a JSON object."], signals: {} };
  }
  const errors: string[] = [];
  pushUnknownAndPrototypeKeys(input, errors);
  validateBooleanFields(input, errors);
  validateNonNegativeFields(input, errors);
  validateTierFields(input, errors);
  validateRequiredCapabilities(input, errors);
  if (errors.length > 0) return { valid: false, errors, signals: {} };
  return { valid: true, errors, signals: input as TaskSignals };
}
