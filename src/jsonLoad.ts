/**
 * Fail-closed JSON parsing with NUL rejection and nesting-depth limits.
 *
 * @packageDocumentation
 */
import { MAX_JSON_DEPTH } from "./constants.js";
import { containsNul, jsonExceedsDepth } from "./inputGuards.js";

/** Parses JSON text, rejecting NUL bytes, malformed input, and deep nesting. */
export function parseJsonFailClosed(raw: string, label: string): unknown {
  if (containsNul(raw)) {
    throw new Error(`${label} must not contain NUL bytes.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
  if (jsonExceedsDepth(parsed, MAX_JSON_DEPTH)) {
    throw new Error(`${label} exceeds maximum JSON nesting depth of ${MAX_JSON_DEPTH}.`);
  }
  return parsed;
}
