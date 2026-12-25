import { describe, expect, it } from "vitest";
import {
  createBuiltInAdapters,
  DEFAULT_REFERENCE_MODELS,
  postJsonBounded,
  ProviderHttpError,
  resolveAdapter,
} from "../src/index.js";
import type { AdapterInvokeOptions, ExecutionRequest, ModelProfile } from "../src/index.js";

function jsonFetch(body: unknown, status = 200): typeof fetch {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

const baseRequest: ExecutionRequest = {
  prompt: "Reconcile ledger",
  systemPrompt: "Return JSON",
  signals: { estimatedInputTokens: 100 },
  maxTokens: 256,
  temperature: 0,
  responseFormat: "json",
};

describe("built-in provider adapters", () => {
  const builtIns = createBuiltInAdapters();

  it("invokes openai-compatible and xai adapters including vision images", async () => {
    const adapter = resolveAdapter("openai-compatible", builtIns);
    const model: ModelProfile = {
      ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
      apiKey: "test-key",
      headers: { "x-custom": "1" },
    };
    const res = await adapter.invoke(
      model,
      {
        ...baseRequest,
        images: [{ mimeType: "image/png", base64Data: "AAAA" }],
      },
      {
        timeoutMs: 5000,
        maxResponseBytes: 65536,
        fetchImpl: jsonFetch({
          choices: [{ message: { content: '{"balanced":true}' } }],
          usage: { prompt_tokens: 120, completion_tokens: 15 },
        }),
      },
    );
    expect(res.content).toBe('{"balanced":true}');
    expect(res.inputTokens).toBe(120);
    expect(res.outputTokens).toBe(15);
  });

  it("invokes anthropic adapter", async () => {
    const adapter = resolveAdapter("anthropic", createBuiltInAdapters());
    const model: ModelProfile = {
      ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
      id: "claude",
      provider: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      apiKey: "ant-key",
    };
    const res = await adapter.invoke(model, baseRequest, {
      timeoutMs: 5000,
      maxResponseBytes: 65536,
      fetchImpl: jsonFetch({
        content: [{ type: "text", text: "ok-anthropic" }],
        usage: { input_tokens: 90, output_tokens: 12 },
      }),
    });
    expect(res.content).toBe("ok-anthropic");

    const resMinimal = await adapter.invoke(
      model,
      { prompt: "hi", signals: {} },
      {
        timeoutMs: 5000,
        maxResponseBytes: 65536,
        fetchImpl: jsonFetch({ content: [] }),
      },
    );
    expect(resMinimal.content).toBe("");
    expect(res.inputTokens).toBe(90);
  });

  it("invokes gemini adapter", async () => {
    const adapter = resolveAdapter("gemini", builtIns);
    const model: ModelProfile = {
      ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
      id: "gemini-flash",
      provider: "gemini",
      modelId: "gemini-2.5-flash",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models",
      apiKey: "gem-key",
    };
    const res = await adapter.invoke(model, baseRequest, {
      timeoutMs: 5000,
      maxResponseBytes: 65536,
      fetchImpl: jsonFetch({
        candidates: [{ content: { parts: [{ text: "ok-gemini" }] } }],
        usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 10 },
      }),
    });
    expect(res.content).toBe("ok-gemini");

    const directUrlModel: ModelProfile = {
      ...model,
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    };
    const res2 = await adapter.invoke(
      directUrlModel,
      { prompt: "hi", signals: {} },
      {
        timeoutMs: 5000,
        maxResponseBytes: 65536,
        fetchImpl: jsonFetch({ candidates: [{ content: { parts: [{}] } }] }),
      },
    );
    expect(res2.content).toBe("");
    expect(res.outputTokens).toBe(10);
  });

  it("invokes ollama adapter", async () => {
    const adapter = resolveAdapter("ollama", builtIns);
    const model = DEFAULT_REFERENCE_MODELS[1] as ModelProfile;
    const res = await adapter.invoke(model, baseRequest, {
      timeoutMs: 5000,
      maxResponseBytes: 65536,
      fetchImpl: jsonFetch({
        message: { role: "assistant", content: "ok-ollama" },
        prompt_eval_count: 55,
        eval_count: 9,
      }),
    });
    expect(res.content).toBe("ok-ollama");
    expect(res.inputTokens).toBe(55);
  });

  it("invokes deterministic Tier 0 adapter and rejects missing handler", async () => {
    const adapter = resolveAdapter("deterministic", builtIns);
    const model = DEFAULT_REFERENCE_MODELS[0] as ModelProfile;
    const ok = await adapter.invoke(model, baseRequest, {
      timeoutMs: 5000,
      maxResponseBytes: 65536,
      fetchImpl: jsonFetch({}),
      deterministicHandler: () => "parsed-locally",
    });
    expect(ok.content).toBe("parsed-locally");

    await expect(
      adapter.invoke(model, baseRequest, {
        timeoutMs: 5000,
        maxResponseBytes: 65536,
        fetchImpl: jsonFetch({}),
      }),
    ).rejects.toThrow(ProviderHttpError);
  });

  it("throws clear ProviderHttpError on malformed provider payloads and missing adapters", async () => {
    const opts: AdapterInvokeOptions = {
      timeoutMs: 5000,
      maxResponseBytes: 65536,
      fetchImpl: jsonFetch({ unexpected: true }),
    };
    await expect(resolveAdapter("openai-compatible", builtIns).invoke(DEFAULT_REFERENCE_MODELS[3] as ModelProfile, baseRequest, opts)).rejects.toThrow(ProviderHttpError);
    await expect(resolveAdapter("anthropic", builtIns).invoke({ ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile), provider: "anthropic" }, baseRequest, opts)).rejects.toThrow(ProviderHttpError);
    await expect(resolveAdapter("gemini", builtIns).invoke({ ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile), provider: "gemini" }, baseRequest, opts)).rejects.toThrow(ProviderHttpError);
    await expect(resolveAdapter("ollama", builtIns).invoke(DEFAULT_REFERENCE_MODELS[1] as ModelProfile, baseRequest, opts)).rejects.toThrow(ProviderHttpError);
    expect(() => resolveAdapter("custom", builtIns)).toThrow(ProviderHttpError);
  });
});

  it("does not let an own __proto__ header inject inherited anthropic-version (FM-014)", async () => {
    const adapter = resolveAdapter("anthropic", createBuiltInAdapters());
    let seen: Record<string, string> | undefined;
    const fetchImpl: typeof fetch = async (_url, init) => {
      seen = init?.headers as Record<string, string>;
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }),
        { status: 200 },
      );
    };
    const model: ModelProfile = {
      ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
      id: "claude",
      provider: "anthropic",
      modelId: "claude-test",
      endpoint: "https://api.anthropic.com/v1/messages",
      apiKey: "k",
      headers: JSON.parse('{"__proto__": {"anthropic-version": "evil"}}') as Record<string, string>,
    };
    await adapter.invoke(model, baseRequest, { timeoutMs: 5000, maxResponseBytes: 65536, fetchImpl });
    expect(seen?.["anthropic-version"]).toBe("2023-06-01");
    expect(seen?.["x-api-key"]).toBe("k");
  });

describe("postJsonBounded", () => {
  it("classifies 429/503 as retryable and 401/invalid-JSON as non-retryable", async () => {
    await expect(
      postJsonBounded({
        url: "http://127.0.0.1:9999/test",
        headers: {},
        body: {},
        timeoutMs: 1000,
        maxResponseBytes: 4096,
        fetchImpl: jsonFetch({ error: "rate limited" }, 429),
      }),
    ).rejects.toMatchObject({ retryable: true, status: 429 });

    await expect(
      postJsonBounded({
        url: "http://127.0.0.1:9999/test",
        headers: {},
        body: {},
        timeoutMs: 1000,
        maxResponseBytes: 4096,
        fetchImpl: jsonFetch({ error: "bad key" }, 401),
      }),
    ).rejects.toMatchObject({ retryable: false, status: 401 });

    await expect(
      postJsonBounded({
        url: "http://127.0.0.1:9999/test",
        headers: {},
        body: {},
        timeoutMs: 1000,
        maxResponseBytes: 4096,
        fetchImpl: async () => new Response("not-json", { status: 200 }),
      }),
    ).rejects.toMatchObject({ retryable: false });
  });

  it("handles bodyless Response fallback and maxResponseBytes overflow", async () => {
    const fakeSmall = new Response(JSON.stringify({ ok: true }), { status: 200 });
    Object.defineProperty(fakeSmall, "body", { value: null });
    const okRes = await postJsonBounded({
      url: "http://127.0.0.1:9999/test",
      headers: {},
      body: {},
      timeoutMs: 1000,
      maxResponseBytes: 1024,
      fetchImpl: async () => fakeSmall,
    });
    expect(okRes.status).toBe(200);

    const fakeHuge = new Response("x".repeat(2048), { status: 200 });
    Object.defineProperty(fakeHuge, "body", { value: null });
    await expect(
      postJsonBounded({
        url: "http://127.0.0.1:9999/test",
        headers: {},
        body: {},
        timeoutMs: 1000,
        maxResponseBytes: 1024,
        fetchImpl: async () => fakeHuge,
      }),
    ).rejects.toThrow("maxResponseBytes");
  });

  it("handles network errors as retryable", async () => {
    await expect(
      postJsonBounded({
        url: "http://127.0.0.1:9999/test",
        headers: {},
        body: {},
        timeoutMs: 1000,
        maxResponseBytes: 4096,
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED");
        },
      }),
    ).rejects.toMatchObject({ retryable: true });
  });
});
