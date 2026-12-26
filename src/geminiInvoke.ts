/**
 * Google Gemini generateContent adapter. The API key is sent only as
 * `x-goog-api-key` and is never placed in the request URL.
 *
 * @packageDocumentation
 */
import { postJsonBounded } from "./httpClient.js";
import { assertProviderApiKey, buildAuthHeaders } from "./providerAuth.js";
import { resolveModelTimeoutMs, resolveSafeProviderUrl } from "./providerEndpoint.js";
import { extractGeminiText, isRecord, readNumber, readOptionalNonNegNumber } from "./providerUsage.js";
import type {
  ExecutionRequest,
  ModelProfile,
  ProviderAdapter,
  ProviderResponse,
} from "./types.js";
import { estimateInputTokens } from "./validation.js";

function buildGeminiBody(request: ExecutionRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: request.prompt }] }],
  };
  if (request.systemPrompt) {
    body.systemInstruction = { parts: [{ text: request.systemPrompt }] };
  }
  return body;
}

function parseGeminiResponse(
  model: ModelProfile,
  request: ExecutionRequest,
  res: { readonly data: unknown; readonly latencyMs: number; readonly status: number },
): ProviderResponse {
  const content = extractGeminiText(res.data, res.status);
  const usage = isRecord(res.data) && isRecord(res.data.usageMetadata) ? res.data.usageMetadata : undefined;
  const cachedInputTokens = readOptionalNonNegNumber(usage, "cachedContentTokenCount");
  return {
    content,
    modelId: model.id,
    provider: model.provider,
    inputTokens: readNumber(usage, "promptTokenCount", estimateInputTokens(request.signals)),
    outputTokens: readNumber(usage, "candidatesTokenCount", Math.ceil(content.length / 4)),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    latencyMs: res.latencyMs,
    rawStatus: res.status,
  };
}

/** Creates the built-in Gemini adapter. */
export function createGeminiAdapter(): ProviderAdapter {
  return {
    kind: "gemini",
    async invoke(model, request, options): Promise<ProviderResponse> {
      assertProviderApiKey(model);
      const res = await postJsonBounded({
        url: await resolveSafeProviderUrl(model, options),
        headers: buildAuthHeaders(model, "x-goog-api-key", ""),
        body: buildGeminiBody(request),
        timeoutMs: resolveModelTimeoutMs(model, options),
        maxResponseBytes: options.maxResponseBytes,
        fetchImpl: options.fetchImpl,
      });
      return parseGeminiResponse(model, request, res);
    },
  };
}
