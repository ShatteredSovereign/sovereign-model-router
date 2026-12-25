/**
 * Built-in zero-dependency provider adapters (OpenAI-compatible, xAI, Anthropic,
 * Gemini, Ollama, and Deterministic Tier 0).
 *
 * @packageDocumentation
 */
import { DEFAULT_PROVIDER_ENDPOINTS } from "./constants.js";
import { postJsonBounded, ProviderHttpError } from "./httpClient.js";
import type {
  ExecutionRequest,
  ModelProfile,
  ProviderAdapter,
  ProviderKind,
  ProviderResponse,
} from "./types.js";
import { estimateInputTokens } from "./validation.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNumber(obj: Record<string, unknown> | undefined, key: string, fallback: number): number {
  if (!obj || !Object.prototype.hasOwnProperty.call(obj, key)) {
    return fallback;
  }
  const value = obj[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function resolveEndpoint(model: ModelProfile): string {
  const endpoint = model.endpoint ?? DEFAULT_PROVIDER_ENDPOINTS.get(model.provider);
  if (!endpoint) {
    throw new ProviderHttpError(`Model "${model.id}" is missing an endpoint URL`, false);
  }
  return endpoint;
}

function buildAuthHeaders(
  model: ModelProfile,
  authHeader: string,
  authPrefix: string,
): Record<string, string> {
  // Null prototype: an own "__proto__" header must not replace the prototype, or later
  // reads such as headers["anthropic-version"] could pick up inherited values (FM-014).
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

function buildOpenAiMessages(request: ExecutionRequest): unknown[] {
  const messages: unknown[] = [];
  if (request.systemPrompt) {
    messages.push({ role: "system", content: request.systemPrompt });
  }
  if (request.images && request.images.length > 0) {
    const parts: unknown[] = [{ type: "text", text: request.prompt }];
    for (const img of request.images) {
      parts.push({
        type: "image_url",
        image_url: { url: `data:${img.mimeType};base64,${img.base64Data}` },
      });
    }
    messages.push({ role: "user", content: parts });
  } else {
    messages.push({ role: "user", content: request.prompt });
  }
  return messages;
}

function extractOpenAiContent(firstChoice: unknown): string {
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    return "";
  }
  return typeof firstChoice.message.content === "string" ? firstChoice.message.content : "";
}

function parseOpenAiResponse(
  model: ModelProfile,
  request: ExecutionRequest,
  res: { readonly data: unknown; readonly latencyMs: number; readonly status: number },
): ProviderResponse {
  if (!isRecord(res.data) || !Array.isArray(res.data.choices) || res.data.choices.length === 0) {
    throw new ProviderHttpError("OpenAI-compatible response missing choices array", false, res.status);
  }
  const content = extractOpenAiContent(res.data.choices[0]);
  const usage = isRecord(res.data.usage) ? res.data.usage : undefined;
  const inputTokens = readNumber(usage, "prompt_tokens", estimateInputTokens(request.signals));
  const outputTokens = readNumber(usage, "completion_tokens", Math.ceil(content.length / 4));
  return { content, modelId: model.id, provider: model.provider, inputTokens, outputTokens, latencyMs: res.latencyMs, rawStatus: res.status };
}

function createOpenAiAdapter(kind: "openai-compatible" | "xai"): ProviderAdapter {
  return {
    kind,
    async invoke(model, request, options): Promise<ProviderResponse> {
      const body: Record<string, unknown> = {
        model: model.modelId,
        messages: buildOpenAiMessages(request),
      };
      if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.responseFormat === "json") body.response_format = { type: "json_object" };

      const res = await postJsonBounded({
        url: resolveEndpoint(model),
        headers: buildAuthHeaders(model, "authorization", "Bearer "),
        body,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
        fetchImpl: options.fetchImpl,
      });
      return parseOpenAiResponse(model, request, res);
    },
  };
}

function parseAnthropicResponse(
  model: ModelProfile,
  request: ExecutionRequest,
  res: { readonly data: unknown; readonly latencyMs: number; readonly status: number },
): ProviderResponse {
  if (!isRecord(res.data) || !Array.isArray(res.data.content)) {
    throw new ProviderHttpError("Anthropic response missing content array", false, res.status);
  }
  const firstBlock = res.data.content[0];
  const content = isRecord(firstBlock) && typeof firstBlock.text === "string" ? firstBlock.text : "";
  const usage = isRecord(res.data.usage) ? res.data.usage : undefined;
  return {
    content,
    modelId: model.id,
    provider: model.provider,
    inputTokens: readNumber(usage, "input_tokens", estimateInputTokens(request.signals)),
    outputTokens: readNumber(usage, "output_tokens", Math.ceil(content.length / 4)),
    latencyMs: res.latencyMs,
    rawStatus: res.status,
  };
}

function createAnthropicAdapter(): ProviderAdapter {
  return {
    kind: "anthropic",
    async invoke(model, request, options): Promise<ProviderResponse> {
      const headers = buildAuthHeaders(model, "x-api-key", "");
      headers["anthropic-version"] = headers["anthropic-version"] ?? "2023-06-01";
      const body: Record<string, unknown> = {
        model: model.modelId,
        max_tokens: request.maxTokens ?? 1024,
        messages: [{ role: "user", content: request.prompt }],
      };
      if (request.systemPrompt) body.system = request.systemPrompt;
      if (request.temperature !== undefined) body.temperature = request.temperature;

      const res = await postJsonBounded({
        url: resolveEndpoint(model),
        headers,
        body,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
        fetchImpl: options.fetchImpl,
      });
      return parseAnthropicResponse(model, request, res);
    },
  };
}

function extractFirstGeminiPartText(firstCandidate: unknown): string {
  if (!isRecord(firstCandidate) || !isRecord(firstCandidate.content)) return "";
  const parts = firstCandidate.content.parts;
  if (!Array.isArray(parts) || parts.length === 0) return "";
  const firstPart = parts[0];
  return isRecord(firstPart) && typeof firstPart.text === "string" ? firstPart.text : "";
}

function extractGeminiText(data: unknown, status: number): string {
  if (!isRecord(data) || !Array.isArray(data.candidates) || data.candidates.length === 0) {
    throw new ProviderHttpError("Gemini response missing candidates array", false, status);
  }
  return extractFirstGeminiPartText(data.candidates[0]);
}

function createGeminiAdapter(): ProviderAdapter {
  return {
    kind: "gemini",
    async invoke(model, request, options): Promise<ProviderResponse> {
      const base = resolveEndpoint(model).replace(/\/+$/, "");
      const url = base.endsWith(":generateContent")
        ? base
        : `${base}/${encodeURIComponent(model.modelId)}:generateContent`;
      const headers = buildAuthHeaders(model, "x-goog-api-key", "");
      const body: Record<string, unknown> = {
        contents: [{ role: "user", parts: [{ text: request.prompt }] }],
      };
      if (request.systemPrompt) {
        body.systemInstruction = { parts: [{ text: request.systemPrompt }] };
      }

      const res = await postJsonBounded({
        url,
        headers,
        body,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
        fetchImpl: options.fetchImpl,
      });
      const content = extractGeminiText(res.data, res.status);
      const usage = isRecord(res.data) && isRecord(res.data.usageMetadata) ? res.data.usageMetadata : undefined;
      return {
        content,
        modelId: model.id,
        provider: model.provider,
        inputTokens: readNumber(usage, "promptTokenCount", estimateInputTokens(request.signals)),
        outputTokens: readNumber(usage, "candidatesTokenCount", Math.ceil(content.length / 4)),
        latencyMs: res.latencyMs,
        rawStatus: res.status,
      };
    },
  };
}

function createOllamaAdapter(): ProviderAdapter {
  return {
    kind: "ollama",
    async invoke(model, request, options): Promise<ProviderResponse> {
      const messages: unknown[] = [];
      if (request.systemPrompt) messages.push({ role: "system", content: request.systemPrompt });
      messages.push({ role: "user", content: request.prompt });

      const res = await postJsonBounded({
        url: resolveEndpoint(model),
        headers: buildAuthHeaders(model, "authorization", "Bearer "),
        body: { model: model.modelId, messages, stream: false },
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
        fetchImpl: options.fetchImpl,
      });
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
    },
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
    ["openai-compatible", createOpenAiAdapter("openai-compatible")],
    ["xai", createOpenAiAdapter("xai")],
    ["anthropic", createAnthropicAdapter()],
    ["gemini", createGeminiAdapter()],
    ["ollama", createOllamaAdapter()],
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
