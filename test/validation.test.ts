import { describe, expect, it } from "vitest";
import {
  DEFAULT_REFERENCE_MODELS,
  estimateInputTokens,
  estimateOutputTokens,
  isLocalEndpointUrl,
  isPrototypeKey,
  validateRouterConfig,
} from "../src/index.js";

describe("isLocalEndpointUrl", () => {
  it("accepts loopback and RFC1918 private IPv4 addresses", () => {
    expect(isLocalEndpointUrl("http://127.0.0.1:11434/api/chat")).toBe(true);
    expect(isLocalEndpointUrl("http://localhost:8000/v1/chat/completions")).toBe(true);
    expect(isLocalEndpointUrl("http://[::1]:8000/v1")).toBe(true);
    expect(isLocalEndpointUrl("http://10.0.0.5:8000/v1")).toBe(true);
    expect(isLocalEndpointUrl("http://172.16.0.10:8000/v1")).toBe(true);
    expect(isLocalEndpointUrl("http://192.168.1.50:11434/api/chat")).toBe(true);
  });

  it("rejects public hosts, invalid URLs, and non-HTTP schemes", () => {
    expect(isLocalEndpointUrl("https://api.openai.com/v1/chat/completions")).toBe(false);
    expect(isLocalEndpointUrl("http://172.32.0.1/v1")).toBe(false);
    expect(isLocalEndpointUrl("http://999.0.0.1/v1")).toBe(false);
    expect(isLocalEndpointUrl("file:///etc/passwd")).toBe(false);
    expect(isLocalEndpointUrl("not-a-url")).toBe(false);
  });
});

describe("token estimators & prototype key check", () => {
  it("estimates tokens from explicit count or inputChars", () => {
    expect(estimateInputTokens({ estimatedInputTokens: 123.4 })).toBe(124);
    expect(estimateInputTokens({ inputChars: 401 })).toBe(101);
    expect(estimateInputTokens({})).toBe(0);
    expect(estimateOutputTokens({ estimatedOutputTokens: 250 })).toBe(250);
    expect(estimateOutputTokens({})).toBe(512);
  });

  it("flags prototype pollution keys", () => {
    expect(isPrototypeKey("__proto__")).toBe(true);
    expect(isPrototypeKey("constructor")).toBe(true);
    expect(isPrototypeKey("toString")).toBe(true);
    expect(isPrototypeKey("safe-model-1")).toBe(false);
  });
});

describe("validateRouterConfig", () => {
  it("accepts the default reference catalog", () => {
    const res = validateRouterConfig({ models: DEFAULT_REFERENCE_MODELS });
    expect(res.valid).toBe(true);
    expect(res.errors).toHaveLength(0);
    expect(res.warnings).toHaveLength(0);
  });

  it("rejects non-object configs and empty models", () => {
    expect(validateRouterConfig(null).valid).toBe(false);
    expect(validateRouterConfig([]).valid).toBe(false);
    expect(validateRouterConfig({ models: [] }).valid).toBe(false);
  });

  it("reports field errors, duplicate ids, bad endpoints, bad headers, and out-of-range bounds", () => {
    const res = validateRouterConfig({
      models: [
        "not-an-object",
        {
          id: "dup",
          name: "",
          modelId: "",
          provider: "unknown",
          tier: 9,
          local: "yes",
          capabilities: ["telepathy"],
          maxContextTokens: 0,
          inputCostPer1kUsd: -1,
          outputCostPer1kUsd: -1,
          estimatedLatencyMs: -5,
          endpoint: "ftp://bad.local/v1",
          headers: { toString: 123 },
        },
        {
          ...DEFAULT_REFERENCE_MODELS[1],
          id: "dup",
          endpoint: "https://api.openai.com/v1/chat/completions",
          local: true,
          headers: ["bad"],
        },
        {
          ...DEFAULT_REFERENCE_MODELS[1],
          id: "bad-url",
          endpoint: "not a url",
        },
        {
          ...DEFAULT_REFERENCE_MODELS[1],
          id: "empty-url",
          endpoint: "   ",
        },
      ],
      defaultTimeoutMs: 10,
      maxResponseBytes: 100,
      maxAttempts: 99,
      maxRetriesPerModel: 99,
    });
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThan(10);
    expect(res.warnings.length).toBe(1);
  });

  it("rejects invalid circuitBreaker objects and accepts a valid breaker", () => {
    expect(validateRouterConfig({
      models: DEFAULT_REFERENCE_MODELS,
      circuitBreaker: { failureThreshold: 0, cooldownMs: 10 },
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: DEFAULT_REFERENCE_MODELS,
      circuitBreaker: { failureThreshold: 2, cooldownMs: 1_000 },
    }).valid).toBe(true);
  });
});
