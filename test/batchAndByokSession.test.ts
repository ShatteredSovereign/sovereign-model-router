import { describe, expect, it } from "vitest";
import {
  BudgetGuard,
  createBuiltInAdapters,
  createByokSession,
  exportPassThroughJson,
  MICRO_CENTS_PER_CENT,
  ProviderHttpError,
  runConcurrentBatch,
} from "../src/index.js";
import type { ModelProfile, RouterConfig } from "../src/index.js";

function makeJsonFetch(handler: (url: string, body: unknown) => { status: number; data: unknown }): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsedBody = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const out = handler(url, parsedBody);
    return new Response(JSON.stringify(out.data), {
      status: out.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("runConcurrentBatch bounded concurrency, retry, isolation, and budget halt", () => {
  it("enforces strict maxConcurrency cap and isolates per-item failures", async () => {
    const items = Array.from({ length: 12 }, (_, i) => i);
    const result = await runConcurrentBatch(
      items,
      async (item) => {
        await Promise.resolve();
        if (item === 4) {
          throw new ProviderHttpError("Bad request", false, 400);
        }
        return item * 10;
      },
      { maxConcurrency: 3, maxRetries: 2, sleep: async () => undefined },
    );

    expect(result.maxObservedConcurrency).toBeLessThanOrEqual(3);
    expect(result.maxObservedConcurrency).toBeGreaterThanOrEqual(2);
    expect(result.succeededCount).toBe(11);
    expect(result.failedCount).toBe(1);
    expect(result.haltedByBudget).toBe(false);
    const failed = result.results[4];
    expect(failed?.ok).toBe(false);
    if (failed && !failed.ok) {
      expect(failed.status).toBe(400);
      expect(failed.attempts).toBe(1);
    }
  });

  it("retries transient 429 and 503 with deterministic exponential backoff via injectable sleep", async () => {
    const delays: number[] = [];
    let calls = 0;
    const res = await runConcurrentBatch(
      ["doc-a"],
      async () => {
        calls += 1;
        if (calls === 1) throw new ProviderHttpError("Rate limited", true, 429);
        if (calls === 2) throw new ProviderHttpError("Service unavailable", true, 503);
        return "parsed-ok";
      },
      {
        maxConcurrency: 1,
        maxRetries: 3,
        baseDelayMs: 50,
        maxDelayMs: 500,
        sleep: async (ms) => {
          delays.push(ms);
        },
        getItemId: (item) => item,
      },
    );

    expect(res.succeededCount).toBe(1);
    expect(delays).toEqual([50, 100]);
    const first = res.results[0];
    expect(first?.ok).toBe(true);
    if (first?.ok) {
      expect(first.attempts).toBe(3);
      expect(first.value).toBe("parsed-ok");
    }
  });

  it("halts mid-batch immediately when BudgetGuard trips and supports AbortSignal", async () => {
    const guard = new BudgetGuard({ sessionCapCents: 2, dailyCapCents: 10 });
    const launched: number[] = [];

    const budgetRes = await runConcurrentBatch(
      [0, 1, 2, 3, 4],
      async (item) => {
        launched.push(item);
        guard.recordSpend(1 * MICRO_CENTS_PER_CENT);
        return item;
      },
      {
        maxConcurrency: 1,
        budgetGuard: guard,
        estimatedMicroCentsPerItem: 1 * MICRO_CENTS_PER_CENT,
      },
    );

    expect(launched).toEqual([0, 1]);
    expect(budgetRes.succeededCount).toBe(2);
    expect(budgetRes.skippedByBudgetCount).toBe(3);
    expect(budgetRes.haltedByBudget).toBe(true);

    const controller = new AbortController();
    const abortRes = await runConcurrentBatch(
      [0, 1, 2, 3],
      async (item) => {
        if (item === 0) controller.abort();
        return item;
      },
      { maxConcurrency: 1, signal: controller.signal },
    );
    expect(abortRes.aborted).toBe(true);
    expect(abortRes.succeededCount).toBe(1);
    expect(abortRes.abortedCount).toBe(3);
  });


  it("covers onItemComplete, worker-thrown BudgetExceededError, non-Error throws, defaultSleep(0), and failed session execution", async () => {
    const completed: string[] = [];
    const guard = new BudgetGuard({ sessionCapCents: 1, dailyCapCents: 10 });
    let retryOnce = 0;

    const res = await runConcurrentBatch(
      ["ok-item", "string-err", "budget-trip", "never-runs"],
      async (item) => {
        if (item === "ok-item" && retryOnce === 0) {
          retryOnce += 1;
          throw new ProviderHttpError("transient", true, 502);
        }
        if (item === "string-err") {
          throw "plain-string-error";
        }
        if (item === "budget-trip") {
          guard.recordSpend(1 * MICRO_CENTS_PER_CENT);
          guard.checkBeforeCall(1 * MICRO_CENTS_PER_CENT);
        }
        return item;
      },
      {
        maxConcurrency: 1,
        maxRetries: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        getItemId: (item) => item,
        onItemComplete: (o) => completed.push(o.itemId),
      },
    );

    expect(completed).toEqual(["ok-item", "string-err", "budget-trip", "never-runs"]);
    expect(res.succeededCount).toBe(1);
    expect(res.failedCount).toBe(1);
    expect(res.skippedByBudgetCount).toBe(2);
    expect(res.haltedByBudget).toBe(true);

    // Exercise failed execution path in ByokSession (empty models -> no candidates -> ok: false)
    const emptySession = createByokSession({ routerConfig: { models: [] } });
    const failedExec = await emptySession.execute({ intent: "support-chat", prompt: "hello" });
    expect(failedExec.executeResult.ok).toBe(false);
    expect(failedExec.cost).toBeNull();
    expect(failedExec.ledgerEntry).toBeNull();
  });

  it("rejects invalid concurrency, retry, and delay options", async () => {
    await expect(runConcurrentBatch([1], async (x) => x, { maxConcurrency: 0 })).rejects.toThrow(RangeError);
    await expect(runConcurrentBatch([1], async (x) => x, { maxConcurrency: 65 })).rejects.toThrow(RangeError);
    await expect(runConcurrentBatch([1], async (x) => x, { maxConcurrency: 1.5 })).rejects.toThrow(RangeError);
    await expect(runConcurrentBatch([1], async (x) => x, { maxRetries: -1 })).rejects.toThrow(RangeError);
    await expect(runConcurrentBatch([1], async (x) => x, { baseDelayMs: Number.NaN })).rejects.toThrow(RangeError);
  });
});

describe("createByokSession end-to-end across providers, cached tokens, and cost ledger", () => {
  it("registers all 6 BYOK provider adapters (openai, openrouter, anthropic, gemini, xai, ollama)", () => {
    const builtIns = createBuiltInAdapters();
    for (const kind of ["openai", "openrouter", "anthropic", "gemini", "xai", "ollama"] as const) {
      expect(builtIns.has(kind)).toBe(true);
    }
  });


  it("extracts cached tokens for Anthropic and Gemini and handles empty candidate/choice shapes", async () => {
    const builtIns = createBuiltInAdapters();
    const anthropic = builtIns.get("anthropic");
    const gemini = builtIns.get("gemini");
    const openai = builtIns.get("openai");
    if (!anthropic || !gemini || !openai) throw new Error("Missing built-in adapters");

    const anthropicRes = await anthropic.invoke(
      {
        id: "anth", name: "Anth", provider: "anthropic", tier: 2, local: false,
        modelId: "claude-sonnet-4-5", capabilities: ["text"], maxContextTokens: 100_000,
        inputCostPer1kUsd: 0.003, outputCostPer1kUsd: 0.015, estimatedLatencyMs: 500,
        apiKey: "anthropic-test-key",
      },
      { prompt: "hi", signals: {} },
      {
        timeoutMs: 1000, maxResponseBytes: 65536,
        lookupImpl: async () => ["1.1.1.1"],
        fetchImpl: makeJsonFetch(() => ({
          status: 200,
          data: { content: [{ text: "ok" }], usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 40 } },
        })),
      },
    );
    expect(anthropicRes.cachedInputTokens).toBe(40);

    const geminiRes = await gemini.invoke(
      {
        id: "gem", name: "Gem", provider: "gemini", tier: 1, local: false,
        modelId: "gemini-2.5-flash", capabilities: ["text"], maxContextTokens: 100_000,
        inputCostPer1kUsd: 0.00015, outputCostPer1kUsd: 0.0006, estimatedLatencyMs: 300,
        apiKey: "gemini-test-key",
      },
      { prompt: "hi", signals: {} },
      {
        timeoutMs: 1000, maxResponseBytes: 65536,
        lookupImpl: async () => ["1.1.1.1"],
        fetchImpl: makeJsonFetch(() => ({
          status: 200,
          data: { candidates: [{}], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, cachedContentTokenCount: 12 } },
        })),
      },
    );
    expect(geminiRes.content).toBe("");
    expect(geminiRes.cachedInputTokens).toBe(12);

    const openaiEmpty = await openai.invoke(
      {
        id: "oa", name: "OA", provider: "openai", tier: 1, local: false,
        modelId: "gpt-4.1-nano", capabilities: ["text"], maxContextTokens: 100_000,
        inputCostPer1kUsd: 0.0001, outputCostPer1kUsd: 0.0004, estimatedLatencyMs: 300,
        apiKey: "openai-test-key",
      },
      { prompt: "hi", signals: {} },
      {
        timeoutMs: 1000, maxResponseBytes: 65536,
        lookupImpl: async () => ["1.1.1.1"],
        fetchImpl: makeJsonFetch(() => ({ status: 200, data: { choices: [{}] } })),
      },
    );
    expect(openaiEmpty.content).toBe("");
  });

  it("executes support-chat vs openrouter extraction, records provider-reported vs estimated costs, and halts batch on budget cap", async () => {
    const models: readonly ModelProfile[] = [
      {
        id: "openai-fast",
        name: "OpenAI Nano",
        provider: "openai",
        tier: 1,
        local: false,
        modelId: "gpt-4.1-nano",
        capabilities: ["text", "json-schema"],
        maxContextTokens: 128_000,
        inputCostPer1kUsd: 0.0001,
        outputCostPer1kUsd: 0.0004,
        estimatedLatencyMs: 300,
        apiKey: "synthetic-key-openai",
      },
      {
        id: "openrouter-balanced",
        name: "OpenRouter Balanced",
        provider: "openrouter",
        tier: 2,
        local: false,
        modelId: "openai/gpt-4.1-mini",
        capabilities: ["text", "json-schema", "math-accounting"],
        maxContextTokens: 128_000,
        inputCostPer1kUsd: 0.0004,
        outputCostPer1kUsd: 0.0016,
        estimatedLatencyMs: 700,
        apiKey: "synthetic-key-or",
      },
    ];
    const routerConfig: RouterConfig = { models };
    const fetchImpl = makeJsonFetch((url) => {
      if (url.includes("openrouter.ai")) {
        return {
          status: 200,
          data: {
            choices: [{ message: { content: '{"total":4200}' } }],
            usage: {
              prompt_tokens: 2000,
              completion_tokens: 400,
              prompt_tokens_details: { cached_tokens: 500 },
              cost: 0.04,
            },
          },
        };
      }
      return {
        status: 200,
        data: {
          choices: [{ message: { content: "Here is how to reconcile a bank feed." } }],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 200,
            prompt_tokens_details: { cached_tokens: 100 },
          },
        },
      };
    });

    const session = createByokSession({
      routerConfig,
      budgetConfig: { sessionCapCents: 6, dailyCapCents: 50 },
      now: () => Date.parse("2026-12-25T20:00:00.000Z"),
    });

    const chatOut = await session.execute(
      { intent: "support-chat", prompt: "How do I import a CSV?", clientId: "client-a", engagementId: "support" },
      { fetchImpl, lookupImpl: async () => ["1.1.1.1"] },
    );
    expect(chatOut.tierName).toBe("fast-cheap");
    expect(chatOut.ledgerEntry?.costSource).toBe("estimated");
    expect(chatOut.ledgerEntry?.cachedTokens).toBe(100);

    // OpenRouter call with exact provider-reported $0.04 (4 cents)
    const extractOut = await session.execute(
      {
        intent: "extract-document",
        prompt: "Extract invoice totals",
        signals: { minTier: 2 },
        clientId: "client-b",
        engagementId: "2025-books",
      },
      { fetchImpl, lookupImpl: async () => ["1.1.1.1"] },
    );
    expect(extractOut.tierName).toBe("balanced");
    expect(extractOut.ledgerEntry?.costSource).toBe("provider-reported");
    expect(extractOut.ledgerEntry?.costCents).toBe(4);
    expect(extractOut.ledgerEntry?.cachedTokens).toBe(500);

    // Batch of 3 OpenRouter calls (4c each) with only ~2c left in 6c session cap => first pushes over 6c, remaining skipped!
    const batch = await session.executeBatch(
      [
        { intent: "extract-document", prompt: "Doc 1", signals: { minTier: 2 }, clientId: "client-b", engagementId: "2025-books" },
        { intent: "extract-document", prompt: "Doc 2", signals: { minTier: 2 }, clientId: "client-b", engagementId: "2025-books" },
        { intent: "extract-document", prompt: "Doc 3", signals: { minTier: 2 }, clientId: "client-b", engagementId: "2025-books" },
      ],
      { maxConcurrency: 1 },
      { fetchImpl, lookupImpl: async () => ["1.1.1.1"] },
    );
    expect(batch.succeededCount).toBe(1);
    expect(batch.skippedByBudgetCount).toBe(2);
    expect(batch.haltedByBudget).toBe(true);

    const exported = exportPassThroughJson(session.ledger);
    expect(exported.summary.entryCount).toBe(3);
    expect(exported.summary.providerReportedCallCount).toBe(2);
    expect(exported.summary.estimatedCallCount).toBe(1);
  });
});
