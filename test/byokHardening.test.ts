import { describe, expect, it } from "vitest";
import {
  createBuiltInAdapters,
  DEFAULT_REFERENCE_MODELS,
  postJsonBounded,
  ProviderHttpError,
  redactText,
  resolveAdapter,
  routeAndExecute,
  validateRouterConfig,
} from "../src/index.js";
import type { AdapterInvokeOptions, ModelProfile, ProviderAdapter, ProviderKind } from "../src/index.js";

const publicLookup = async (): Promise<readonly string[]> => ["1.1.1.1"];
const SECRET = "sk-live-secret-key-ABCDEF123456";

function jsonFetch(body: unknown, status = 200): typeof fetch {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

function opts(fetchImpl: typeof fetch): AdapterInvokeOptions {
  return { timeoutMs: 2000, maxResponseBytes: 65536, fetchImpl, lookupImpl: publicLookup };
}

function cloudModel(provider: ModelProfile["provider"], extra: Partial<ModelProfile> = {}): ModelProfile {
  return {
    ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
    id: `${provider}-model`,
    provider,
    apiKey: SECRET,
    ...extra,
  };
}

function withoutApiKey(model: ModelProfile): ModelProfile {
  const { apiKey: _removed, ...rest } = model;
  void _removed;
  return rest;
}

describe("BYOK provider key handling", () => {
  it("fails closed with a clear error when OpenAI, Anthropic, xAI, or Gemini keys are missing or short", async () => {
    const builtIns = createBuiltInAdapters();
    const request = { prompt: "hi", signals: {} };
    for (const kind of ["openai", "anthropic", "xai", "gemini"] as const) {
      const adapter = resolveAdapter(kind, builtIns);
      await expect(
        adapter.invoke(withoutApiKey(cloudModel(kind)), request, opts(jsonFetch({}))),
      ).rejects.toThrow(/missing an API key/);
      await expect(
        adapter.invoke(cloudModel(kind, { apiKey: "short" }), request, opts(jsonFetch({}))),
      ).rejects.toThrow(/invalid API key/);
    }
  });

  it("maps 401/403 to a credential rejection that never includes the key", async () => {
    const adapter = resolveAdapter("openai", createBuiltInAdapters());
    await expect(
      adapter.invoke(
        cloudModel("openai"),
        { prompt: "hi", signals: {} },
        opts(jsonFetch({ error: `invalid key ${SECRET}` }, 401)),
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ProviderHttpError);
      const message = err instanceof Error ? err.message : String(err);
      expect(message).toContain("rejected the API key");
      expect(message).not.toContain(SECRET);
      return true;
    });
  });

  it("sends Gemini keys only as x-goog-api-key and never in the URL", async () => {
    const adapter = resolveAdapter("gemini", createBuiltInAdapters());
    let seenUrl = "";
    let seenHeaders: Record<string, string> | undefined;
    const fetchImpl: typeof fetch = async (url, init) => {
      seenUrl = String(url);
      seenHeaders = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "ok" }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      }), { status: 200 });
    };
    await adapter.invoke(cloudModel("gemini", { modelId: "gemini-2.5-flash" }), { prompt: "hi", signals: {} }, opts(fetchImpl));
    expect(seenUrl).not.toContain(SECRET);
    expect(seenUrl).not.toMatch(/[?&]key=/);
    expect(seenHeaders?.["x-goog-api-key"]).toBe(SECRET);
  });
});

describe("custom OpenAI-compatible endpoint adapter", () => {
  const customModel: ModelProfile = {
    ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
    id: "custom-gateway",
    provider: "custom",
    customBaseUrl: "https://llm.examplecorp.com/v1",
    apiKey: SECRET,
    headers: { "x-tenant": "acme" },
    timeoutMs: 1500,
  };

  it("posts to customBaseUrl with custom headers and configurable timeout", async () => {
    const adapter = resolveAdapter("custom", createBuiltInAdapters());
    let seenUrl = "";
    let seenHeaders: Record<string, string> | undefined;
    const fetchImpl: typeof fetch = async (url, init) => {
      seenUrl = String(url);
      seenHeaders = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({
        choices: [{ message: { content: "custom-ok" } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }), { status: 200 });
    };
    const res = await adapter.invoke(customModel, { prompt: "hi", signals: {} }, opts(fetchImpl));
    expect(res.content).toBe("custom-ok");
    expect(seenUrl).toBe("https://llm.examplecorp.com/v1/chat/completions");
    expect(seenHeaders?.["x-tenant"]).toBe("acme");
    expect(seenHeaders?.authorization).toBe(`Bearer ${SECRET}`);
  });

  it("rejects custom endpoints that target loopback, metadata, HTTP, or non-HTTP schemes", async () => {
    const adapter = resolveAdapter("custom", createBuiltInAdapters());
    const request = { prompt: "hi", signals: {} };
    await expect(
      adapter.invoke({ ...customModel, customBaseUrl: "https://127.0.0.1/v1" }, request, opts(jsonFetch({}))),
    ).rejects.toThrow(/blocked/);
    await expect(
      adapter.invoke({ ...customModel, customBaseUrl: "https://169.254.169.254/" }, request, opts(jsonFetch({}))),
    ).rejects.toThrow(/blocked/);
    await expect(
      adapter.invoke({ ...customModel, customBaseUrl: "http://llm.examplecorp.com/v1" }, request, opts(jsonFetch({}))),
    ).rejects.toThrow(/https/);
    await expect(
      adapter.invoke({ ...customModel, customBaseUrl: "file:///tmp/v1" }, request, opts(jsonFetch({}))),
    ).rejects.toThrow(ProviderHttpError);
  });

  it("allows contracted self-hosted endpoints only with explicit opt-in flags", async () => {
    const adapter = resolveAdapter("custom", createBuiltInAdapters());
    const localModel: ModelProfile = {
      ...customModel,
      customBaseUrl: "http://127.0.0.1:8000/v1",
      allowPrivateNetwork: true,
      allowInsecureHttp: true,
    };
    const { apiKey: _localKey, ...localWithoutKey } = localModel;
    void _localKey;
    const res = await adapter.invoke(
      localWithoutKey,
      { prompt: "hi", signals: {} },
      opts(jsonFetch({ choices: [{ message: { content: "local-ok" } }] })),
    );
    expect(res.content).toBe("local-ok");
  });

  it("validates custom provider config requires a base URL and TLS/SSRF flags", () => {
    const { customBaseUrl: _base, endpoint: _endpoint, ...noBase } = customModel;
    void _base;
    void _endpoint;
    expect(validateRouterConfig({
      models: [noBase],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...customModel, customBaseUrl: "http://llm.examplecorp.com/v1" }],
    }).valid).toBe(false);
    expect(validateRouterConfig({ models: [customModel] }).valid).toBe(true);
  });
});

describe("deterministic failover, retry, timeout, and redaction", () => {
  it("retries a timeout then fails over to the next provider without leaking keys", async () => {
    let primaryCalls = 0;
    const timeoutAdapter: ProviderAdapter = {
      kind: "openai",
      async invoke() {
        primaryCalls += 1;
        throw new ProviderHttpError(`Request timed out after 50ms key=${SECRET}`, true);
      },
    };
    const fallback: ProviderAdapter = {
      kind: "anthropic",
      async invoke(model) {
        return {
          content: "fallback-ok",
          modelId: model.id,
          provider: model.provider,
          inputTokens: 4,
          outputTokens: 2,
          latencyMs: 5,
        };
      },
    };
    const models: ModelProfile[] = [
      { ...cloudModel("openai"), id: "primary-openai", tier: 1, inputCostPer1kUsd: 0.0001, outputCostPer1kUsd: 0.0001 },
      { ...cloudModel("anthropic"), id: "fallback-anthropic", tier: 2 },
    ];
    const res = await routeAndExecute(
      {
        models,
        maxRetriesPerModel: 1,
        adapters: new Map<ProviderKind, ProviderAdapter>([
          ["openai", timeoutAdapter],
          ["anthropic", fallback],
        ]),
      },
      { prompt: "hello", signals: { estimatedInputTokens: 20 } },
    );
    expect(res.ok).toBe(true);
    expect(primaryCalls).toBe(2);
    expect(res.auditLog.selectedModelId).toBe("fallback-anthropic");
    const serialized = JSON.stringify(res.auditLog);
    expect(serialized).not.toContain(SECRET);
    expect(res.auditLog.attempts[0]?.error).not.toContain(SECRET);
    expect(res.auditLog.decision.candidates[0]?.model.apiKey).toBeUndefined();
  });

  it("redacts bearer tokens, x-api-key values, and query api_key from HTTP errors", async () => {
    await expect(
      postJsonBounded({
        url: "https://llm.example.com/v1?api_key=" + SECRET,
        headers: { authorization: `Bearer ${SECRET}`, "x-api-key": SECRET },
        body: {},
        timeoutMs: 1000,
        maxResponseBytes: 4096,
        fetchImpl: async () => new Response(`upstream echoed ${SECRET} and Bearer ${SECRET}`, { status: 500 }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).not.toContain(SECRET);
      return true;
    });

    expect(redactText(`x-api-key: ${SECRET}`)).not.toContain(SECRET);
    expect(redactText(`https://x.test/v1?api_key=${SECRET}`)).not.toContain(SECRET);
    expect(redactText(`Authorization: Bearer ${SECRET}`)).not.toContain(SECRET);
  });
});
