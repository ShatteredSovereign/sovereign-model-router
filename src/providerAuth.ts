/**
 * BYOK credential checks and auth-header construction for built-in adapters.
 *
 * @packageDocumentation
 */
import { MIN_API_KEY_LENGTH } from "./constants.js";
import { ProviderHttpError } from "./httpClient.js";
import type { ModelProfile, ProviderKind } from "./types.js";

const KEY_REQUIRED_PROVIDERS: ReadonlySet<ProviderKind> = new Set<ProviderKind>([
  "openai",
  "openai-compatible",
  "openrouter",
  "anthropic",
  "gemini",
  "xai",
  "custom",
]);

/** True when the provider requires a caller-supplied BYOK API key by default. */
export function providerRequiresApiKey(model: ModelProfile): boolean {
  if (model.allowPrivateNetwork === true && (model.provider === "custom" || model.provider === "openai-compatible")) {
    return false;
  }
  return KEY_REQUIRED_PROVIDERS.has(model.provider);
}

/** Throws a non-retryable error when a required BYOK key is missing or too short. */
export function assertProviderApiKey(model: ModelProfile): void {
  if (!providerRequiresApiKey(model)) return;
  const key = model.apiKey?.trim() ?? "";
  if (key.length === 0) {
    throw new ProviderHttpError(
      `Model "${model.id}" is missing an API key for provider "${model.provider}"`,
      false,
    );
  }
  if (key.length < MIN_API_KEY_LENGTH) {
    throw new ProviderHttpError(
      `Model "${model.id}" has an invalid API key for provider "${model.provider}"`,
      false,
    );
  }
}

/**
 * Builds request headers with a null prototype so prototype keys cannot leak
 * into later header reads. Auth material is applied after caller headers.
 */
export function buildAuthHeaders(
  model: ModelProfile,
  authHeader: string,
  authPrefix: string,
): Record<string, string> {
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  if (model.headers) {
    for (const [k, v] of Object.entries(model.headers)) {
      headers[k] = v;
    }
  }
  if (model.apiKey) {
    headers[authHeader] = authPrefix ? `${authPrefix}${model.apiKey}` : model.apiKey;
  }
  return headers;
}
