/**
 * Verify-then-escalate execution harness with bounded retries, circuit breaker,
 * and structured audit logging.
 *
 * @packageDocumentation
 */
import { CircuitBreaker } from "./circuitBreaker.js";
import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_MAX_RETRIES_PER_MODEL,
  DEFAULT_TIMEOUT_MS,
  HARD_MAX_ATTEMPTS,
  HARD_MAX_RESPONSE_BYTES,
  HARD_MAX_RETRIES_PER_MODEL,
  MAX_TIMEOUT_MS,
  MIN_RESPONSE_BYTES,
  MIN_TIMEOUT_MS,
} from "./constants.js";
import { ProviderHttpError } from "./httpClient.js";
import { sanitizeDecisionForAudit } from "./auditSanitize.js";
import { redactText } from "./secretRedact.js";
import { createBuiltInAdapters, resolveAdapter } from "./providers.js";
import { estimateRequestCostUsd, planRoute } from "./scorer.js";
import type {
  AdapterInvokeOptions,
  AttemptRecord,
  CandidateModel,
  ExecuteResult,
  ExecutionRequest,
  ProviderAdapter,
  ProviderKind,
  ProviderResponse,
  RouterConfig,
  RoutingAuditLog,
  RoutingDecision,
  VerifierFn,
} from "./types.js";
import { executionRequestProblem } from "./inputGuards.js";
import { validateRouterConfig } from "./validation.js";

/** Runtime execution options for {@link routeAndExecute}. */
export interface ExecuteOptions {
  /** Optional deterministic verifier that triggers escalation on failure. */
  readonly verifier?: VerifierFn;
  /** Optional Tier 0 deterministic handler for provider="deterministic". */
  readonly deterministicHandler?: (request: ExecutionRequest) => string | Promise<string>;
  /** Optional shared circuit breaker instance. */
  readonly circuitBreaker?: CircuitBreaker;
  /** Optional fetch implementation override for testing. */
  readonly fetchImpl?: typeof fetch;
  /** Optional DNS lookup override used by the SSRF guard in tests. */
  readonly lookupImpl?: (hostname: string) => Promise<readonly string[]>;
  /** Optional clock override for deterministic timestamps. */
  readonly now?: () => number;
}

interface ResolvedLimits {
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly maxAttempts: number;
  readonly maxRetriesPerModel: number;
}

interface ExecutionContext {
  readonly config: RouterConfig;
  readonly request: ExecutionRequest;
  readonly invokeOptions: AdapterInvokeOptions;
  readonly verifier: VerifierFn | undefined;
  readonly breaker: CircuitBreaker;
  readonly builtIns: ReadonlyMap<ProviderKind, ProviderAdapter>;
  readonly limits: ResolvedLimits;
  readonly attempts: AttemptRecord[];
}

interface SingleAttemptOutcome {
  readonly record: AttemptRecord;
  readonly response: ProviderResponse | null;
  readonly retrySameModel: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveLimits(config: RouterConfig, request: ExecutionRequest): ResolvedLimits {
  return {
    timeoutMs: clamp(request.timeoutMs ?? config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
    maxResponseBytes: clamp(config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES, MIN_RESPONSE_BYTES, HARD_MAX_RESPONSE_BYTES),
    maxAttempts: clamp(config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, 1, HARD_MAX_ATTEMPTS),
    maxRetriesPerModel: clamp(config.maxRetriesPerModel ?? DEFAULT_MAX_RETRIES_PER_MODEL, 0, HARD_MAX_RETRIES_PER_MODEL),
  };
}

function computeActualCostUsd(candidate: CandidateModel, response: ProviderResponse): number {
  const inputCost = (response.inputTokens / 1000) * candidate.model.inputCostPer1kUsd;
  const outputCost = (response.outputTokens / 1000) * candidate.model.outputCostPer1kUsd;
  return Number((inputCost + outputCost).toFixed(6));
}

function makeBaseRecord(attemptNumber: number, candidate: CandidateModel): Omit<AttemptRecord, "outcome"> {
  return {
    attemptNumber,
    modelId: candidate.model.id,
    tier: candidate.model.tier,
    provider: candidate.model.provider,
    latencyMs: 0,
    estimatedCostUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function makeErrorOutcome(attemptNumber: number, candidate: CandidateModel, err: unknown): SingleAttemptOutcome {
  const retryable = err instanceof ProviderHttpError ? err.retryable : false;
  const message = redactText(err instanceof Error ? err.message : String(err));
  return {
    response: null,
    retrySameModel: retryable,
    record: {
      ...makeBaseRecord(attemptNumber, candidate),
      outcome: "provider-error",
      error: message,
      escalationReason: `Provider error: ${message}`,
    },
  };
}

async function runSingleAttempt(candidate: CandidateModel, ctx: ExecutionContext): Promise<SingleAttemptOutcome> {
  const attemptNumber = ctx.attempts.length + 1;
  try {
    const adapter = resolveAdapter(candidate.model.provider, ctx.builtIns, ctx.config.adapters);
    const response = await adapter.invoke(candidate.model, ctx.request, ctx.invokeOptions);
    const cost = computeActualCostUsd(candidate, response);
    const ver = ctx.verifier ? await ctx.verifier(response, ctx.request) : { ok: true as const };
    const metrics = {
      ...makeBaseRecord(attemptNumber, candidate),
      latencyMs: response.latencyMs,
      estimatedCostUsd: cost,
      inputTokens: response.inputTokens,
      outputTokens: response.outputTokens,
    };
    if (ver.ok) {
      ctx.breaker.recordSuccess(candidate.model.id);
      return { response, retrySameModel: false, record: { ...metrics, outcome: "success" } };
    }
    return {
      response: null,
      retrySameModel: ver.retryable === true,
      record: {
        ...metrics,
        outcome: "verification-failed",
        verificationReason: ver.reason,
        escalationReason: `Verification failed: ${ver.reason}`,
      },
    };
  } catch (err) {
    ctx.breaker.recordFailure(candidate.model.id);
    return makeErrorOutcome(attemptNumber, candidate, err);
  }
}

async function executeCandidateWithRetries(
  candidate: CandidateModel,
  ctx: ExecutionContext,
): Promise<ProviderResponse | null> {
  const maxTries = 1 + ctx.limits.maxRetriesPerModel;
  for (let i = 0; i < maxTries; i += 1) {
    if (ctx.attempts.length >= ctx.limits.maxAttempts) return null;
    const outcome = await runSingleAttempt(candidate, ctx);
    ctx.attempts.push(outcome.record);
    if (outcome.response) return outcome.response;
    if (!outcome.retrySameModel || ctx.breaker.isOpen(candidate.model.id)) return null;
  }
  return null;
}

async function runCandidateChain(decision: RoutingDecision, ctx: ExecutionContext): Promise<ProviderResponse | null> {
  for (const candidate of decision.candidates) {
    if (ctx.attempts.length >= ctx.limits.maxAttempts) return null;
    if (ctx.breaker.isOpen(candidate.model.id)) {
      ctx.attempts.push({
        ...makeBaseRecord(ctx.attempts.length + 1, candidate),
        outcome: "skipped-circuit-open",
        escalationReason: "Circuit breaker open",
      });
      continue;
    }
    const res = await executeCandidateWithRetries(candidate, ctx);
    if (res) return res;
  }
  return null;
}

interface AuditLogInput {
  readonly startedMs: number;
  readonly finishedMs: number;
  readonly decision: RoutingDecision;
  readonly attempts: readonly AttemptRecord[];
  readonly winningResponse: ProviderResponse | null;
}

function buildAuditLog(input: AuditLogInput): RoutingAuditLog {
  const totalEstimatedCostUsd = Number(input.attempts.reduce((sum, a) => sum + a.estimatedCostUsd, 0).toFixed(6));
  const winningAttempt = input.winningResponse ? input.attempts.find((a) => a.outcome === "success") : undefined;
  const finalOutcome = input.winningResponse
    ? winningAttempt?.tier === 0 ? "deterministic-bypass" : "succeeded"
    : "exhausted";
  return {
    startedAt: new Date(input.startedMs).toISOString(),
    finishedAt: new Date(input.finishedMs).toISOString(),
    totalLatencyMs: Math.max(0, input.finishedMs - input.startedMs),
    totalEstimatedCostUsd,
    decision: sanitizeDecisionForAudit(input.decision),
    attempts: input.attempts,
    finalOutcome,
    selectedModelId: input.winningResponse ? input.winningResponse.modelId : null,
  };
}

function buildInvokeOptions(limits: ResolvedLimits, options: ExecuteOptions): AdapterInvokeOptions {
  return {
    timeoutMs: limits.timeoutMs,
    maxResponseBytes: limits.maxResponseBytes,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    ...(options.deterministicHandler ? { deterministicHandler: options.deterministicHandler } : {}),
    ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
  };
}

function failClosedResult(
  startedMs: number,
  finishedMs: number,
  signals: ExecutionRequest["signals"],
  error: string,
): ExecuteResult {
  const emptyDecision = planRoute([], signals);
  const auditLog = buildAuditLog({ startedMs, finishedMs, decision: emptyDecision, attempts: [], winningResponse: null });
  return { ok: false, response: null, auditLog, error };
}

function preflightError(config: RouterConfig, request: ExecutionRequest): string | null {
  const validation = validateRouterConfig(config);
  if (!validation.valid) return `Invalid router config: ${validation.errors.join("; ")}`;
  return executionRequestProblem(request);
}

/**
 * Plans a deterministic route and executes candidates from cheapest eligible tier upward,
 * escalating only on verification failure or transient provider errors.
 */
export async function routeAndExecute(
  config: RouterConfig,
  request: ExecutionRequest,
  options: ExecuteOptions = {},
): Promise<ExecuteResult> {
  const now = options.now ?? (() => Date.now());
  const startedMs = now();
  const blocked = preflightError(config, request);
  if (blocked) return failClosedResult(startedMs, now(), request.signals, blocked);

  const decision = planRoute(config.models, request.signals);
  const limits = resolveLimits(config, request);
  const ctx: ExecutionContext = {
    config,
    request,
    invokeOptions: buildInvokeOptions(limits, options),
    verifier: options.verifier,
    breaker: options.circuitBreaker ?? new CircuitBreaker(config.circuitBreaker, now),
    builtIns: createBuiltInAdapters(),
    limits,
    attempts: [],
  };
  const winningResponse = await runCandidateChain(decision, ctx);
  const auditLog = buildAuditLog({ startedMs, finishedMs: now(), decision, attempts: ctx.attempts, winningResponse });
  if (winningResponse) return { ok: true, response: winningResponse, auditLog };
  const reason = decision.candidates.length === 0
    ? "No eligible models matched task constraints"
    : `All ${ctx.attempts.length} attempt(s) exhausted without a verified response`;
  return { ok: false, response: null, auditLog, error: reason };
}

/** Stateful router instance holding a shared {@link CircuitBreaker}. */
export interface ModelRouter {
  /** Plan a deterministic dry-run routing decision. */
  plan(signals: ExecutionRequest["signals"]): RoutingDecision;
  /** Estimate USD cost for a specific model profile and task signals. */
  estimateCost(modelId: string, signals: ExecutionRequest["signals"]): number | null;
  /** Execute a request with verify-then-escalate and shared circuit breaker state. */
  execute(request: ExecutionRequest, options?: Omit<ExecuteOptions, "circuitBreaker">): Promise<ExecuteResult>;
  /** Shared circuit breaker instance. */
  readonly circuitBreaker: CircuitBreaker;
}

/**
 * Creates a reusable {@link ModelRouter} bound to a {@link RouterConfig} and shared circuit breaker.
 */
export function createRouter(config: RouterConfig, now: () => number = () => Date.now()): ModelRouter {
  const circuitBreaker = new CircuitBreaker(config.circuitBreaker, now);
  const modelById = new Map(config.models.map((m) => [m.id, m] as const));
  return {
    circuitBreaker,
    plan(signals) {
      return planRoute(config.models, signals);
    },
    estimateCost(modelId, signals) {
      const model = modelById.get(modelId);
      return model ? estimateRequestCostUsd(model, signals) : null;
    },
    execute(request, options = {}) {
      return routeAndExecute(config, request, { ...options, circuitBreaker, now });
    },
  };
}
