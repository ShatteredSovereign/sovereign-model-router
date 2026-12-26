/**
 * Bounded concurrent batch orchestrator with deterministic 429/5xx retry +
 * backoff, per-item error isolation, AbortSignal support, and BudgetGuard
 * mid-batch halt.
 *
 * @packageDocumentation
 */
import { BudgetExceededError } from "./budgetGuard.js";
import type { BudgetGuard } from "./budgetGuard.js";
import { TRANSIENT_HTTP_STATUSES } from "./constants.js";
import { ProviderHttpError } from "./httpClient.js";

/** Default bounded concurrency when caller omits maxConcurrency. */
export const DEFAULT_BATCH_CONCURRENCY = 4;
/** Hard upper bound on concurrent in-flight API calls. */
export const HARD_MAX_BATCH_CONCURRENCY = 64;
/** Default retries per item on transient 429/5xx failures. */
export const DEFAULT_BATCH_MAX_RETRIES = 2;
/** Hard upper bound on retries per item. */
export const HARD_MAX_BATCH_RETRIES = 10;
const DEFAULT_BATCH_BASE_DELAY_MS = 100;
const DEFAULT_BATCH_MAX_DELAY_MS = 4_000;

/** Options controlling {@link runConcurrentBatch}. */
export interface ConcurrentBatchOptions<TItem, TResult> {
  readonly maxConcurrency?: number;
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly isRetryable?: (err: unknown) => boolean;
  readonly signal?: AbortSignal;
  readonly budgetGuard?: BudgetGuard;
  readonly estimatedMicroCentsPerItem?: number;
  readonly getItemId?: (item: TItem, index: number) => string;
  readonly onItemComplete?: (outcome: BatchItemOutcome<TResult>) => void;
}

/** Per-item outcome preserving strict error isolation across the batch. */
export type BatchItemOutcome<TResult> =
  | { readonly index: number; readonly itemId: string; readonly ok: true; readonly value: TResult; readonly attempts: number }
  | {
      readonly index: number;
      readonly itemId: string;
      readonly ok: false;
      readonly error: string;
      readonly status?: number;
      readonly attempts: number;
      readonly skippedByBudget?: boolean;
      readonly aborted?: boolean;
    };

/** Aggregate result returned by {@link runConcurrentBatch}. */
export interface ConcurrentBatchResult<TResult> {
  readonly results: readonly BatchItemOutcome<TResult>[];
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly skippedByBudgetCount: number;
  readonly abortedCount: number;
  readonly haltedByBudget: boolean;
  readonly aborted: boolean;
  readonly maxObservedConcurrency: number;
}

interface NormalizedBatchConfig<TItem, TResult> {
  readonly maxConcurrency: number;
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly isRetryable: (err: unknown) => boolean;
  readonly signal: AbortSignal | undefined;
  readonly budgetGuard: BudgetGuard | undefined;
  readonly estimatedMicroCentsPerItem: number;
  readonly getItemId: (item: TItem, index: number) => string;
  readonly onItemComplete: ((outcome: BatchItemOutcome<TResult>) => void) | undefined;
}

interface BatchRunState {
  nextIndex: number;
  inFlight: number;
  maxObserved: number;
  haltedByBudget: boolean;
  budgetErrorMessage: string;
}

interface BatchRunContext<TItem, TResult> {
  readonly worker: (item: TItem, index: number) => Promise<TResult>;
  readonly cfg: NormalizedBatchConfig<TItem, TResult>;
  readonly state: BatchRunState;
}

function assertBoundedInt(value: number, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function assertNonNegFinite(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return value;
}

function defaultIsRetryable(err: unknown): boolean {
  if (err instanceof ProviderHttpError) {
    return err.retryable || (err.status !== undefined && TRANSIENT_HTTP_STATUSES.has(err.status));
  }
  return false;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function normalizeNumericConfig<TItem, TResult>(options: ConcurrentBatchOptions<TItem, TResult>): Pick<
  NormalizedBatchConfig<TItem, TResult>,
  "maxConcurrency" | "maxRetries" | "baseDelayMs" | "maxDelayMs" | "estimatedMicroCentsPerItem"
> {
  return {
    maxConcurrency: assertBoundedInt(options.maxConcurrency ?? DEFAULT_BATCH_CONCURRENCY, 1, HARD_MAX_BATCH_CONCURRENCY, "maxConcurrency"),
    maxRetries: assertBoundedInt(options.maxRetries ?? DEFAULT_BATCH_MAX_RETRIES, 0, HARD_MAX_BATCH_RETRIES, "maxRetries"),
    baseDelayMs: assertNonNegFinite(options.baseDelayMs ?? DEFAULT_BATCH_BASE_DELAY_MS, "baseDelayMs"),
    maxDelayMs: assertNonNegFinite(options.maxDelayMs ?? DEFAULT_BATCH_MAX_DELAY_MS, "maxDelayMs"),
    estimatedMicroCentsPerItem: assertNonNegFinite(options.estimatedMicroCentsPerItem ?? 0, "estimatedMicroCentsPerItem"),
  };
}

function normalizeConfig<TItem, TResult>(
  options: ConcurrentBatchOptions<TItem, TResult>,
): NormalizedBatchConfig<TItem, TResult> {
  return {
    ...normalizeNumericConfig(options),
    sleep: options.sleep ?? defaultSleep,
    isRetryable: options.isRetryable ?? defaultIsRetryable,
    signal: options.signal,
    budgetGuard: options.budgetGuard,
    getItemId: options.getItemId ?? ((_item, idx) => `item-${idx}`),
    onItemComplete: options.onItemComplete,
  };
}

function checkPreLaunchStop<TItem, TResult>(
  index: number,
  itemId: string,
  ctx: BatchRunContext<TItem, TResult>,
): BatchItemOutcome<TResult> | null {
  if (ctx.cfg.signal?.aborted) {
    return { index, itemId, ok: false, error: "Batch aborted", attempts: 0, aborted: true };
  }
  if (ctx.state.haltedByBudget) {
    return { index, itemId, ok: false, error: ctx.state.budgetErrorMessage, attempts: 0, skippedByBudget: true };
  }
  if (!ctx.cfg.budgetGuard) return null;
  try {
    ctx.cfg.budgetGuard.checkBeforeCall(ctx.cfg.estimatedMicroCentsPerItem);
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.state.haltedByBudget = true;
    ctx.state.budgetErrorMessage = message;
    return { index, itemId, ok: false, error: message, attempts: 0, skippedByBudget: true };
  }
}

function makeErrorOutcome<TResult>(
  err: unknown,
  meta: { readonly index: number; readonly itemId: string; readonly attempts: number },
): BatchItemOutcome<TResult> {
  const status = err instanceof ProviderHttpError ? err.status : undefined;
  return {
    index: meta.index, itemId: meta.itemId, ok: false,
    error: err instanceof Error ? err.message : String(err),
    ...(status !== undefined ? { status } : {}),
    attempts: meta.attempts,
  };
}

function classifyError<TItem, TResult>(
  err: unknown,
  meta: { readonly index: number; readonly itemId: string; readonly attempts: number },
  ctx: BatchRunContext<TItem, TResult>,
): { readonly terminal: BatchItemOutcome<TResult> | null; readonly delayMs: number } {
  if (err instanceof BudgetExceededError) {
    ctx.state.haltedByBudget = true;
    ctx.state.budgetErrorMessage = err.message;
    return {
      terminal: { index: meta.index, itemId: meta.itemId, ok: false, error: err.message, attempts: meta.attempts, skippedByBudget: true },
      delayMs: 0,
    };
  }
  const retry = meta.attempts <= ctx.cfg.maxRetries && ctx.cfg.isRetryable(err) && !ctx.cfg.signal?.aborted;
  if (retry) {
    const delayMs = Math.min(ctx.cfg.maxDelayMs, ctx.cfg.baseDelayMs * 2 ** (meta.attempts - 1));
    return { terminal: null, delayMs };
  }
  return { terminal: makeErrorOutcome(err, meta), delayMs: 0 };
}

async function attemptOnce<TItem, TResult>(
  item: TItem,
  meta: { readonly index: number; readonly itemId: string; readonly attempts: number },
  ctx: BatchRunContext<TItem, TResult>,
): Promise<{ readonly terminal: BatchItemOutcome<TResult> | null; readonly delayMs: number }> {
  try {
    const value = await ctx.worker(item, meta.index);
    return { terminal: { index: meta.index, itemId: meta.itemId, ok: true, value, attempts: meta.attempts }, delayMs: 0 };
  } catch (err) {
    return classifyError(err, meta, ctx);
  }
}

async function runSingleItem<TItem, TResult>(
  item: TItem,
  index: number,
  ctx: BatchRunContext<TItem, TResult>,
): Promise<BatchItemOutcome<TResult>> {
  const itemId = ctx.cfg.getItemId(item, index);
  const stopped = checkPreLaunchStop(index, itemId, ctx);
  if (stopped) return stopped;

  let attempts = 0;
  for (;;) {
    attempts += 1;
    const step = await attemptOnce(item, { index, itemId, attempts }, ctx);
    if (step.terminal) return step.terminal;
    await ctx.cfg.sleep(step.delayMs);
  }
}

function summarizeBatch<TResult>(
  results: readonly BatchItemOutcome<TResult>[],
  state: BatchRunState,
  aborted: boolean,
): ConcurrentBatchResult<TResult> {
  const succeededCount = results.filter((r) => r.ok).length;
  const skippedByBudgetCount = results.filter((r) => !r.ok && r.skippedByBudget).length;
  const abortedCount = results.filter((r) => !r.ok && r.aborted).length;
  const failedCount = results.length - succeededCount - skippedByBudgetCount - abortedCount;
  return {
    results,
    succeededCount,
    failedCount,
    skippedByBudgetCount,
    abortedCount,
    haltedByBudget: state.haltedByBudget,
    aborted,
    maxObservedConcurrency: state.maxObserved,
  };
}

/**
 * Executes a batch of work items with bounded concurrency, transient 429/5xx
 * retry + backoff, per-item error isolation, AbortSignal support, and
 * BudgetGuard mid-batch halt.
 */
export async function runConcurrentBatch<TItem, TResult>(
  items: readonly TItem[],
  worker: (item: TItem, index: number) => Promise<TResult>,
  options: ConcurrentBatchOptions<TItem, TResult> = {},
): Promise<ConcurrentBatchResult<TResult>> {
  const cfg = normalizeConfig(options);
  const results = new Array<BatchItemOutcome<TResult>>(items.length);
  const state: BatchRunState = { nextIndex: 0, inFlight: 0, maxObserved: 0, haltedByBudget: false, budgetErrorMessage: "" };
  const ctx: BatchRunContext<TItem, TResult> = { worker, cfg, state };

  async function runWorkerLane(): Promise<void> {
    while (state.nextIndex < items.length) {
      const idx = state.nextIndex;
      state.nextIndex += 1;
      state.inFlight += 1;
      state.maxObserved = Math.max(state.maxObserved, state.inFlight);
      const outcome = await runSingleItem(items[idx] as TItem, idx, ctx);
      state.inFlight -= 1;
      results[idx] = outcome;
      cfg.onItemComplete?.(outcome);
    }
  }

  await Promise.all(Array.from({ length: Math.min(cfg.maxConcurrency, items.length) }, () => runWorkerLane()));
  return summarizeBatch(results, state, Boolean(cfg.signal?.aborted));
}
