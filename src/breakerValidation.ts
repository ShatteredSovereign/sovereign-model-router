/**
 * Fail-closed validation for optional circuit-breaker router config (FM-029).
 *
 * @packageDocumentation
 */
import type { RouterConfig } from "./types.js";

function isBreakerObject(value: unknown): value is { failureThreshold?: unknown; cooldownMs?: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateBreakerThreshold(value: unknown, errors: string[]): void {
  if (!Number.isInteger(value) || (value as number) < 1) {
    errors.push("circuitBreaker.failureThreshold must be an integer >= 1.");
  }
}

function validateBreakerCooldown(value: unknown, errors: string[]): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    errors.push("circuitBreaker.cooldownMs must be a finite number >= 0.");
  }
}

/** Validates {@link RouterConfig.circuitBreaker} when the field is present. */
export function validateCircuitBreaker(cfg: Partial<RouterConfig>, errors: string[]): void {
  const breaker = cfg.circuitBreaker;
  if (breaker === undefined) return;
  if (!isBreakerObject(breaker)) {
    errors.push("circuitBreaker must be an object with failureThreshold and cooldownMs.");
    return;
  }
  validateBreakerThreshold(breaker.failureThreshold, errors);
  validateBreakerCooldown(breaker.cooldownMs, errors);
}
