/**
 * Deterministic validation for router configs, endpoints, and safe identifiers.
 *
 * @packageDocumentation
 */
import {
  CHARS_PER_TOKEN,
  DEFAULT_OUTPUT_TOKENS,
  FORBIDDEN_PROTOTYPE_KEYS,
  HARD_MAX_ATTEMPTS,
  HARD_MAX_RESPONSE_BYTES,
  HARD_MAX_RETRIES_PER_MODEL,
  MAX_CONFIG_MODELS,
  IPV4_CLASS_A_PRIVATE,
  IPV4_CLASS_B_FIRST,
  IPV4_CLASS_B_MAX_SECOND,
  IPV4_CLASS_B_MIN_SECOND,
  IPV4_CLASS_C_FIRST,
  IPV4_CLASS_C_SECOND,
  IPV4_LOOPBACK_PREFIX,
  IPV4_MAX_OCTET,
  MAX_TIMEOUT_MS,
  MIN_RESPONSE_BYTES,
  MIN_TIMEOUT_MS,
  VALID_CAPABILITIES,
  VALID_PROVIDERS,
  VALID_TIERS,
} from "./constants.js";
import type {
  ConfigValidationResult,
  ModelCapability,
  ModelProfile,
  ModelTier,
  ProviderKind,
  RouterConfig,
  TaskSignals,
} from "./types.js";

const LOOPBACK_HOSTS = new Set<string>(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Return true when a trimmed key matches a dangerous Object.prototype property name. */
export function isPrototypeKey(key: string): boolean {
  const normalized = key.trim();
  return normalized.length > 0 && FORBIDDEN_PROTOTYPE_KEYS.has(normalized);
}

/** Return true when a hostname resolves strictly to loopback or RFC1918 local network. */
export function isLocalEndpointUrl(endpoint: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) {
    return true;
  }
  return isPrivateIpv4(host);
}

function parseIpv4Octets(host: string): readonly [number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  const valid = nums.every((n) => Number.isInteger(n) && n >= 0 && n <= IPV4_MAX_OCTET);
  return valid ? [nums[0] ?? -1, nums[1] ?? -1] : null;
}

function isPrivateIpv4(host: string): boolean {
  const octets = parseIpv4Octets(host);
  if (!octets) return false;
  const [first, second] = octets;
  if (first === IPV4_CLASS_A_PRIVATE || first === IPV4_LOOPBACK_PREFIX) return true;
  if (first === IPV4_CLASS_C_FIRST && second === IPV4_CLASS_C_SECOND) return true;
  return first === IPV4_CLASS_B_FIRST && second >= IPV4_CLASS_B_MIN_SECOND && second <= IPV4_CLASS_B_MAX_SECOND;
}

/** Estimate input tokens from TaskSignals using explicit tokens or character count. */
export function estimateInputTokens(signals: TaskSignals): number {
  if (typeof signals.estimatedInputTokens === "number" && Number.isFinite(signals.estimatedInputTokens)) {
    return Math.max(0, Math.ceil(signals.estimatedInputTokens));
  }
  if (typeof signals.inputChars === "number" && Number.isFinite(signals.inputChars)) {
    return Math.max(0, Math.ceil(signals.inputChars / CHARS_PER_TOKEN));
  }
  return 0;
}

/** Estimate output tokens from TaskSignals with a safe default. */
export function estimateOutputTokens(signals: TaskSignals): number {
  if (typeof signals.estimatedOutputTokens === "number" && Number.isFinite(signals.estimatedOutputTokens)) {
    return Math.max(0, Math.ceil(signals.estimatedOutputTokens));
  }
  return DEFAULT_OUTPUT_TOKENS;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function validateHeaders(headers: unknown, prefix: string, errors: string[]): void {
  if (headers === undefined) {
    return;
  }
  if (typeof headers !== "object" || headers === null || Array.isArray(headers)) {
    errors.push(`${prefix}.headers must be a plain key-value object.`);
    return;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (isPrototypeKey(k)) {
      errors.push(`${prefix}.headers contains forbidden key "${k}".`);
    }
    if (typeof v !== "string") {
      errors.push(`${prefix}.headers["${k}"] must be a string.`);
    }
  }
}

function tryParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

interface ValidationSink {
  readonly prefix: string;
  readonly errors: string[];
  readonly warnings: string[];
}

function checkParsedEndpoint(parsed: URL, model: Partial<ModelProfile>, sink: ValidationSink): void {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    sink.errors.push(`${sink.prefix}.endpoint must use http: or https:.`);
  }
  if (model.local === true && model.endpoint && !isLocalEndpointUrl(model.endpoint)) {
    sink.warnings.push(`${sink.prefix} is marked local=true but endpoint host "${parsed.hostname}" is not loopback/private.`);
  }
}

function validateEndpoint(model: Partial<ModelProfile>, sink: ValidationSink): void {
  if (model.endpoint === undefined) return;
  if (!isNonEmptyString(model.endpoint)) {
    sink.errors.push(`${sink.prefix}.endpoint must be a non-empty URL string.`);
    return;
  }
  const parsed = tryParseUrl(model.endpoint);
  if (!parsed) {
    sink.errors.push(`${sink.prefix}.endpoint is not a valid URL.`);
    return;
  }
  checkParsedEndpoint(parsed, model, sink);
}

function validateCapabilities(capabilities: unknown, prefix: string, errors: string[]): void {
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    errors.push(`${prefix}.capabilities must be a non-empty array.`);
    return;
  }
  for (const cap of capabilities) {
    if (typeof cap !== "string" || !VALID_CAPABILITIES.has(cap as ModelCapability)) {
      errors.push(`${prefix}.capabilities contains unknown capability "${String(cap)}".`);
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validateModelId(id: unknown, prefix: string, seenIds: Set<string>, errors: string[]): void {
  if (!isNonEmptyString(id)) {
    errors.push(`${prefix}.id must be a non-empty string.`);
  } else if (isPrototypeKey(id)) {
    errors.push(`${prefix}.id uses forbidden prototype key "${id}".`);
  } else if (seenIds.has(id)) {
    errors.push(`Duplicate model id "${id}".`);
  } else {
    seenIds.add(id);
  }
}

function validateIdentityFields(
  m: Partial<ModelProfile>,
  prefix: string,
  seenIds: Set<string>,
  errors: string[],
): void {
  validateModelId(m.id, prefix, seenIds, errors);
  if (!isNonEmptyString(m.name)) {
    errors.push(`${prefix}.name must be a non-empty string.`);
  }
  if (!isNonEmptyString(m.modelId)) {
    errors.push(`${prefix}.modelId must be a non-empty string.`);
  }
}

function validateModelNumericFields(m: Partial<ModelProfile>, prefix: string, errors: string[]): void {
  if (!isNonNegativeFinite(m.maxContextTokens) || m.maxContextTokens <= 0) {
    errors.push(`${prefix}.maxContextTokens must be a positive finite number.`);
  }
  if (!isNonNegativeFinite(m.inputCostPer1kUsd)) {
    errors.push(`${prefix}.inputCostPer1kUsd must be a non-negative finite number.`);
  }
  if (!isNonNegativeFinite(m.outputCostPer1kUsd)) {
    errors.push(`${prefix}.outputCostPer1kUsd must be a non-negative finite number.`);
  }
  if (!isNonNegativeFinite(m.estimatedLatencyMs)) {
    errors.push(`${prefix}.estimatedLatencyMs must be a non-negative finite number.`);
  }
}

function validateModelClassification(m: Partial<ModelProfile>, prefix: string, errors: string[]): void {
  if (typeof m.provider !== "string" || !VALID_PROVIDERS.has(m.provider as ProviderKind)) {
    errors.push(`${prefix}.provider must be a valid provider kind.`);
  }
  if (typeof m.tier !== "number" || !VALID_TIERS.has(m.tier as ModelTier)) {
    errors.push(`${prefix}.tier must be 0, 1, 2, or 3.`);
  }
  if (typeof m.local !== "boolean") {
    errors.push(`${prefix}.local must be a boolean.`);
  }
}

function validateSingleModel(entry: unknown, seenIds: Set<string>, sink: ValidationSink): void {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    sink.errors.push(`${sink.prefix} must be an object.`);
    return;
  }
  const m = entry as Partial<ModelProfile>;
  validateIdentityFields(m, sink.prefix, seenIds, sink.errors);
  validateModelClassification(m, sink.prefix, sink.errors);
  validateCapabilities(m.capabilities, sink.prefix, sink.errors);
  validateModelNumericFields(m, sink.prefix, sink.errors);
  validateEndpoint(m, sink);
  validateHeaders(m.headers, sink.prefix, sink.errors);
}

interface RangeSpec {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly integerOnly: boolean;
}

function checkNumericRange(value: unknown, spec: RangeSpec, errors: string[]): void {
  if (value === undefined) return;
  const validType = spec.integerOnly ? Number.isInteger(value) : isNonNegativeFinite(value);
  if (!validType || (value as number) < spec.min || (value as number) > spec.max) {
    const kind = spec.integerOnly ? "an integer " : "";
    errors.push(`${spec.name} must be ${kind}between ${spec.min} and ${spec.max}.`);
  }
}

function validateBounds(cfg: Partial<RouterConfig>, errors: string[]): void {
  checkNumericRange(cfg.defaultTimeoutMs, { name: "defaultTimeoutMs", min: MIN_TIMEOUT_MS, max: MAX_TIMEOUT_MS, integerOnly: false }, errors);
  checkNumericRange(cfg.maxResponseBytes, { name: "maxResponseBytes", min: MIN_RESPONSE_BYTES, max: HARD_MAX_RESPONSE_BYTES, integerOnly: false }, errors);
  checkNumericRange(cfg.maxAttempts, { name: "maxAttempts", min: 1, max: HARD_MAX_ATTEMPTS, integerOnly: true }, errors);
  checkNumericRange(cfg.maxRetriesPerModel, { name: "maxRetriesPerModel", min: 0, max: HARD_MAX_RETRIES_PER_MODEL, integerOnly: true }, errors);
}

/**
 * Deterministically validates a {@link RouterConfig} object or parsed JSON payload.
 */
export function validateRouterConfig(input: unknown): ConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { valid: false, errors: ["Router config must be a JSON object."], warnings };
  }

  const cfg = input as Partial<RouterConfig>;
  if (!Array.isArray(cfg.models) || cfg.models.length === 0) {
    errors.push("models must be a non-empty array of ModelProfile entries.");
  } else if (cfg.models.length > MAX_CONFIG_MODELS) {
    errors.push(`models length exceeds hard limit of ${MAX_CONFIG_MODELS}.`);
  } else {
    const seenIds = new Set<string>();
    for (let i = 0; i < cfg.models.length; i += 1) {
      validateSingleModel(cfg.models[i], seenIds, { prefix: `models[${i}]`, errors, warnings });
    }
  }

  validateBounds(cfg, errors);
  return { valid: errors.length === 0, errors, warnings };
}
