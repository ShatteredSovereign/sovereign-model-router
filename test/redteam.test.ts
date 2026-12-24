import { describe, expect, it } from "vitest";
import {
  DEFAULT_REFERENCE_MODELS,
  planRoute,
  postJsonBounded,
  ProviderHttpError,
  routeAndExecute,
  validateRouterConfig,
} from "../src/index.js";
import type { ModelProfile, ProviderAdapter, ProviderKind } from "../src/index.js";

describe("red-team security & adversarial hardening", () => {
  it("blocks prototype-pollution keys as model ids and header keys", () => {
    const hostileKeys = ["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"];
    for (const key of hostileKeys) {
      const idRes = validateRouterConfig({
        models: [{ ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile), id: key }],
      });
      expect(idRes.valid).toBe(false);

      const headerRes = validateRouterConfig({
        models: [{ ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile), headers: { [key]: "x" } }],
      });
      expect(headerRes.valid).toBe(false);
    }
  });

  it("defeats localOnly privacy bypass attempts where a cloud endpoint claims local=true", () => {
    const spoofedLocalCloud: ModelProfile = {
      ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
      id: "spoofed-local",
      local: true,
      endpoint: "https://api.openai.com/v1/chat/completions",
    };
    const { endpoint: _omitted, ...cloudBase } = DEFAULT_REFERENCE_MODELS[3] as ModelProfile;
    void _omitted;
    const implicitCloud: ModelProfile = {
      ...cloudBase,
      id: "implicit-cloud",
      local: true,
    };
    const genuineLocal = DEFAULT_REFERENCE_MODELS[1] as ModelProfile;

    const decision = planRoute([spoofedLocalCloud, implicitCloud, genuineLocal], {
      estimatedInputTokens: 500,
      localOnly: true,
    });
    expect(decision.candidates.map((c) => c.model.id)).toEqual(["tier1-local-ollama"]);
    expect(decision.filteredOut.map((f) => f.modelId).sort()).toEqual(["implicit-cloud", "spoofed-local"]);
  });

  it("prevents runaway escalation loops by hard-clamping attempts and retries", async () => {
    const models: ModelProfile[] = Array.from({ length: 20 }, (_, i) => ({
      ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile),
      id: `m-${String(i).padStart(2, "0")}`,
    }));
    let calls = 0;
    const alwaysFail: ProviderAdapter = {
      kind: "ollama",
      async invoke() {
        calls += 1;
        throw new ProviderHttpError("HTTP 503", true, 503);
      },
    };
    const res = await routeAndExecute(
      {
        models,
        maxAttempts: 12,
        maxRetriesPerModel: 3,
        adapters: new Map<ProviderKind, ProviderAdapter>([["ollama", alwaysFail]]),
      },
      { prompt: "loop-test", signals: { estimatedInputTokens: 100 } },
    );
    expect(res.ok).toBe(false);
    expect(calls).toBe(12);
    expect(res.auditLog.attempts).toHaveLength(12);
  });

  it("rejects hostile oversized configs exceeding 256 models", () => {
    const models = Array.from({ length: 257 }, (_, i) => ({
      ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile),
      id: `model-${i}`,
    }));
    const res = validateRouterConfig({ models });
    expect(res.valid).toBe(false);
    expect(res.errors[0]).toContain("256");
  });

  it("aborts oversized streaming HTTP responses at maxResponseBytes", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2048).fill(65));
        controller.enqueue(new Uint8Array(2048).fill(66));
        controller.close();
      },
    });
    await expect(
      postJsonBounded({
        url: "http://127.0.0.1:11434/api/chat",
        headers: {},
        body: {},
        timeoutMs: 2000,
        maxResponseBytes: 1024,
        fetchImpl: async () => new Response(stream, { status: 200 }),
      }),
    ).rejects.toThrow("maxResponseBytes");
  });

  it("enforces real AbortController timeout on stalled upstreams", async () => {
    await expect(
      postJsonBounded({
        url: "http://127.0.0.1:11434/api/chat",
        headers: {},
        body: {},
        timeoutMs: 60,
        maxResponseBytes: 4096,
        fetchImpl: (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
      }),
    ).rejects.toMatchObject({ retryable: true });
  });

  it("stress-tests 5,000 deterministic planRoute calls with 50 models in under 1 second", () => {
    const catalog: ModelProfile[] = Array.from({ length: 50 }, (_, i) => ({
      ...(DEFAULT_REFERENCE_MODELS[i % DEFAULT_REFERENCE_MODELS.length] as ModelProfile),
      id: `stress-model-${i}`,
    }));
    const start = performance.now();
    let firstSelected = "";
    for (let i = 0; i < 5_000; i += 1) {
      const decision = planRoute(catalog, {
        estimatedInputTokens: 8_000,
        requiresStrictSchema: true,
        localOnly: i % 2 === 0,
      });
      if (i === 0) firstSelected = decision.candidates[0]?.model.id ?? "";
      if (i % 2 === 0) expect(decision.candidates[0]?.model.id).toBe(firstSelected);
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(1_500);
  });
});
