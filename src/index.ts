/**
 * sovereign-model-router: zero-dependency TypeScript LLM model router with
 * deterministic complexity scoring, local-only privacy enforcement, and
 * verify-then-escalate execution.
 *
 * @packageDocumentation
 */
export { createBuiltInAdapters, resolveAdapter } from "./providers.js";
export { checkUpdate, isNewerVersion } from "./checkUpdate.js";
export type { CheckUpdateOptions } from "./checkUpdate.js";
export { CircuitBreaker } from "./circuitBreaker.js";
export type { BreakerSnapshot } from "./circuitBreaker.js";
export {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_MAX_RETRIES_PER_MODEL,
  DEFAULT_PROVIDER_ENDPOINTS,
  DEFAULT_TIMEOUT_MS,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  REPO_SLUG,
  REPO_URL,
} from "./constants.js";
export { getCrossHintForPath } from "./format.js";
export { DEFAULT_REFERENCE_MODELS } from "./defaultCatalog.js";
export { createRouter, routeAndExecute } from "./executor.js";
export type { ExecuteOptions, ModelRouter } from "./executor.js";
export { buildFeedbackUrl, NEW_ISSUE_URL, redactText } from "./feedback.js";
export { postJsonBounded, ProviderHttpError } from "./httpClient.js";
export type { BoundedJsonResponse, PostJsonOptions } from "./httpClient.js";
export { estimateRequestCostUsd, planRoute, scoreTaskComplexity } from "./scorer.js";
export type {
  AdapterInvokeOptions,
  AttemptOutcome,
  AttemptRecord,
  CandidateModel,
  CheckUpdateResult,
  CircuitBreakerConfig,
  CliIo,
  ConfigValidationResult,
  ExecuteResult,
  ExecutionFinalOutcome,
  ExecutionRequest,
  FeedbackOptions,
  FilteredModel,
  ImageAttachment,
  ModelCapability,
  ModelProfile,
  ModelTier,
  ProviderAdapter,
  ProviderKind,
  ProviderResponse,
  RouterConfig,
  RoutingAuditLog,
  RoutingDecision,
  ScoreBreakdown,
  TaskSignals,
  VerificationResult,
  VerifierFn,
} from "./types.js";
export {
  estimateInputTokens,
  estimateOutputTokens,
  isLocalEndpointUrl,
  isPrototypeKey,
  validateRouterConfig,
} from "./validation.js";
