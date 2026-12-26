/**
 * Cohesive BYOK runtime session wiring intent-aware tiered routing,
 * LocalRateTable, BudgetGuard, UsageCostLedger, and runConcurrentBatch.
 *
 * @packageDocumentation
 */
import { runConcurrentBatch } from "./batchOrchestrator.js";
import type { ConcurrentBatchOptions, ConcurrentBatchResult } from "./batchOrchestrator.js";
import { BudgetGuard } from "./budgetGuard.js";
import type { BudgetGuardConfig, BudgetSnapshot } from "./budgetGuard.js";
import { UsageCostLedger } from "./costLedger.js";
import type { RecordUsageInput, UsageLedgerEntry } from "./costLedger.js";
import { routeAndExecute } from "./executor.js";
import type { ExecuteOptions } from "./executor.js";
import { buildSignalsForIntent, resolveIntentTier } from "./intentRouting.js";
import type { IntentRoutingPolicy, RoutingTierName, TaskIntent } from "./intentRouting.js";
import { LocalRateTable } from "./rateTable.js";
import { authorizeSeatRequest, checkSeatBudgets, enforceSeatDecision, recordSeatSpend } from "./seatPolicyAuthorize.js";
import type { SeatPolicyDecision, SeatPolicyEngine, SeatPolicyRequest } from "./seatPolicyEngine.js";
import type { SeatRole } from "./policyTiers.js";
import type { ComputedTokenCost, TokenCostInput } from "./rateTable.js";
import type {
  ExecuteResult,
  ExecutionRequest,
  ModelProfile,
  ProviderResponse,
  RouterConfig,
  TaskSignals,
} from "./types.js";

/** Configuration for {@link createByokSession}. */
export interface ByokSessionConfig {
  readonly routerConfig: RouterConfig;
  readonly policy?: IntentRoutingPolicy;
  readonly rateTable?: LocalRateTable;
  readonly budgetGuard?: BudgetGuard;
  readonly budgetConfig?: BudgetGuardConfig;
  readonly ledger?: UsageCostLedger;
  readonly now?: () => number;
  /** Optional owner-controlled seat/role model tier policy engine. */
  readonly seatPolicy?: SeatPolicyEngine;
}

/** Request passed to {@link ByokSession.execute}. */
export interface ByokExecuteRequest {
  readonly intent: TaskIntent;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly signals?: TaskSignals;
  readonly clientId?: string;
  readonly engagementId?: string;
  /** Seat making the request; enables seat policy enforcement when a seatPolicy engine is configured. */
  readonly seatId?: string;
  /** Claimed role; must match the registered seat role when seatId is given. */
  readonly role?: SeatRole;
  /** Optional workstation hostname recorded in the policy audit log. */
  readonly workstation?: string;
  /** Optional explicitly requested model profile id or upstream model id (checked for tier spoofing). */
  readonly requestedModel?: string;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly responseFormat?: "text" | "json";
  readonly timeoutMs?: number;
}

/** Result returned by {@link ByokSession.execute}. */
export interface ByokExecuteResult {
  readonly intent: TaskIntent;
  readonly tierName: RoutingTierName;
  readonly executeResult: ExecuteResult;
  readonly cost: ComputedTokenCost | null;
  readonly ledgerEntry: UsageLedgerEntry | null;
  readonly budget: BudgetSnapshot;
  /** Seat policy decision when enforcement applied, otherwise null. */
  readonly seatPolicy: SeatPolicyDecision | null;
}

/** Stateful BYOK session managing tiered execution, spend caps, and client cost ledger. */
export interface ByokSession {
  readonly rateTable: LocalRateTable;
  readonly budgetGuard: BudgetGuard;
  readonly ledger: UsageCostLedger;
  execute(request: ByokExecuteRequest, options?: ExecuteOptions): Promise<ByokExecuteResult>;
  executeBatch(
    requests: readonly ByokExecuteRequest[],
    batchOptions?: Omit<ConcurrentBatchOptions<ByokExecuteRequest, ByokExecuteResult>, "budgetGuard">,
    executeOptions?: ExecuteOptions,
  ): Promise<ConcurrentBatchResult<ByokExecuteResult>>;
}

interface SessionDeps {
  readonly routerConfig: RouterConfig;
  readonly policy: IntentRoutingPolicy | undefined;
  readonly rateTable: LocalRateTable;
  readonly budgetGuard: BudgetGuard;
  readonly ledger: UsageCostLedger;
  readonly now: (() => number) | undefined;
  readonly seatPolicy: SeatPolicyEngine | undefined;
}

function buildExecutionRequest(req: ByokExecuteRequest, policy: IntentRoutingPolicy | undefined): ExecutionRequest {
  const out: {
    prompt: string;
    signals: TaskSignals;
    systemPrompt?: string;
    maxTokens?: number;
    temperature?: number;
    responseFormat?: "text" | "json";
    timeoutMs?: number;
  } = { prompt: req.prompt, signals: buildSignalsForIntent(req.intent, req.signals, policy) };
  if (req.systemPrompt !== undefined) out.systemPrompt = req.systemPrompt;
  if (req.maxTokens !== undefined) out.maxTokens = req.maxTokens;
  if (req.temperature !== undefined) out.temperature = req.temperature;
  if (req.responseFormat !== undefined) out.responseFormat = req.responseFormat;
  if (req.timeoutMs !== undefined) out.timeoutMs = req.timeoutMs;
  return out;
}

function buildCostInput(res: ProviderResponse, profile: ModelProfile | undefined): TokenCostInput {
  const input: {
    provider: ProviderResponse["provider"];
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    providerReportedCostUsd?: number;
    fallbackProfile?: ModelProfile;
  } = {
    provider: res.provider,
    modelId: profile?.modelId ?? res.modelId,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
  };
  if (res.cachedInputTokens !== undefined) input.cachedInputTokens = res.cachedInputTokens;
  if (res.providerReportedCostUsd !== undefined) input.providerReportedCostUsd = res.providerReportedCostUsd;
  if (profile) input.fallbackProfile = profile;
  return input;
}

function buildLedgerInput(
  request: ByokExecuteRequest,
  res: ProviderResponse,
  upstreamModelId: string,
  cost: ComputedTokenCost,
): RecordUsageInput {
  const input: {
    clientId?: string;
    engagementId?: string;
    intent: TaskIntent;
    provider: ProviderResponse["provider"];
    model: string;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    costMicroCents: number;
    costSource: ComputedTokenCost["costSource"];
  } = {
    intent: request.intent,
    provider: res.provider,
    model: upstreamModelId,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    cachedTokens: res.cachedInputTokens ?? 0,
    costMicroCents: cost.costMicroCents,
    costSource: cost.costSource,
  };
  if (request.clientId !== undefined) input.clientId = request.clientId;
  if (request.engagementId !== undefined) input.engagementId = request.engagementId;
  return input;
}

interface PolicyApplication {
  readonly routerConfig: RouterConfig;
  readonly request: ByokExecuteRequest;
  readonly decision: SeatPolicyDecision | null;
  readonly seatId: string | null;
}

function carriesSeatIdentity(request: ByokExecuteRequest): boolean {
  return request.seatId !== undefined || request.role !== undefined || request.requestedModel !== undefined;
}

function buildPolicyRequest(request: ByokExecuteRequest, signals: TaskSignals): SeatPolicyRequest {
  const out: { -readonly [K in keyof SeatPolicyRequest]: SeatPolicyRequest[K] } = { signals };
  if (request.seatId !== undefined) out.seatId = request.seatId;
  if (request.role !== undefined) out.role = request.role;
  if (request.workstation !== undefined) out.workstation = request.workstation;
  if (request.requestedModel !== undefined) out.requestedModel = request.requestedModel;
  if (request.clientId !== undefined) out.clientId = request.clientId;
  if (request.engagementId !== undefined) out.engagementId = request.engagementId;
  return out;
}

/** Enforces seat tier policy before routing and layers seat spend caps with BudgetGuard. */
function applySeatPolicy(deps: SessionDeps, request: ByokExecuteRequest, execReq: ExecutionRequest): PolicyApplication {
  const engine = deps.seatPolicy;
  if (!engine || !carriesSeatIdentity(request)) {
    deps.budgetGuard.checkBeforeCall(0);
    return { routerConfig: deps.routerConfig, request, decision: null, seatId: null };
  }
  const decision = enforceSeatDecision(authorizeSeatRequest(engine, buildPolicyRequest(request, execReq.signals), deps.routerConfig.models));
  checkSeatBudgets(engine, decision.seatId, deps.budgetGuard, 0);
  return {
    routerConfig: { ...deps.routerConfig, models: decision.models },
    request,
    decision,
    seatId: decision.seatId,
  };
}

async function executeOne(
  deps: SessionDeps,
  request: ByokExecuteRequest,
  options?: ExecuteOptions,
): Promise<ByokExecuteResult> {
  const tierName = resolveIntentTier(request.intent, deps.policy);
  const execReq = buildExecutionRequest(request, deps.policy);
  const applied = applySeatPolicy(deps, request, execReq);
  const routedReq: ExecutionRequest = applied.decision ? { ...execReq, signals: applied.decision.signals } : execReq;
  const clock = options?.now ?? deps.now;
  const execOpts: ExecuteOptions = clock ? { ...options, now: clock } : { ...options };
  const executeResult = await routeAndExecute(applied.routerConfig, routedReq, execOpts);

  if (!executeResult.ok || !executeResult.response) {
    return {
      intent: request.intent,
      tierName,
      executeResult,
      cost: null,
      ledgerEntry: null,
      budget: deps.budgetGuard.getSnapshot(),
      seatPolicy: applied.decision,
    };
  }
  return accountSuccess(deps, request, applied, { tierName, executeResult, response: executeResult.response });
}

interface SuccessContext {
  readonly tierName: RoutingTierName;
  readonly executeResult: ExecuteResult;
  readonly response: ProviderResponse;
}

function accountSuccess(
  deps: SessionDeps,
  request: ByokExecuteRequest,
  applied: PolicyApplication,
  ctx: SuccessContext,
): ByokExecuteResult {
  const res = ctx.response;
  const profile = deps.routerConfig.models.find((m) => m.id === res.modelId);
  const cost = deps.rateTable.computeTokenCost(buildCostInput(res, profile));
  const budget = deps.budgetGuard.recordSpend(cost.costMicroCents);
  if (deps.seatPolicy && applied.decision) recordSeatSpend(deps.seatPolicy, applied.seatId, cost.costMicroCents);
  const ledgerEntry = deps.ledger.record(buildLedgerInput(request, res, profile?.modelId ?? res.modelId, cost));
  return {
    intent: request.intent,
    tierName: ctx.tierName,
    executeResult: ctx.executeResult,
    cost,
    ledgerEntry,
    budget,
    seatPolicy: applied.decision,
  };
}

/**
 * Creates a cohesive BYOK session enforcing intent-tier ceilings, BudgetGuard
 * hard caps, local rate-table cost accounting, and per-client ledger logging.
 */
export function createByokSession(config: ByokSessionConfig): ByokSession {
  const rateTable = config.rateTable ?? new LocalRateTable();
  const guardCfg: BudgetGuardConfig = config.now ? { ...config.budgetConfig, now: config.now } : { ...config.budgetConfig };
  const budgetGuard = config.budgetGuard ?? new BudgetGuard(guardCfg);
  const ledger = config.ledger ?? new UsageCostLedger(config.now);
  const deps: SessionDeps = {
    routerConfig: config.routerConfig,
    policy: config.policy,
    rateTable,
    budgetGuard,
    ledger,
    now: config.now,
    seatPolicy: config.seatPolicy,
  };

  return {
    rateTable,
    budgetGuard,
    ledger,
    execute: (request, options) => executeOne(deps, request, options),
    executeBatch: (requests, batchOptions = {}, executeOptions) =>
      runConcurrentBatch(requests, (req) => executeOne(deps, req, executeOptions), { ...batchOptions, budgetGuard }),
  };
}
