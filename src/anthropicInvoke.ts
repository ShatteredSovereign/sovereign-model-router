/**
 * Anthropic Messages API adapter with BYOK `x-api-key` authentication.
 *
 * @packageDocumentation
 */
import { postJsonBounded, ProviderHttpError } from "./httpClient.js";
import { assertProviderApiKey, buildAuthHeaders } from "./providerAuth.js";
import { resolveModelTimeoutMs, resolveSafeProviderUrl } from "./providerEndpoint.js";
import { isRecord, readNumber, readOptionalNonNegNumber } from "./providerUsage.js";
import type {
  ExecutionRequest,
  ModelProfile,
  ProviderAdapter,
  ProviderResponse,
} from "./types.js";
import { estimateInputTokens } from "./validation.js";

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
  const cachedInputTokens = readOptionalNonNegNumber(usage, "cache_read_input_tokens");
  return {
    content,
    modelId: model.id,
    provider: model.provider,
    inputTokens: readNumber(usage, "input_tokens", estimateInputTokens(request.signals)),
    outputTokens: readNumber(usage, "output_tokens", Math.ceil(content.length / 4)),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    latencyMs: res.latencyMs,
    rawStatus: res.status,
  };
}

function buildAnthropicBody(model: ModelProfile, request: ExecutionRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: model.modelId,
    max_tokens: request.maxTokens ?? 1024,
    messages: [{ role: "user", content: request.prompt }],
  };
  if (request.systemPrompt) body.system = request.systemPrompt;
  if (request.temperature !== undefined) body.temperature = request.temperature;
  return body;
}

/** Creates the built-in Anthropic adapter. */
export function createAnthropicAdapter(): ProviderAdapter {
  return {
    kind: "anthropic",
    async invoke(model, request, options): Promise<ProviderResponse> {
      assertProviderApiKey(model);
      const headers = buildAuthHeaders(model, "x-api-key", "");
      headers["anthropic-version"] = headers["anthropic-version"] ?? "2023-06-01";
      const res = await postJsonBounded({
        url: await resolveSafeProviderUrl(model, options),
        headers,
        body: buildAnthropicBody(model, request),
        timeoutMs: resolveModelTimeoutMs(model, options),
        maxResponseBytes: options.maxResponseBytes,
        fetchImpl: options.fetchImpl,
      });
      return parseAnthropicResponse(model, request, res);
    },
  };
}
