/**
 * OpenAI-compatible chat-completions adapter used by OpenAI, xAI, OpenRouter,
 * generic OpenAI-compatible endpoints, and the custom endpoint adapter.
 *
 * @packageDocumentation
 */
import { postJsonBounded, ProviderHttpError } from "./httpClient.js";
import { assertProviderApiKey, buildAuthHeaders } from "./providerAuth.js";
import { resolveModelTimeoutMs, resolveSafeProviderUrl } from "./providerEndpoint.js";
import {
  extractOpenAiContent,
  extractOpenAiUsageExtras,
  isRecord,
  readNumber,
} from "./providerUsage.js";
import type {
  AdapterInvokeOptions,
  ExecutionRequest,
  ModelProfile,
  ProviderAdapter,
  ProviderResponse,
} from "./types.js";
import { estimateInputTokens } from "./validation.js";

function buildOpenAiMessages(request: ExecutionRequest): unknown[] {
  const messages: unknown[] = [];
  if (request.systemPrompt) {
    messages.push({ role: "system", content: request.systemPrompt });
  }
  if (request.images && request.images.length > 0) {
    messages.push({ role: "user", content: buildVisionParts(request) });
  } else {
    messages.push({ role: "user", content: request.prompt });
  }
  return messages;
}

function buildVisionParts(request: ExecutionRequest): unknown[] {
  const parts: unknown[] = [{ type: "text", text: request.prompt }];
  for (const img of request.images ?? []) {
    parts.push({
      type: "image_url",
      image_url: { url: `data:${img.mimeType};base64,${img.base64Data}` },
    });
  }
  return parts;
}

function buildOpenAiBody(model: ModelProfile, request: ExecutionRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: model.modelId,
    messages: buildOpenAiMessages(request),
  };
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.responseFormat === "json") body.response_format = { type: "json_object" };
  return body;
}

/** Normalizes an OpenAI-compatible JSON payload into a ProviderResponse. */
export function parseOpenAiResponse(
  model: ModelProfile,
  request: ExecutionRequest,
  res: { readonly data: unknown; readonly latencyMs: number; readonly status: number },
): ProviderResponse {
  if (!isRecord(res.data) || !Array.isArray(res.data.choices) || res.data.choices.length === 0) {
    throw new ProviderHttpError("OpenAI-compatible response missing choices array", false, res.status);
  }
  const content = extractOpenAiContent(res.data.choices[0]);
  const usage = isRecord(res.data.usage) ? res.data.usage : undefined;
  const extras = extractOpenAiUsageExtras(usage);
  return {
    content,
    modelId: model.id,
    provider: model.provider,
    inputTokens: readNumber(usage, "prompt_tokens", estimateInputTokens(request.signals)),
    outputTokens: readNumber(usage, "completion_tokens", Math.ceil(content.length / 4)),
    ...extras,
    latencyMs: res.latencyMs,
    rawStatus: res.status,
  };
}

/** Invokes an OpenAI-compatible chat-completions endpoint after auth and SSRF checks. */
export async function invokeOpenAiCompatible(
  model: ModelProfile,
  request: ExecutionRequest,
  options: AdapterInvokeOptions,
): Promise<ProviderResponse> {
  assertProviderApiKey(model);
  const url = await resolveSafeProviderUrl(model, options);
  const res = await postJsonBounded({
    url,
    headers: buildAuthHeaders(model, "authorization", "Bearer "),
    body: buildOpenAiBody(model, request),
    timeoutMs: resolveModelTimeoutMs(model, options),
    maxResponseBytes: options.maxResponseBytes,
    fetchImpl: options.fetchImpl,
  });
  return parseOpenAiResponse(model, request, res);
}

/** Creates an OpenAI-family adapter for the given provider kind. */
export function createOpenAiAdapter(
  kind: "openai" | "openai-compatible" | "openrouter" | "xai" | "custom",
): ProviderAdapter {
  return {
    kind,
    invoke: (model, request, options) => invokeOpenAiCompatible(model, request, options),
  };
}
