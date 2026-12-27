/**
 * Built-in zero-dependency BYOK provider adapters (OpenAI, OpenAI-compatible,
 * xAI, Anthropic, Gemini, custom OpenAI-compatible endpoints, and Deterministic Tier 0).
 *
 * @packageDocumentation
 */
import { createAnthropicAdapter } from "./anthropicInvoke.js";
import { createGeminiAdapter } from "./geminiInvoke.js";
import { postJsonBounded, ProviderHttpError } from "./httpClient.js";
import { createOpenAiAdapter } from "./openaiInvoke.js";
import { buildAuthHeaders } from "./providerAuth.js";
import { resolveModelTimeoutMs, resolveSafeProviderUrl } from "./providerEndpoint.js";
import { isRecord, readNumber } from "./providerUsage.js";
import type {
  ExecutionRequest,
  ModelProfile,
  ProviderAdapter,
  ProviderKind,
  ProviderResponse,
} from "./types.js";
import { estimateInputTokens } from "./validation.js";

function createOllamaAdapter(): ProviderAdapter {
  return {
    kind: "ollama",
    async invoke(model, request, options): Promise<ProviderResponse> {
      const messages: unknown[] = [];
      if (request.systemPrompt) messages.push({ role: "system", content: request.systemPrompt });
      messages.push({ role: "user", content: request.prompt });
      const res = await postJsonBounded({
        url: await resolveSafeProviderUrl(model, options),
        headers: buildAuthHeaders(model, "authorization", "Bearer "),
        body: { model: model.modelId, messages, stream: false },
        timeoutMs: resolveModelTimeoutMs(model, options),
        maxResponseBytes: options.maxResponseBytes,
        fetchImpl: options.fetchImpl,
      });
      return parseOllamaResponse(model, request, res);
    },
  };
}

function parseOllamaResponse(
  model: ModelProfile,
  request: ExecutionRequest,
  res: { readonly data: unknown; readonly latencyMs: number; readonly status: number },
): ProviderResponse {
  const msg = isRecord(res.data) && isRecord(res.data.message) ? res.data.message : undefined;
  if (!msg || typeof msg.content !== "string") {
    throw new ProviderHttpError("Ollama response missing message.content", false, res.status);
  }
  const usageObj = isRecord(res.data) ? res.data : undefined;
  return {
    content: msg.content,
    modelId: model.id,
    provider: model.provider,
    inputTokens: readNumber(usageObj, "prompt_eval_count", estimateInputTokens(request.signals)),
    outputTokens: readNumber(usageObj, "eval_count", Math.ceil(msg.content.length / 4)),
    latencyMs: res.latencyMs,
    rawStatus: res.status,
  };
}

function createDeterministicAdapter(): ProviderAdapter {
  return {
    kind: "deterministic",
    async invoke(model, request, options): Promise<ProviderResponse> {
      if (typeof options.deterministicHandler !== "function") {
        throw new ProviderHttpError("Tier 0 deterministic model invoked without deterministicHandler", false);
      }
      const start = performance.now();
      const content = await options.deterministicHandler(request);
      const latencyMs = Math.max(0, Math.round(performance.now() - start));
      return {
        content,
        modelId: model.id,
        provider: model.provider,
        inputTokens: 0,
        outputTokens: 0,
        latencyMs,
      };
    },
  };
}

/**
 * Creates a fresh Map containing all built-in zero-dependency provider adapters.
 */
export function createBuiltInAdapters(): Map<ProviderKind, ProviderAdapter> {
  return new Map<ProviderKind, ProviderAdapter>([
    ["deterministic", createDeterministicAdapter()],
    ["openai", createOpenAiAdapter("openai")],
    ["openai-compatible", createOpenAiAdapter("openai-compatible")],
    ["openrouter", createOpenAiAdapter("openrouter")],
    ["xai", createOpenAiAdapter("xai")],
    ["anthropic", createAnthropicAdapter()],
    ["gemini", createGeminiAdapter()],
    ["ollama", createOllamaAdapter()],
    ["custom", createOpenAiAdapter("custom")],
  ]);
}

/**
 * Resolves a provider adapter from custom overrides or built-ins with an explicit function guard.
 */
export function resolveAdapter(
  provider: ProviderKind,
  builtIns: ReadonlyMap<ProviderKind, ProviderAdapter>,
  custom?: ReadonlyMap<ProviderKind, ProviderAdapter>,
): ProviderAdapter {
  const candidate = custom?.get(provider) ?? builtIns.get(provider);
  if (!candidate || typeof candidate.invoke !== "function") {
    throw new ProviderHttpError(`No adapter registered for provider "${provider}"`, false);
  }
  return candidate;
}
