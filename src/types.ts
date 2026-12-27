/**
 * Public TypeScript interfaces and types for sovereign-model-router.
 *
 * @packageDocumentation
 */

/** Discrete routing tier from deterministic no-LLM execution (0) to frontier reasoning (3). */
export type ModelTier = 0 | 1 | 2 | 3;

/** Supported built-in provider adapter kinds plus custom caller adapters. */
export type ProviderKind =
  | "deterministic"
  | "openai"
  | "openai-compatible"
  | "openrouter"
  | "anthropic"
  | "gemini"
  | "xai"
  | "ollama"
  | "custom";

/** Capability tags declared on a model profile and requested by a task. */
export type ModelCapability =
  | "text"
  | "vision"
  | "json-schema"
  | "tool-calling"
  | "long-context"
  | "math-accounting";

/** Configuration describing a single routable model or deterministic handler. */
export interface ModelProfile {
  /** Unique identifier for this profile within a router config. */
  readonly id: string;
  /** Human-readable display name. */
  readonly name: string;
  /** Provider adapter kind used to execute this profile. */
  readonly provider: ProviderKind;
  /** Cost/capability tier (0 = deterministic, 1 = fast, 2 = balanced, 3 = frontier). */
  readonly tier: ModelTier;
  /** True when the profile is marked for loopback or RFC1918 endpoints. */
  readonly local: boolean;
  /** Upstream model name sent in provider API requests. */
  readonly modelId: string;
  /** Capabilities supported by this model. */
  readonly capabilities: readonly ModelCapability[];
  /** Maximum combined context window in tokens. */
  readonly maxContextTokens: number;
  /** Estimated USD cost per 1,000 input tokens. */
  readonly inputCostPer1kUsd: number;
  /** Estimated USD cost per 1,000 output tokens. */
  readonly outputCostPer1kUsd: number;
  /** Typical end-to-end latency estimate in milliseconds. */
  readonly estimatedLatencyMs: number;
  /** Optional explicit HTTP endpoint URL (required for local/custom endpoints). */
  readonly endpoint?: string;
  /**
   * OpenAI-compatible custom endpoint base URL (for example `https://llm.example.com/v1`).
   * Used by provider `"custom"`. `/chat/completions` is appended when omitted.
   */
  readonly customBaseUrl?: string;
  /** Optional explicit API key passed by the caller (never read implicitly from process.env). */
  readonly apiKey?: string;
  /** Optional static HTTP headers merged into adapter requests. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Optional per-model HTTP timeout in milliseconds. */
  readonly timeoutMs?: number;
  /**
   * Explicit opt-in for contracted self-hosted or local deployments.
   * When false or omitted, private/loopback/link-local/metadata destinations are rejected.
   */
  readonly allowPrivateNetwork?: boolean;
  /**
   * Explicit opt-in for plaintext HTTP. HTTPS is required unless this is true.
   * Documented for contracted local/self-hosted deployments only.
   */
  readonly allowInsecureHttp?: boolean;
  /** Optional tie-breaking priority (higher value preferred within the same tier and cost). */
  readonly priority?: number;
}

/** Input signals describing a task's complexity, capabilities, and hard constraints. */
export interface TaskSignals {
  /** Raw input length in characters (converted to token estimate when tokens omitted). */
  readonly inputChars?: number;
  /** Explicit estimated input token count. */
  readonly estimatedInputTokens?: number;
  /** Explicit estimated output token count. */
  readonly estimatedOutputTokens?: number;
  /** Document page count for multi-page extraction workloads. */
  readonly pageCount?: number;
  /** True when images or visual layout understanding is required. */
  readonly requiresVision?: boolean;
  /** True when strict JSON schema adherence is required. */
  readonly requiresStrictSchema?: boolean;
  /** True when numeric, accounting, or mathematical tie-out invariants are required. */
  readonly requiresMathInvariants?: boolean;
  /** True when multi-step or ambiguous reasoning is required. */
  readonly requiresMultiStepReasoning?: boolean;
  /** Hard privacy filter: when true, blocks all non-local and non-loopback endpoints. */
  readonly localOnly?: boolean;
  /** Hard maximum estimated USD cost per request. */
  readonly maxCostUsd?: number;
  /** Hard maximum estimated latency in milliseconds. */
  readonly maxLatencyMs?: number;
  /** Minimum allowed tier. */
  readonly minTier?: ModelTier;
  /** Maximum allowed tier. */
  readonly maxTier?: ModelTier;
  /** True when a deterministic Tier 0 parser/rule can handle the task without an LLM. */
  readonly deterministicEligible?: boolean;
  /** Additional explicit capabilities required for the task. */
  readonly requiredCapabilities?: readonly ModelCapability[];
}

/** Explainable breakdown of the deterministic complexity score. */
export interface ScoreBreakdown {
  /** Points contributed by token/character/page volume (0..35). */
  readonly volumeScore: number;
  /** Points contributed by vision/multimodal requirements (0..25). */
  readonly multimodalScore: number;
  /** Points contributed by strict schema and math/accounting invariants (0..25). */
  readonly invariantScore: number;
  /** Points contributed by multi-step reasoning requirements (0..25). */
  readonly reasoningScore: number;
  /** Clamped total complexity score (0..100). */
  readonly totalScore: number;
  /** Tier recommended solely from task signals before model filtering. */
  readonly recommendedTier: ModelTier;
  /** Human-readable explanation of each contributing factor. */
  readonly reasons: readonly string[];
}

/** Record explaining why a model profile was excluded from routing. */
export interface FilteredModel {
  /** Profile id that was excluded. */
  readonly modelId: string;
  /** Tier of the excluded profile. */
  readonly tier: ModelTier;
  /** Concrete reasons the profile was filtered out. */
  readonly reasons: readonly string[];
}

/** Eligible model ranked in deterministic execution order. */
export interface CandidateModel {
  /** Model profile eligible to handle the request. */
  readonly model: ModelProfile;
  /** Estimated USD cost for this task. */
  readonly estimatedCostUsd: number;
  /** Deterministic ranking score (lower executes first). */
  readonly rankScore: number;
  /** Explanation of why this candidate was placed at this position. */
  readonly reasons: readonly string[];
}

/** Deterministic dry-run routing decision returned by {@link planRoute}. */
export interface RoutingDecision {
  /** Tier of the top-ranked candidate, or recommended tier if no candidates match. */
  readonly selectedTier: ModelTier;
  /** Complexity score breakdown. */
  readonly score: ScoreBreakdown;
  /** Ordered fallback chain of eligible candidates (cheapest eligible first). */
  readonly candidates: readonly CandidateModel[];
  /** Models excluded by hard filters, with explicit reasons. */
  readonly filteredOut: readonly FilteredModel[];
  /** True when Tier 0 deterministic bypass is selected as the top candidate. */
  readonly deterministicBypass: boolean;
  /** Summary reasons for the overall decision. */
  readonly reasons: readonly string[];
}

/** Image payload attached to a multimodal execution request. */
export interface ImageAttachment {
  /** MIME type such as image/png or image/jpeg. */
  readonly mimeType: string;
  /** Base64-encoded image bytes. */
  readonly base64Data: string;
}

/** Request passed to {@link routeAndExecute}. */
export interface ExecutionRequest {
  /** Primary user prompt or task payload. */
  readonly prompt: string;
  /** Optional system prompt. */
  readonly systemPrompt?: string;
  /** Complexity and constraint signals for routing. */
  readonly signals: TaskSignals;
  /** Optional multimodal image attachments. */
  readonly images?: readonly ImageAttachment[];
  /** Optional maximum output tokens override. */
  readonly maxTokens?: number;
  /** Optional sampling temperature override. */
  readonly temperature?: number;
  /** Optional response format hint ("text" or "json"). */
  readonly responseFormat?: "text" | "json";
  /** Optional per-request timeout in milliseconds. */
  readonly timeoutMs?: number;
}

/** Normalized response returned by any provider adapter. */
export interface ProviderResponse {
  /** Text content produced by the model or deterministic handler. */
  readonly content: string;
  /** Profile id that produced this response. */
  readonly modelId: string;
  /** Provider kind that served this response. */
  readonly provider: ProviderKind;
  /** Input token count reported or estimated. */
  readonly inputTokens: number;
  /** Output token count reported or estimated. */
  readonly outputTokens: number;
  /** Optional cached input token count reported by the provider. */
  readonly cachedInputTokens?: number;
  /** Optional exact USD cost reported directly by the provider (e.g. OpenRouter). */
  readonly providerReportedCostUsd?: number;
  /** Measured latency in milliseconds. */
  readonly latencyMs: number;
  /** Optional upstream HTTP status code. */
  readonly rawStatus?: number;
}

/** Outcome returned by a caller-supplied deterministic verifier. */
export type VerificationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly retryable?: boolean };

/** Deterministic verifier function run after each candidate response. */
export type VerifierFn = (
  response: ProviderResponse,
  request: ExecutionRequest,
) => VerificationResult | Promise<VerificationResult>;

/** Options passed into a provider adapter invocation. */
export interface AdapterInvokeOptions {
  /** Timeout in milliseconds enforced via AbortController. */
  readonly timeoutMs: number;
  /** Hard upper bound on response body bytes. */
  readonly maxResponseBytes: number;
  /** Fetch implementation (defaults to globalThis.fetch). */
  readonly fetchImpl: typeof fetch;
  /** Optional deterministic Tier 0 handler when provider is "deterministic". */
  readonly deterministicHandler?: (request: ExecutionRequest) => string | Promise<string>;
  /** Optional DNS lookup override used by the SSRF guard in tests. */
  readonly lookupImpl?: (hostname: string) => Promise<readonly string[]>;
}

/** Pluggable provider adapter interface. */
export interface ProviderAdapter {
  /** Provider kind handled by this adapter. */
  readonly kind: ProviderKind;
  /** Execute a single model call with bounded timeout and response size. */
  invoke(
    model: ModelProfile,
    request: ExecutionRequest,
    options: AdapterInvokeOptions,
  ): Promise<ProviderResponse>;
}

/** Outcome classification for a single attempt in the audit log. */
export type AttemptOutcome =
  | "success"
  | "verification-failed"
  | "provider-error"
  | "skipped-circuit-open";

/** Structured audit entry for one attempt in the verify-then-escalate chain. */
export interface AttemptRecord {
  /** 1-based attempt index. */
  readonly attemptNumber: number;
  /** Profile id attempted. */
  readonly modelId: string;
  /** Tier of the profile attempted. */
  readonly tier: ModelTier;
  /** Provider kind of the profile attempted. */
  readonly provider: ProviderKind;
  /** Outcome of this attempt. */
  readonly outcome: AttemptOutcome;
  /** Measured attempt latency in milliseconds. */
  readonly latencyMs: number;
  /** Estimated USD cost incurred by this attempt. */
  readonly estimatedCostUsd: number;
  /** Input tokens recorded for this attempt. */
  readonly inputTokens: number;
  /** Output tokens recorded for this attempt. */
  readonly outputTokens: number;
  /** Optional error message when outcome is provider-error. */
  readonly error?: string;
  /** Optional verification failure reason when outcome is verification-failed. */
  readonly verificationReason?: string;
  /** Optional reason execution escalated to the next candidate. */
  readonly escalationReason?: string;
}

/** Final outcome of a {@link routeAndExecute} call. */
export type ExecutionFinalOutcome = "succeeded" | "exhausted" | "deterministic-bypass";

/** Complete structured audit log of a routed execution. */
export interface RoutingAuditLog {
  /** ISO-8601 UTC timestamp when execution started. */
  readonly startedAt: string;
  /** ISO-8601 UTC timestamp when execution finished. */
  readonly finishedAt: string;
  /** Total elapsed wall-clock latency in milliseconds. */
  readonly totalLatencyMs: number;
  /** Sum of estimated USD costs across all attempts. */
  readonly totalEstimatedCostUsd: number;
  /** Initial deterministic routing decision. */
  readonly decision: RoutingDecision;
  /** Ordered list of all attempts made. */
  readonly attempts: readonly AttemptRecord[];
  /** Overall final outcome. */
  readonly finalOutcome: ExecutionFinalOutcome;
  /** Winning profile id, or null if all candidates were exhausted. */
  readonly selectedModelId: string | null;
}

/** Result returned by {@link routeAndExecute}. */
export interface ExecuteResult {
  /** True when a candidate produced a verified response. */
  readonly ok: boolean;
  /** Winning response when ok is true, otherwise null. */
  readonly response: ProviderResponse | null;
  /** Complete structured audit log. */
  readonly auditLog: RoutingAuditLog;
  /** Terminal error summary when ok is false. */
  readonly error?: string;
}

/** Configuration for the per-model circuit breaker. */
export interface CircuitBreakerConfig {
  /** Consecutive failures required to open the circuit. */
  readonly failureThreshold: number;
  /** Cooldown duration in milliseconds before trying the model again. */
  readonly cooldownMs: number;
}

/** Top-level router configuration. */
export interface RouterConfig {
  /** Available model profiles. */
  readonly models: readonly ModelProfile[];
  /** Optional circuit breaker configuration. */
  readonly circuitBreaker?: CircuitBreakerConfig;
  /** Default HTTP timeout in milliseconds. */
  readonly defaultTimeoutMs?: number;
  /** Maximum response body size in bytes. */
  readonly maxResponseBytes?: number;
  /** Hard upper bound on total execution attempts across all candidates. */
  readonly maxAttempts?: number;
  /** Maximum retries per candidate on transient provider errors. */
  readonly maxRetriesPerModel?: number;
  /** Optional custom adapters keyed by ProviderKind. */
  readonly adapters?: ReadonlyMap<ProviderKind, ProviderAdapter>;
}

/** Validation outcome for a router configuration file or object. */
export interface ConfigValidationResult {
  /** True when zero errors were found. */
  readonly valid: boolean;
  /** Blocking validation errors. */
  readonly errors: readonly string[];
  /** Non-blocking configuration warnings. */
  readonly warnings: readonly string[];
}

/** Manual npm registry update check result. */
export interface CheckUpdateResult {
  /** Package name checked. */
  readonly packageName: string;
  /** Local installed version. */
  readonly currentVersion: string;
  /** Latest version published on npm, or null if unreachable/unpublished. */
  readonly latestVersion: string | null;
  /** True when a newer version is available on npm. */
  readonly updateAvailable: boolean;
  /** Status classification. */
  readonly status: "up-to-date" | "update-available" | "not-published" | "error";
  /** Human-readable status message. */
  readonly message: string;
}

/** Options for constructing a redacted pre-filled GitHub issue URL. */
export interface FeedbackOptions {
  /** Issue template type. */
  readonly type: "bug" | "feature";
  /** Optional issue title. */
  readonly title?: string;
  /** Optional summary or proposal body. */
  readonly summary?: string;
  /** Optional diagnostic logs (bug reports only). */
  readonly logs?: string;
  /** Optional package version override. */
  readonly packageVersion?: string;
  /** Optional Node.js version override. */
  readonly nodeVersion?: string;
  /** Optional OS platform override. */
  readonly platform?: string;
}

/** Injectable I/O streams for testable CLI execution. */
export interface CliIo {
  /** Write to standard output. */
  readonly stdout: (text: string) => void;
  /** Write to standard error. */
  readonly stderr: (text: string) => void;
  /** True when stdout is an interactive terminal. */
  readonly isTty?: boolean;
  /** True when running under CI. */
  readonly isCi?: boolean;
  /** Optional fetch implementation override for check-update. */
  readonly fetchImpl?: typeof fetch;
  /** Path of the running CLI script, used to detect the install mode. */
  readonly scriptPath?: string;
  /** Process environment map. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional package-manager runner override for update tests. */
  readonly commandRunner?: (file: string, args: readonly string[]) => { readonly status: number; readonly stdout: string; readonly stderr: string };
  /** Working directory used to locate a local CHANGELOG.md. */
  readonly cwd?: string;
  /** Injected changelog markdown for tests. */
  readonly changelogMarkdown?: string;
  /** Injected GitHub-style release array for tests. */
  readonly changelogReleases?: readonly unknown[];
  /** Injected What's New state path for tests. */
  readonly statePath?: string;
  /** Injected home directory for default What's New state resolution. */
  readonly homedir?: string;
  /** Optional stdin reader used by `license activate --stdin`. */
  readonly readStdin?: () => Promise<string>;
  /** Test hook: resolve when the UI server should stop waiting. */
  readonly uiHoldUntilStop?: () => Promise<void>;
  /** Test hook invoked after the UI server starts listening. */
  readonly uiOnStarted?: (server: {
    readonly url: string;
    readonly port: number;
    readonly token: string;
    readonly csrfToken: string;
    close(): Promise<void>;
  }) => void;
}
