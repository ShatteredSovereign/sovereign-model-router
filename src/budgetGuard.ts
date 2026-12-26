/**
 * Hard spend-cap guardrail preventing BYOK bill shock across session and UTC
 * daily windows. Uses integer micro-cent accounting and fails closed on invalid
 * or non-finite caps (FM-029).
 *
 * @packageDocumentation
 */
import { BYOK_COST_DISCLOSURE, MICRO_CENTS_PER_CENT, microCentsToCents } from "./rateTable.js";

/** Default safe session spend cap ($5.00 = 500 cents) when enabled without override. */
export const DEFAULT_SESSION_CAP_CENTS = 500;

/** Default safe daily spend cap ($20.00 = 2000 cents) when enabled without override. */
export const DEFAULT_DAILY_CAP_CENTS = 2000;

/** Configuration for {@link BudgetGuard}. */
export interface BudgetGuardConfig {
  /** Maximum session spend in whole US cents (defaults to 500 = $5.00). */
  readonly sessionCapCents?: number;
  /** Maximum UTC-day spend in whole US cents (defaults to 2000 = $20.00). */
  readonly dailyCapCents?: number;
  /** Optional injectable clock returning epoch milliseconds. */
  readonly now?: () => number;
}

/** Snapshot of current session and daily spend against configured caps. */
export interface BudgetSnapshot {
  readonly sessionSpentMicroCents: number;
  readonly sessionSpentCents: number;
  readonly sessionCapCents: number;
  readonly sessionRemainingCents: number;
  readonly dailySpentMicroCents: number;
  readonly dailySpentCents: number;
  readonly dailyCapCents: number;
  readonly dailyRemainingCents: number;
  readonly dayKey: string;
  readonly exceeded: boolean;
  readonly disclosure: string;
}

/** Error thrown when a call would exceed a configured session or daily cap. */
export class BudgetExceededError extends Error {
  readonly scope: "session" | "daily";
  readonly capCents: number;
  readonly currentCents: number;
  readonly attemptedCents: number;

  constructor(
    scope: "session" | "daily",
    capCents: number,
    currentCents: number,
    attemptedCents: number,
  ) {
    super(
      `BYOK ${scope} budget cap exceeded: spent ${currentCents}c + attempted ${attemptedCents}c > cap ${capCents}c`,
    );
    this.name = "BudgetExceededError";
    this.scope = scope;
    this.capCents = capCents;
    this.currentCents = currentCents;
    this.attemptedCents = attemptedCents;
  }
}

function validateCapCents(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe non-negative integer in cents`);
  }
  return value;
}

function validateMicroCents(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return Math.round(value);
}

function utcDayKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/**
 * Stateful spend-cap enforcer for BYOK LLM calls.
 */
export class BudgetGuard {
  private readonly sessionCapCents: number;
  private readonly dailyCapCents: number;
  private readonly now: () => number;
  private sessionMicroCents = 0;
  private dailyMicroCents = 0;
  private currentDayKey: string;

  constructor(config: BudgetGuardConfig = {}) {
    this.sessionCapCents = validateCapCents(
      config.sessionCapCents ?? DEFAULT_SESSION_CAP_CENTS,
      "sessionCapCents",
    );
    this.dailyCapCents = validateCapCents(
      config.dailyCapCents ?? DEFAULT_DAILY_CAP_CENTS,
      "dailyCapCents",
    );
    this.now = config.now ?? (() => Date.now());
    this.currentDayKey = utcDayKey(this.now());
  }

  private syncDay(): void {
    const nextKey = utcDayKey(this.now());
    if (nextKey !== this.currentDayKey) {
      this.currentDayKey = nextKey;
      this.dailyMicroCents = 0;
    }
  }

  private checkScope(scope: "session" | "daily", spentMicro: number, capCents: number, estMicro: number): void {
    const capMicro = capCents * MICRO_CENTS_PER_CENT;
    if (spentMicro >= capMicro && (capMicro === 0 || estMicro >= 0)) {
      throw new BudgetExceededError(scope, capCents, microCentsToCents(spentMicro), microCentsToCents(estMicro));
    }
    if (spentMicro + estMicro > capMicro) {
      throw new BudgetExceededError(scope, capCents, microCentsToCents(spentMicro), microCentsToCents(estMicro));
    }
  }

  /**
   * Fails closed by throwing {@link BudgetExceededError} if session or daily cap is reached
   * or would be exceeded by the estimated call cost.
   */
  checkBeforeCall(estimatedMicroCents = 0): void {
    this.syncDay();
    const est = validateMicroCents(estimatedMicroCents, "estimatedMicroCents");
    this.checkScope("session", this.sessionMicroCents, this.sessionCapCents, est);
    this.checkScope("daily", this.dailyMicroCents, this.dailyCapCents, est);
  }

  /** Non-throwing check returning true when the estimated cost fits within caps. */
  canAfford(estimatedMicroCents = 0): boolean {
    this.syncDay();
    const est = validateMicroCents(estimatedMicroCents, "estimatedMicroCents");
    const sessionOk = this.sessionMicroCents < this.sessionCapCents * MICRO_CENTS_PER_CENT
      && this.sessionMicroCents + est <= this.sessionCapCents * MICRO_CENTS_PER_CENT;
    const dailyOk = this.dailyMicroCents < this.dailyCapCents * MICRO_CENTS_PER_CENT
      && this.dailyMicroCents + est <= this.dailyCapCents * MICRO_CENTS_PER_CENT;
    return sessionOk && dailyOk;
  }

  /** Records actual or estimated call spend in micro-cents and returns the updated snapshot. */
  recordSpend(costMicroCents: number): BudgetSnapshot {
    this.syncDay();
    const micro = validateMicroCents(costMicroCents, "costMicroCents");
    this.sessionMicroCents += micro;
    this.dailyMicroCents += micro;
    return this.getSnapshot();
  }

  /** Resets only the session spend counter (preserving daily spend). */
  resetSession(): void {
    this.sessionMicroCents = 0;
  }

  /** Returns a read-only snapshot of current spend and remaining caps. */
  getSnapshot(): BudgetSnapshot {
    this.syncDay();
    const sessionSpentCents = microCentsToCents(this.sessionMicroCents);
    const dailySpentCents = microCentsToCents(this.dailyMicroCents);
    const sessionCapMicro = this.sessionCapCents * MICRO_CENTS_PER_CENT;
    const dailyCapMicro = this.dailyCapCents * MICRO_CENTS_PER_CENT;
    return {
      sessionSpentMicroCents: this.sessionMicroCents,
      sessionSpentCents,
      sessionCapCents: this.sessionCapCents,
      sessionRemainingCents: Math.max(0, this.sessionCapCents - sessionSpentCents),
      dailySpentMicroCents: this.dailyMicroCents,
      dailySpentCents,
      dailyCapCents: this.dailyCapCents,
      dailyRemainingCents: Math.max(0, this.dailyCapCents - dailySpentCents),
      dayKey: this.currentDayKey,
      exceeded: this.sessionMicroCents >= sessionCapMicro || this.dailyMicroCents >= dailyCapMicro,
      disclosure: BYOK_COST_DISCLOSURE,
    };
  }
}
