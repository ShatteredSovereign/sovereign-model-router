/**
 * Normalized token, cached-token, and provider-reported cost extraction helpers
 * for built-in LLM provider adapters.
 *
 * @packageDocumentation
 */
import { ProviderHttpError } from "./httpClient.js";
import type { ProviderResponse } from "./types.js";

/** Narrowing guard for non-null plain record objects. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a finite numeric property from an unknown object with an explicit fallback. */
export function readNumber(obj: unknown, key: string, fallback: number): number {
  if (!isRecord(obj) || !Object.prototype.hasOwnProperty.call(obj, key)) {
    return fallback;
  }
  const value = obj[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Reads an optional finite non-negative numeric property from an unknown object. */
export function readOptionalNonNegNumber(obj: unknown, key: string): number | undefined {
  if (!isRecord(obj) || !Object.prototype.hasOwnProperty.call(obj, key)) {
    return undefined;
  }
  const value = obj[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Extracts optional cached input tokens and exact provider-reported USD cost from OpenAI/OpenRouter/xAI usage. */
export function extractOpenAiUsageExtras(
  usage: unknown,
): Partial<Pick<ProviderResponse, "cachedInputTokens" | "providerReportedCostUsd">> {
  const details = isRecord(usage) ? usage.prompt_tokens_details : undefined;
  const cached = readOptionalNonNegNumber(details, "cached_tokens");
  const cost = readOptionalNonNegNumber(usage, "cost");
  const extras: { cachedInputTokens?: number; providerReportedCostUsd?: number } = {};
  if (cached !== undefined) extras.cachedInputTokens = cached;
  if (cost !== undefined) extras.providerReportedCostUsd = cost;
  return extras;
}

/** Extracts text content from the first OpenAI-compatible choice. */
export function extractOpenAiContent(firstChoice: unknown): string {
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    return "";
  }
  return typeof firstChoice.message.content === "string" ? firstChoice.message.content : "";
}

function extractFirstGeminiPart(first: unknown): string {
  if (!isRecord(first) || !isRecord(first.content) || !Array.isArray(first.content.parts)) {
    return "";
  }
  const part = first.content.parts[0];
  return isRecord(part) && typeof part.text === "string" ? part.text : "";
}

/** Extracts text content from the first Gemini candidate part. */
export function extractGeminiText(data: unknown, status: number): string {
  if (!isRecord(data) || !Array.isArray(data.candidates) || data.candidates.length === 0) {
    throw new ProviderHttpError("Gemini response missing candidates array", false, status);
  }
  return extractFirstGeminiPart(data.candidates[0]);
}
