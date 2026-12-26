/**
 * Per-seat daily (UTC day) and monthly (UTC month) spend ceilings in integer
 * micro-cents, designed to layer with {@link BudgetGuard} session/daily caps.
 *
 * @packageDocumentation
 */
import { MICRO_CENTS_PER_CENT, microCentsToCents } from "./rateTable.js";

/** Optional per-seat or per-role spend ceilings in whole US cents. */
export interface SeatSpendCaps {
  readonly dailyCapCents?: number;
  readonly monthlyCapCents?: number;
}

/** Snapshot of a seat's current daily and monthly spend against its caps. */
export interface SeatSpendSnapshot {
  readonly seatId: string;
  readonly dayKey: string;
  readonly monthKey: string;
  readonly dailySpentCents: number;
  readonly monthlySpentCents: number;
  readonly dailyCapCents: number | null;
  readonly monthlyCapCents: number | null;
}

/** Error thrown when a call would exceed a seat's daily or monthly spend ceiling. */
export class SeatBudgetExceededError extends Error {
  readonly code = "SEAT_BUDGET_EXCEEDED" as const;
  readonly scope: "seat-daily" | "seat-monthly";
  readonly seatId: string;
  readonly capCents: number;

  constructor(scope: "seat-daily" | "seat-monthly", seatId: string, capCents: number) {
    super(`Seat ${seatId} ${scope} spend ceiling of ${capCents}c would be exceeded`);
    this.name = "SeatBudgetExceededError";
    this.scope = scope;
    this.seatId = seatId;
    this.capCents = capCents;
  }
}

/** Validates an optional cap: undefined passes through; otherwise a safe non-negative integer (FM-029). */
export function validateOptionalCapCents(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a safe non-negative integer in cents`);
  }
  return value;
}

function validateMicro(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return Math.round(value);
}

interface SeatSpendState {
  dayKey: string;
  monthKey: string;
  dailyMicro: number;
  monthlyMicro: number;
}

function exceeds(spentMicro: number, estMicro: number, capCents: number | undefined): boolean {
  if (capCents === undefined) return false;
  const capMicro = capCents * MICRO_CENTS_PER_CENT;
  if (spentMicro >= capMicro) return true;
  return spentMicro + estMicro > capMicro;
}

/** Tracks per-seat spend windows and enforces optional daily/monthly ceilings. */
export class SeatSpendLedger {
  private readonly states = new Map<string, SeatSpendState>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  private stateFor(seatId: string): SeatSpendState {
    const iso = new Date(this.now()).toISOString();
    const dayKey = iso.slice(0, 10);
    const monthKey = iso.slice(0, 7);
    const existing = this.states.get(seatId);
    const state = existing ?? { dayKey, monthKey, dailyMicro: 0, monthlyMicro: 0 };
    if (state.dayKey !== dayKey) {
      state.dayKey = dayKey;
      state.dailyMicro = 0;
    }
    if (state.monthKey !== monthKey) {
      state.monthKey = monthKey;
      state.monthlyMicro = 0;
    }
    if (!existing) this.states.set(seatId, state);
    return state;
  }

  /** Throws {@link SeatBudgetExceededError} when the estimate would breach a seat ceiling. */
  checkBeforeCall(seatId: string, caps: SeatSpendCaps, estimatedMicroCents = 0): void {
    const est = validateMicro(estimatedMicroCents, "estimatedMicroCents");
    const state = this.stateFor(seatId);
    if (exceeds(state.dailyMicro, est, caps.dailyCapCents)) {
      throw new SeatBudgetExceededError("seat-daily", seatId, caps.dailyCapCents ?? 0);
    }
    if (exceeds(state.monthlyMicro, est, caps.monthlyCapCents)) {
      throw new SeatBudgetExceededError("seat-monthly", seatId, caps.monthlyCapCents ?? 0);
    }
  }

  /** Records spend for a seat and returns its updated snapshot. */
  recordSpend(seatId: string, caps: SeatSpendCaps, costMicroCents: number): SeatSpendSnapshot {
    const micro = validateMicro(costMicroCents, "costMicroCents");
    const state = this.stateFor(seatId);
    state.dailyMicro += micro;
    state.monthlyMicro += micro;
    return {
      seatId,
      dayKey: state.dayKey,
      monthKey: state.monthKey,
      dailySpentCents: microCentsToCents(state.dailyMicro),
      monthlySpentCents: microCentsToCents(state.monthlyMicro),
      dailyCapCents: caps.dailyCapCents ?? null,
      monthlyCapCents: caps.monthlyCapCents ?? null,
    };
  }
}
