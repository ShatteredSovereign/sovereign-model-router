/**
 * Named constants, hard bounds, and scoring thresholds for sovereign-model-router.
 *
 * @packageDocumentation
 */
import type { ModelCapability, ModelTier, ProviderKind } from "./types.js";

/** Package version string synchronized with package.json. */
export const PACKAGE_VERSION = "0.2.0";

/** Package name on npm. */
export const PACKAGE_NAME = "sovereign-model-router";

/** GitHub repository slug. */
export const REPO_SLUG = "ShatteredSovereign/sovereign-model-router";

/** GitHub repository URL. */
export const REPO_URL = `https://github.com/${REPO_SLUG}`;

/** Default characters per estimated token when only inputChars is provided. */
export const CHARS_PER_TOKEN = 4;

/** Default estimated output tokens when omitted from signals. */
export const DEFAULT_OUTPUT_TOKENS = 512;

/** Default HTTP request timeout in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Minimum allowed timeout in milliseconds. */
export const MIN_TIMEOUT_MS = 50;

/** Maximum allowed timeout in milliseconds (5 minutes). */
export const MAX_TIMEOUT_MS = 300_000;

/** Default maximum HTTP response body size in bytes (2 MiB). */
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Hard ceiling for response body size in bytes (16 MiB). */
export const HARD_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/** Hard ceiling for model profiles in a single router config. */
export const MAX_CONFIG_MODELS = 256;

/** Hard ceiling for total attempts in a single execute call to prevent runaway loops. */
export const HARD_MAX_ATTEMPTS = 12;

/** Default maximum attempts in a single execute call. */
export const DEFAULT_MAX_ATTEMPTS = 6;

/** Hard ceiling for retries on a single model. */
export const HARD_MAX_RETRIES_PER_MODEL = 3;

/** Default retries per model on transient provider errors. */
export const DEFAULT_MAX_RETRIES_PER_MODEL = 1;

/** Default circuit breaker consecutive failure threshold. */
export const DEFAULT_BREAKER_FAILURE_THRESHOLD = 3;

/** Default circuit breaker cooldown in milliseconds (60 seconds). */
export const DEFAULT_BREAKER_COOLDOWN_MS = 60_000;

/** Complexity score cutoff for Tier 2 (Balanced). */
export const TIER_2_SCORE_THRESHOLD = 35;

/** Complexity score cutoff for Tier 3 (Frontier). */
export const TIER_3_SCORE_THRESHOLD = 70;

/** Maximum complexity score. */
export const MAX_COMPLEXITY_SCORE = 100;

/** Token volume thresholds for deterministic volume scoring. */
export const VOLUME_TOKEN_MEDIUM = 4_000;
export const VOLUME_TOKEN_HIGH = 16_000;
export const VOLUME_TOKEN_EXTREME = 64_000;

/** Page count thresholds for document volume scoring. */
export const VOLUME_PAGES_MEDIUM = 5;
export const VOLUME_PAGES_HIGH = 25;

/** Weight constants for complexity scoring components. */
export const SCORE_VOLUME_MEDIUM = 10;
export const SCORE_VOLUME_HIGH = 20;
export const SCORE_VOLUME_EXTREME = 35;
export const SCORE_PAGES_BONUS = 10;
export const SCORE_VISION = 25;
export const SCORE_STRICT_SCHEMA = 10;
export const SCORE_MATH_INVARIANTS = 15;
export const SCORE_MULTI_STEP = 25;

/** Weight multipliers used for deterministic candidate ranking. */
export const RANK_TIER_WEIGHT = 100;
export const RANK_TIER_MISMATCH_PENALTY = 50;
export const RANK_COST_WEIGHT = 10;
export const RANK_PRIORITY_WEIGHT = 0.01;

/** Default provider endpoints when a profile omits an explicit endpoint. */
export const DEFAULT_PROVIDER_ENDPOINTS: ReadonlyMap<ProviderKind, string> = new Map<ProviderKind, string>([
  ["openai", "https://api.openai.com/v1/chat/completions"],
  ["openai-compatible", "https://api.openai.com/v1/chat/completions"],
  ["openrouter", "https://openrouter.ai/api/v1/chat/completions"],
  ["xai", "https://api.x.ai/v1/chat/completions"],
  ["anthropic", "https://api.anthropic.com/v1/messages"],
  ["gemini", "https://generativelanguage.googleapis.com/v1beta/models"],
  ["ollama", "http://127.0.0.1:11434/api/chat"],
]);

/** Valid tier set for runtime validation. */
export const VALID_TIERS: ReadonlySet<ModelTier> = new Set<ModelTier>([0, 1, 2, 3]);

/** Valid provider kind set for runtime validation. */
export const VALID_PROVIDERS: ReadonlySet<ProviderKind> = new Set<ProviderKind>([
  "deterministic",
  "openai",
  "openai-compatible",
  "openrouter",
  "anthropic",
  "gemini",
  "xai",
  "ollama",
  "custom",
]);

/** Valid capability tag set for runtime validation. */
export const VALID_CAPABILITIES: ReadonlySet<ModelCapability> = new Set<ModelCapability>([
  "text",
  "vision",
  "json-schema",
  "tool-calling",
  "long-context",
  "math-accounting",
]);

/** Prototype-related keys rejected as model ids or header keys. */
export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

/** HTTP 401 Unauthorized. */
export const HTTP_UNAUTHORIZED = 401;

/** HTTP 403 Forbidden. */
export const HTTP_FORBIDDEN = 403;

/** HTTP status codes treated as transient and eligible for retry/escalation. */
export const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set<number>([
  408,
  425,
  429,
  500,
  502,
  503,
  504,
]);

/** Minimum allowed response body size in bytes (1 KiB). */
export const MIN_RESPONSE_BYTES = 1024;

/** IPv4 octet upper bound. */
export const IPV4_MAX_OCTET = 255;

/** RFC1918 & loopback IPv4 prefix constants. */
export const IPV4_CLASS_A_PRIVATE = 10;
export const IPV4_LOOPBACK_PREFIX = 127;
export const IPV4_CLASS_B_FIRST = 172;
export const IPV4_CLASS_B_MIN_SECOND = 16;
export const IPV4_CLASS_B_MAX_SECOND = 31;
export const IPV4_CLASS_C_FIRST = 192;
export const IPV4_CLASS_C_SECOND = 168;

/** Unspecified / "this" network IPv4 prefix. */
export const IPV4_UNSPECIFIED_PREFIX = 0;

/** CGNAT shared-address IPv4 prefix (RFC 6598). */
export const IPV4_CGNAT_FIRST = 100;
export const IPV4_CGNAT_MIN_SECOND = 64;
export const IPV4_CGNAT_MAX_SECOND = 127;

/** Link-local IPv4 prefix, including cloud metadata (169.254.169.254). */
export const IPV4_LINK_LOCAL_FIRST = 169;
export const IPV4_LINK_LOCAL_SECOND = 254;

/** IETF protocol assignment IPv4 block 192.0.0.0/24. */
export const IPV4_IETF_SECOND = 0;
export const IPV4_IETF_THIRD = 0;

/** Benchmarking IPv4 block 198.18.0.0/15. */
export const IPV4_BENCHMARK_FIRST = 198;
export const IPV4_BENCHMARK_MIN_SECOND = 18;
export const IPV4_BENCHMARK_MAX_SECOND = 19;

/** Multicast IPv4 prefix (224.0.0.0/4). */
export const IPV4_MULTICAST_MIN = 224;

/** Cloud metadata IPv4 host. */
export const IPV4_METADATA_HOST = "169.254.169.254";

/** IPv6 unique-local first-hextet mask (fc00::/7). */
export const IPV6_ULA_MASK = 0xfe00;
export const IPV6_ULA_VALUE = 0xfc00;

/** IPv6 link-local first-hextet mask (fe80::/10). */
export const IPV6_LINK_LOCAL_MASK = 0xffc0;
export const IPV6_LINK_LOCAL_VALUE = 0xfe80;

/** IPv6 multicast first-hextet mask (ff00::/8). */
export const IPV6_MULTICAST_MASK = 0xff00;
export const IPV6_MULTICAST_VALUE = 0xff00;

/** IPv4-mapped IPv6 marker hextet. */
export const IPV6_MAPPED_MARKER = 0xffff;

/** Minimum BYOK API key length accepted at invoke time. */
export const MIN_API_KEY_LENGTH = 8;

/** Cloud metadata hostnames blocked by the SSRF guard. */
export const METADATA_HOSTNAMES: ReadonlySet<string> = new Set<string>([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

/** CLI usage / unknown-flag failures exit with this status (fail closed). */
export const CLI_USAGE_EXIT = 2;

/** Maximum JSON nesting depth accepted from config, signals, policy, and provider payloads. */
export const MAX_JSON_DEPTH = 32;

/** Maximum prompt or system-prompt length in UTF-16 code units. */
export const MAX_PROMPT_CHARS = 1_048_576;

/** Maximum base64 image payload length accepted on an execution request. */
export const MAX_IMAGE_BASE64_CHARS = 8_388_608;
