/**
 * sovereign-model-router: zero-dependency TypeScript BYOK LLM model router with
 * deterministic complexity scoring, constraint enforcement, and
 * verify-then-escalate execution.
 *
 * @packageDocumentation
 */
export { createBuiltInAdapters, resolveAdapter } from "./providers.js";
export { assertSafeEndpoint, defaultHostLookup, endpointPolicyFromFlags } from "./ssrfGuard.js";
export type { EndpointSafetyPolicy, HostLookup } from "./ssrfGuard.js";
export { isBlockedIpLiteral, isIpLiteral } from "./ipClassify.js";
export { checkUpdate, compareSemver, isNewerVersion } from "./checkUpdate.js";
export type { CheckUpdateOptions } from "./checkUpdate.js";
export { parseChangelogMarkdown, normalizeVersion } from "./changelogParse.js";
export type { ChangelogGroup, ChangelogRelease } from "./changelogParse.js";
export { parseGitHubReleases } from "./githubReleases.js";
export type { GitHubReleaseLike } from "./githubReleases.js";
export { changelogDeltaHasNotes, computeChangelogDelta, latestDocumentedVersion } from "./changelogDelta.js";
export type { ChangelogDelta } from "./changelogDelta.js";
export { formatChangelogDelta } from "./changelogFormat.js";
export type { ChangelogDeltaFormat, FormatChangelogDeltaOptions } from "./changelogFormat.js";
export { loadUserChangelogSource, readLocalChangelogMarkdown } from "./changelogLoad.js";
export { compareAgainstChangelog } from "./changelogCheck.js";
export {
  markVersionSeen,
  readLastSeenVersion,
  resolveWhatsNewStatePath,
  shouldShowWhatsNew,
  whatsNewStatePathProblem,
} from "./whatsNewState.js";
export type { WhatsNewStateFile } from "./whatsNewState.js";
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
export { collectHeaderSecrets, isSensitiveHeaderName } from "./secretRedact.js";
export { sanitizeDecisionForAudit, sanitizeModelForAudit } from "./auditSanitize.js";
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
export { validateTaskSignals } from "./signalValidation.js";
export type { TaskSignalsValidationResult } from "./signalValidation.js";
export { parseJsonFailClosed } from "./jsonLoad.js";
export {
  assertSafeUserPath,
  containsNul,
  executionRequestProblem,
  jsonExceedsDepth,
  userPathProblem,
} from "./inputGuards.js";
export { CLI_USAGE_EXIT, MAX_JSON_DEPTH, MAX_PROMPT_CHARS } from "./constants.js";
export {
  DEFAULT_BATCH_CONCURRENCY,
  DEFAULT_BATCH_MAX_RETRIES,
  HARD_MAX_BATCH_CONCURRENCY,
  HARD_MAX_BATCH_RETRIES,
  runConcurrentBatch,
} from "./batchOrchestrator.js";
export type {
  BatchItemOutcome,
  ConcurrentBatchOptions,
  ConcurrentBatchResult,
} from "./batchOrchestrator.js";
export {
  BudgetExceededError,
  BudgetGuard,
  DEFAULT_DAILY_CAP_CENTS,
  DEFAULT_SESSION_CAP_CENTS,
} from "./budgetGuard.js";
export type { BudgetGuardConfig, BudgetSnapshot } from "./budgetGuard.js";
export { createByokSession } from "./byokSession.js";
export type {
  ByokExecuteRequest,
  ByokExecuteResult,
  ByokSession,
  ByokSessionConfig,
} from "./byokSession.js";
export { UNASSIGNED_COST_TAG, UsageCostLedger } from "./costLedger.js";
export type {
  RecordUsageInput,
  UsageLedgerEntry,
  UsageLedgerFilter,
  UsageRollup,
} from "./costLedger.js";
export {
  exportPassThroughCsv,
  exportPassThroughJson,
  formatSafeCsvCell,
  PASSTHROUGH_EXPORT_SCHEMA_VERSION,
} from "./costLedgerExport.js";
export type { PassThroughExportPayload, PassThroughSummary } from "./costLedgerExport.js";
export {
  buildSignalsForIntent,
  DEFAULT_INTENT_TIER_MAP,
  planRouteForIntent,
  resolveIntentTier,
} from "./intentRouting.js";
export type {
  IntentRoutingDecision,
  IntentRoutingPolicy,
  RoutingTierName,
  TaskIntent,
} from "./intentRouting.js";
export {
  BYOK_COST_DISCLOSURE,
  BYOK_PROVIDER_REPORTED_DISCLOSURE,
  centsToUsd,
  DEFAULT_MODEL_RATES,
  DEFAULT_RATE_TABLE_VERSION,
  estimateBatchCost,
  LocalRateTable,
  MICRO_CENTS_PER_CENT,
  MICRO_CENTS_PER_USD,
  microCentsToCents,
} from "./rateTable.js";
export type {
  BatchCostEstimate,
  BatchCostEstimateInput,
  ComputedTokenCost,
  CostSource,
  ModelRateEntry,
  TokenCostInput,
} from "./rateTable.js";
export { SeatPolicyEngine, TierPolicyDeniedError } from "./seatPolicyEngine.js";
export type {
  SeatPolicyDecision,
  SeatPolicyEngineConfig,
  SeatPolicyRequest,
} from "./seatPolicyEngine.js";
export {
  authorizeSeatRequest,
  checkSeatBudgets,
  enforceSeatDecision,
  recordSeatSpend,
} from "./seatPolicyAuthorize.js";
export {
  POLICY_AUDIT_GENESIS_HASH,
  PolicyAuditLog,
  verifyPolicyAuditChain,
} from "./policyAudit.js";
export type { PolicyAuditEntry, PolicyAuditEvent, PolicyAuditInput } from "./policyAudit.js";
export { buildRolePolicies, modelPassesLists, normalizeRolePolicy } from "./policyConfig.js";
export type { RoleTierPolicy, SeatRegistration } from "./policyConfig.js";
export {
  isOverrideActive,
  overrideMatchesScope,
  validateOverrideGrant,
} from "./policyOverrides.js";
export type { PolicyScope, TierOverride, TierOverrideGrant } from "./policyOverrides.js";
export {
  DEFAULT_ROLE_TIER_CEILINGS,
  isPolicyTierName,
  isSafePolicyId,
  isSeatRole,
  maxPolicyTier,
  modelFitsCeiling,
  OVERRIDE_GRANTOR_ROLES,
  parseStrictIsoTimestamp,
  policyTierBounds,
} from "./policyTiers.js";
export type { OnExceedAction, PolicyTierName, SeatRole } from "./policyTiers.js";
export { SeatBudgetExceededError, SeatSpendLedger } from "./seatSpend.js";
export type { SeatSpendCaps, SeatSpendSnapshot } from "./seatSpend.js";
export {
  DEFAULT_POLICY_STATE_FILE,
  loadPolicyState,
  savePolicyState,
} from "./policyState.js";
export {
  LICENSE_PREFIX,
  MODEL_ROUTER_SKU,
  SUITE_SKU,
  SCALE_LABELS,
  SCALE_MAX_SEATS,
  earlyAdopterUpdatesThrough,
  isAcceptedProductSku,
  isVersionEntitled,
  loadLicensePublicKey,
  perpetualFallbackActive,
  verifyLicenseEntitlement,
} from "./support/licensing.js";
export type {
  EntitlementTier,
  LicenseEntitlement,
  LicenseType,
  LicenseVerifyFailure,
  LicenseVerifyResult,
  PaidLicenseType,
  VersionEntitlement,
} from "./support/licensing.js";
export {
  EMBEDDED_LICENSE_PUBLIC_KEY,
  decodeCanonicalRawPublicKey,
  embeddedLicensePublicKeyBytes,
  embeddedLicensePublicKeySha256,
  rawEd25519PublicKeyToSpki,
  resolveLicensePublicKey,
} from "./support/license-public-key.js";
export {
  DEFAULT_LICENSE_STATE_FILE,
  LICENSE_PERPETUAL_NOTICE,
  activateLicenseKey,
  deactivateLicenseKey,
  licenseKeyFingerprint,
  loadLicenseStatus,
} from "./support/license-store.js";
export type { LicenseStatus } from "./support/license-store.js";
export { startRouterUiServer } from "./ui/server.js";
export type { RouterUiServerHandle, RouterUiServerOptions } from "./ui/server.js";
