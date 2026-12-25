/**
 * Deterministic in-memory per-model circuit breaker and cooldown tracker.
 *
 * @packageDocumentation
 */
import {
  DEFAULT_BREAKER_COOLDOWN_MS,
  DEFAULT_BREAKER_FAILURE_THRESHOLD,
} from "./constants.js";
import type { CircuitBreakerConfig } from "./types.js";

/** Snapshot of a single model's circuit breaker state. */
export interface BreakerSnapshot {
  /** Number of consecutive failures recorded. */
  readonly consecutiveFailures: number;
  /** Epoch milliseconds until which the circuit stays open, or 0 when closed. */
  readonly openUntilMs: number;
}

/**
 * Tracks consecutive failures per model id and opens a cooldown circuit
 * when failures reach {@link CircuitBreakerConfig.failureThreshold}.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly states = new Map<string, BreakerSnapshot>();

  /** Creates a new CircuitBreaker with optional config and clock injection. */
  public constructor(config?: Partial<CircuitBreakerConfig>, now: () => number = () => Date.now()) {
    const rawThreshold = config?.failureThreshold;
    const rawCooldown = config?.cooldownMs;
    this.failureThreshold = typeof rawThreshold === "number" && Number.isFinite(rawThreshold)
      ? Math.max(1, Math.floor(rawThreshold))
      : DEFAULT_BREAKER_FAILURE_THRESHOLD;
    this.cooldownMs = typeof rawCooldown === "number" && Number.isFinite(rawCooldown)
      ? Math.max(0, rawCooldown)
      : DEFAULT_BREAKER_COOLDOWN_MS;
    this.now = now;
  }

  /** Return true when the model is currently in cooldown and should be skipped. */
  public isOpen(modelId: string): boolean {
    const state = this.states.get(modelId);
    if (!state || state.openUntilMs === 0) {
      return false;
    }
    if (this.now() >= state.openUntilMs) {
      this.states.set(modelId, { consecutiveFailures: 0, openUntilMs: 0 });
      return false;
    }
    return true;
  }

  /** Record a successful call, closing any half-open/previous failure count. */
  public recordSuccess(modelId: string): void {
    this.states.set(modelId, { consecutiveFailures: 0, openUntilMs: 0 });
  }

  /** Record a provider failure and open the circuit if threshold is reached. */
  public recordFailure(modelId: string): void {
    const prev = this.states.get(modelId);
    const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
    const openUntilMs = consecutiveFailures >= this.failureThreshold ? this.now() + this.cooldownMs : 0;
    this.states.set(modelId, { consecutiveFailures, openUntilMs });
  }

  /** Inspect the current breaker snapshot for a model id. */
  public getState(modelId: string): BreakerSnapshot {
    return this.states.get(modelId) ?? { consecutiveFailures: 0, openUntilMs: 0 };
  }

  /** Clear breaker state for one model or all models. */
  public reset(modelId?: string): void {
    if (modelId === undefined) {
      this.states.clear();
      return;
    }
    this.states.delete(modelId);
  }
}
