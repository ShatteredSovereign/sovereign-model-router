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
}

/** Request passed to {@link ByokSession.execute}. */
export interface ByokExecuteRequest {
  readonly intent: TaskIntent;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly signals?: TaskSignals;
  readonly clientId?: string;
  readonly engagementId?: string;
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

async function executeOne(
  deps: SessionDeps,
  request: ByokExecuteRequest,
  options?: ExecuteOptions,
): Promise<ByokExecuteResult> {
  const tierName = resolveIntentTier(request.intent, deps.policy);
  deps.budgetGuard.checkBeforeCall(0);
  const execReq = buildExecutionRequest(request, deps.policy);
  const clock = options?.now ?? deps.now;
  const execOpts: ExecuteOptions = clock ? { ...options, now: clock } : { ...options };
  const executeResult = await routeAndExecute(deps.routerConfig, execReq, execOpts);

  if (!executeResult.ok || !executeResult.response) {
    return { intent: request.intent, tierName, executeResult, cost: null, ledgerEntry: null, budget: deps.budgetGuard.getSnapshot() };
  }
  const res = executeResult.response;
  const profile = deps.routerConfig.models.find((m) => m.id === res.modelId);
  const cost = deps.rateTable.computeTokenCost(buildCostInput(res, profile));
  const budget = deps.budgetGuard.recordSpend(cost.costMicroCents);
  const ledgerEntry = deps.ledger.record(buildLedgerInput(request, res, profile?.modelId ?? res.modelId, cost));
  return { intent: request.intent, tierName, executeResult, cost, ledgerEntry, budget };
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
  const deps: SessionDeps = { routerConfig: config.routerConfig, policy: config.policy, rateTable, budgetGuard, ledger, now: config.now };

  return {
    rateTable,
    budgetGuard,
    ledger,
    execute: (request, options) => executeOne(deps, request, options),
    executeBatch: (requests, batchOptions = {}, executeOptions) =>
      runConcurrentBatch(requests, (req) => executeOne(deps, req, executeOptions), { ...batchOptions, budgetGuard }),
  };
}
