import { describe, expect, it } from "vitest";
import {
  collectHeaderSecrets,
  createBuiltInAdapters,
  DEFAULT_REFERENCE_MODELS,
  isBlockedIpLiteral,
  isIpLiteral,
  isSensitiveHeaderName,
  resolveAdapter,
  redactText,
  sanitizeDecisionForAudit,
  sanitizeModelForAudit,
  validateRouterConfig,
} from "../src/index.js";
import type { ModelProfile, RoutingDecision } from "../src/index.js";
import { resolveProviderUrl, resolveSafeProviderUrl } from "../src/providerEndpoint.js";
import { planRoute } from "../src/scorer.js";

const publicLookup = async (): Promise<readonly string[]> => ["1.1.1.1"];

function customModel(extra: Partial<ModelProfile> = {}): ModelProfile {
  return {
    ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
    id: "custom-gap",
    provider: "custom",
    customBaseUrl: "https://llm.examplecorp.com/v1/chat/completions",
    apiKey: "custom-gap-key",
    ...extra,
  };
}

describe("coverage for sanitizers, classifiers, and endpoint resolution", () => {
  it("redacts sensitive headers and omits API keys from audit models", () => {
    const model: ModelProfile = {
      ...(DEFAULT_REFERENCE_MODELS[3] as ModelProfile),
      apiKey: "sk-live-secret-key-ABCDEF123456",
      headers: { "x-api-key": "header-secret-value", "x-tenant": "acme" },
    };
    const sanitized = sanitizeModelForAudit(model);
    expect(sanitized.apiKey).toBeUndefined();
    expect(sanitized.headers?.["x-api-key"]).toBe("[REDACTED]");
    expect(sanitized.headers?.["x-tenant"]).toBe("acme");

    const noHeaders = sanitizeModelForAudit(DEFAULT_REFERENCE_MODELS[3] as ModelProfile);
    expect(noHeaders.headers).toBeUndefined();

    const decision = planRoute([model], { estimatedInputTokens: 10 });
    const safe = sanitizeDecisionForAudit(decision);
    expect(safe.candidates[0]?.model.apiKey).toBeUndefined();
    expect((decision as RoutingDecision).candidates.length).toBeGreaterThan(0);
  });

  it("classifies additional IPv6 and invalid literal forms", () => {
    expect(isIpLiteral("2001:db8::1")).toBe(true);
    expect(isBlockedIpLiteral("2001:db8::1")).toBe(false);
    expect(isBlockedIpLiteral("ff02::1")).toBe(true);
    expect(isBlockedIpLiteral("::")).toBe(true);
    expect(isBlockedIpLiteral("fe80::1%eth0")).toBe(true);
    expect(isIpLiteral("not-an-ip")).toBe(false);
    expect(isBlockedIpLiteral("gggg::1")).toBe(false);
    expect(isIpLiteral("1:2:3:4:5:6:7:8")).toBe(true);
    expect(isBlockedIpLiteral("1:2:3:4:5:6:7:8")).toBe(false);
    expect(isIpLiteral("1:2:3")).toBe(false);
    expect(isIpLiteral("1::2::3")).toBe(false);
    expect(isIpLiteral("::ffff:999.0.0.1")).toBe(false);
    expect(isIpLiteral("::ffff:8.8.8.8")).toBe(true);
    expect(isBlockedIpLiteral("::ffff:8.8.8.8")).toBe(false);
  });

  it("collects header secrets and detects sensitive header names", () => {
    expect(isSensitiveHeaderName("Authorization")).toBe(true);
    expect(isSensitiveHeaderName("x-custom-token")).toBe(true);
    expect(isSensitiveHeaderName("x-tenant")).toBe(false);
    expect(collectHeaderSecrets({ authorization: "short", "x-tenant": "acme" })).toEqual([]);
    expect(collectHeaderSecrets({ "x-api-key": "header-secret-value" }).length).toBeGreaterThan(0);
    expect(collectHeaderSecrets({ authorization: "Bearer abcdefghijkl" }).some((s) => s.includes("abcdefghijkl"))).toBe(true);
    expect(redactText("token short", ["short"])).toContain("short");
  });

  it("validates customBaseUrl flags, timeouts, credentials, and boolean opt-ins", () => {
    const base = customModel();
    expect(validateRouterConfig({
      models: [{ ...base, customBaseUrl: "https://user:pass@llm.examplecorp.com/v1" }],
    }).errors.some((e) => e.includes("credentials"))).toBe(true);
    expect(validateRouterConfig({
      models: [{ ...base, customBaseUrl: "   " }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, customBaseUrl: "not a url" }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, timeoutMs: 10 }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, allowPrivateNetwork: "yes" as unknown as boolean }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, allowInsecureHttp: "yes" as unknown as boolean }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, customBaseUrl: "https://localhost/v1" }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, timeoutMs: 1500, allowPrivateNetwork: false, allowInsecureHttp: false }],
    }).valid).toBe(true);
  });

  it("resolves custom URLs, missing bases, timeouts, and default DNS-safe IP endpoints", async () => {
    expect(resolveProviderUrl(customModel())).toBe("https://llm.examplecorp.com/v1/chat/completions");
    const { customBaseUrl: _base, endpoint: _endpoint, ...missingBase } = customModel();
    void _base;
    void _endpoint;
    expect(() => resolveProviderUrl(missingBase)).toThrow(/customBaseUrl/);
    expect(() => resolveProviderUrl(DEFAULT_REFERENCE_MODELS[0] as ModelProfile)).toThrow(/missing an endpoint/);

    const { customBaseUrl: _omitBase, ...withEndpointRest } = customModel();
    void _omitBase;
    const withEndpoint = { ...withEndpointRest, endpoint: "https://llm.examplecorp.com/v1" };
    expect(resolveProviderUrl(withEndpoint)).toBe("https://llm.examplecorp.com/v1/chat/completions");

    const ipModel = customModel({
      customBaseUrl: "https://1.1.1.1/v1",
    });
    const url = await resolveSafeProviderUrl(ipModel, {
      timeoutMs: 1000,
      maxResponseBytes: 4096,
      fetchImpl: fetch,
    });
    expect(url).toContain("1.1.1.1");

    const adapter = resolveAdapter("custom", createBuiltInAdapters());
    const res = await adapter.invoke(
      customModel({ timeoutMs: 1200 }),
      { prompt: "hi", signals: {} },
      {
        timeoutMs: 5000,
        maxResponseBytes: 65536,
        lookupImpl: publicLookup,
        fetchImpl: async () => new Response(JSON.stringify({
          choices: [{ message: { content: "ok" } }],
        }), { status: 200 }),
      },
    );
    expect(res.content).toBe("ok");
  });
});
