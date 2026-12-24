/**
 * Bounded native fetch wrapper with explicit AbortController timeouts
 * and streaming response byte limits.
 *
 * @packageDocumentation
 */
import { TRANSIENT_HTTP_STATUSES } from "./constants.js";

/** Structured error thrown by provider HTTP calls with retryability metadata. */
export class ProviderHttpError extends Error {
  /** Upstream HTTP status code when available. */
  public readonly status: number | undefined;
  /** True when the failure is transient (timeout, network, 429, 5xx). */
  public readonly retryable: boolean;

  /** Creates a ProviderHttpError with explicit retryability. */
  public constructor(message: string, retryable: boolean, status?: number) {
    super(message);
    this.name = "ProviderHttpError";
    this.retryable = retryable;
    this.status = status;
  }
}

/** Options for {@link postJsonBounded}. */
export interface PostJsonOptions {
  /** Target URL. */
  readonly url: string;
  /** HTTP request headers. */
  readonly headers: Readonly<Record<string, string>>;
  /** JSON-serializable request body. */
  readonly body: unknown;
  /** Timeout in milliseconds enforced via AbortController. */
  readonly timeoutMs: number;
  /** Hard upper bound on response body bytes. */
  readonly maxResponseBytes: number;
  /** Fetch implementation. */
  readonly fetchImpl: typeof fetch;
}

/** Parsed response from {@link postJsonBounded}. */
export interface BoundedJsonResponse {
  /** HTTP status code. */
  readonly status: number;
  /** Parsed JSON body. */
  readonly data: unknown;
  /** Measured latency in milliseconds. */
  readonly latencyMs: number;
}

async function readStreamChunks(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
  status: number,
): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new ProviderHttpError(`Response exceeded maxResponseBytes (${maxBytes})`, false, status);
    }
    chunks.push(value);
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new ProviderHttpError(`Response exceeded maxResponseBytes (${maxBytes})`, false, response.status);
    }
    return text;
  }
  const reader = response.body.getReader();
  try {
    const chunks = await readStreamChunks(reader, maxBytes, response.status);
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    reader.releaseLock();
  }
}

function normalizeFetchFailure(err: unknown, timeoutMs: number): ProviderHttpError {
  if (err instanceof ProviderHttpError) {
    return err;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return new ProviderHttpError(`Request timed out after ${timeoutMs}ms`, true);
  }
  const detail = err instanceof Error ? err.message : String(err);
  return new ProviderHttpError(`Network error: ${detail}`, true);
}

/**
 * Sends an HTTP POST with JSON payload, explicit AbortController timeout,
 * and strict upper bound on response body bytes.
 */
export async function postJsonBounded(options: PostJsonOptions): Promise<BoundedJsonResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  const start = performance.now();

  try {
    const response = await options.fetchImpl(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...options.headers },
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });
    const rawText = await readBoundedText(response, options.maxResponseBytes);
    const latencyMs = Math.max(0, Math.round(performance.now() - start));

    if (!response.ok) {
      const retryable = TRANSIENT_HTTP_STATUSES.has(response.status);
      const snippet = rawText.slice(0, 200).replace(/s+/g, " ").trim();
      throw new ProviderHttpError(
        `Upstream HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`,
        retryable,
        response.status,
      );
    }

    let data: unknown;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new ProviderHttpError("Upstream returned invalid JSON response", false, response.status);
    }
    return { status: response.status, data, latencyMs };
  } catch (err) {
    throw normalizeFetchFailure(err, options.timeoutMs);
  } finally {
    clearTimeout(timer);
  }
}
