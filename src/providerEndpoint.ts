/**
 * Resolves provider URLs, timeouts, and SSRF policy for built-in adapters.
 *
 * @packageDocumentation
 */
import {
  DEFAULT_PROVIDER_ENDPOINTS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
} from "./constants.js";
import { ProviderHttpError } from "./httpClient.js";
import { assertSafeEndpoint, endpointPolicyFromFlags } from "./ssrfGuard.js";
import type { HostLookup } from "./ssrfGuard.js";
import type { AdapterInvokeOptions, ModelProfile } from "./types.js";

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function customChatUrl(base: string): string {
  const trimmed = trimSlash(base);
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

/** Resolves the HTTP URL an adapter should call for a model profile. */
export function resolveProviderUrl(model: ModelProfile): string {
  if (model.provider === "custom") {
    const base = model.customBaseUrl ?? model.endpoint;
    if (!base) {
      throw new ProviderHttpError(`Model "${model.id}" is missing customBaseUrl`, false);
    }
    return customChatUrl(base);
  }
  if (model.provider === "gemini") {
    return resolveGeminiUrl(model);
  }
  const endpoint = model.endpoint ?? DEFAULT_PROVIDER_ENDPOINTS.get(model.provider);
  if (!endpoint) {
    throw new ProviderHttpError(`Model "${model.id}" is missing an endpoint URL`, false);
  }
  return endpoint;
}

function resolveGeminiUrl(model: ModelProfile): string {
  const endpoint = model.endpoint ?? DEFAULT_PROVIDER_ENDPOINTS.get("gemini") ?? "";
  const base = trimSlash(endpoint);
  if (base.length === 0) {
    throw new ProviderHttpError(`Model "${model.id}" is missing an endpoint URL`, false);
  }
  if (base.endsWith(":generateContent")) return base;
  return `${base}/${encodeURIComponent(model.modelId)}:generateContent`;
}

/** Resolves a per-model timeout, falling back to adapter invoke options. */
export function resolveModelTimeoutMs(model: ModelProfile, options: AdapterInvokeOptions): number {
  const raw = model.timeoutMs ?? options.timeoutMs;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, raw));
}

/** Enforces TLS and SSRF policy, then returns the URL that will be requested. */
export async function resolveSafeProviderUrl(
  model: ModelProfile,
  options: AdapterInvokeOptions,
): Promise<string> {
  const url = resolveProviderUrl(model);
  const lookup: HostLookup | undefined = options.lookupImpl;
  const policy = endpointPolicyFromFlags(model.allowPrivateNetwork, model.allowInsecureHttp);
  if (lookup) {
    await assertSafeEndpoint(url, policy, lookup);
  } else {
    await assertSafeEndpoint(url, policy);
  }
  return url;
}
