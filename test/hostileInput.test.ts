import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import {
  assertSafeUserPath,
  DEFAULT_REFERENCE_MODELS,
  executionRequestProblem,
  jsonExceedsDepth,
  parseJsonFailClosed,
  planRoute,
  resolveAdapter,
  createBuiltInAdapters,
  routeAndExecute,
  userPathProblem,
  validateRouterConfig,
} from "../src/index.js";
import { extraPositionalError, helpVersionUsageError } from "../src/cliHelp.js";
import type { CliIo, ModelProfile, ProviderKind } from "../src/index.js";
import { loadPolicyState } from "../src/policyState.js";
import { readBoundedRegularFile } from "../src/safeRead.js";

function makeIo(): { io: CliIo; readonly stdout: string; readonly stderr: string } {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (t: string) => { out += t; },
      stderr: (t: string) => { err += t; },
    },
    get stdout() { return out; },
    get stderr() { return err; },
  };
}

function nest(depth: number): unknown {
  let value: unknown = { ok: true };
  for (let i = 0; i < depth; i += 1) value = { child: value };
  return value;
}

let dir = "";

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "smr-hostile-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("hostile config, path, and payload inputs fail closed", () => {
  it("rejects malformed, truncated, NUL, and deeply nested JSON", async () => {
    expect(() => parseJsonFailClosed("{", "JSON file")).toThrow(/not valid JSON/);
    expect(() => parseJsonFailClosed('{"models":[', "JSON file")).toThrow(/not valid JSON/);
    expect(() => parseJsonFailClosed('{"ok":true}\0', "JSON file")).toThrow(/NUL/);
    expect(jsonExceedsDepth(nest(40))).toBe(true);
    expect(() => parseJsonFailClosed(JSON.stringify(nest(40)), "JSON file")).toThrow(/nesting depth/);
    expect(parseJsonFailClosed('{"estimatedInputTokens":10}', "JSON file")).toEqual({ estimatedInputTokens: 10 });

    const badPath = path.join(dir, "bad.json");
    await fs.writeFile(badPath, "{", "utf8");
    const malformed = makeIo();
    expect(await runCli(["verify", badPath], malformed.io)).toBe(1);
    expect(malformed.stderr).toMatch(/not valid JSON|Failed to read JSON/);
    expect(malformed.stderr).not.toMatch(/\n\s+at\s/);

    const deepPath = path.join(dir, "deep.json");
    await fs.writeFile(deepPath, JSON.stringify({ models: DEFAULT_REFERENCE_MODELS, extra: nest(40) }), "utf8");
    const deep = makeIo();
    expect(await runCli(["verify", deepPath], deep.io)).toBe(1);
    expect(deep.stderr).toMatch(/nesting depth/);
  });

  it("rejects NUL bytes and encoded traversal while allowing explicit relative paths", async () => {
    expect(userPathProblem("router.json")).toBeNull();
    expect(userPathProblem("../router.json")).toBeNull();
    expect(userPathProblem("")).toMatch(/non-empty/);
    expect(userPathProblem("foo\0bar.json")).toMatch(/NUL/);
    expect(userPathProblem("%2e%2e/secret.json")).toMatch(/encoded traversal/);
    expect(userPathProblem("..%2fetc/passwd")).toMatch(/encoded traversal/);
    expect(userPathProblem("foo/..\\bar")).toMatch(/mix separators/);
    expect(() => assertSafeUserPath("%2e%2e/x")).toThrow(/encoded traversal/);
    expect(() => assertSafeUserPath("router.json")).not.toThrow();

    await expect(readBoundedRegularFile("ok\0.json", 1024)).rejects.toThrow(/NUL/);
    const encoded = makeIo();
    expect(await runCli(["verify", "%2e%2e/router.json"], encoded.io)).toBe(1);
    expect(encoded.stderr).toMatch(/encoded traversal/);

    const nulCli = makeIo();
    expect(await runCli(["score", "--tokens", "10\0"], nulCli.io)).toBe(2);
    expect(nulCli.stderr).toMatch(/NUL/);

    const parent = path.join(dir, "nested");
    await fs.mkdir(parent);
    const cfg = path.join(parent, "router.json");
    await fs.writeFile(cfg, JSON.stringify({ models: DEFAULT_REFERENCE_MODELS }), "utf8");
    const relative = makeIo();
    const rel = path.relative(process.cwd(), cfg);
    expect(await runCli(["verify", rel], relative.io)).toBe(0);
  });

  it("refuses symlink escapes and schema-invalid configs with clean errors", async () => {
    const real = path.join(dir, "real.json");
    const link = path.join(dir, "alias.json");
    await fs.writeFile(real, JSON.stringify({ models: DEFAULT_REFERENCE_MODELS }), "utf8");
    await fs.symlink(real, link);
    const linked = makeIo();
    expect(await runCli(["verify", link], linked.io)).toBe(1);
    expect(linked.stderr).toMatch(/symlink/);

    const invalid = path.join(dir, "invalid.json");
    await fs.writeFile(invalid, JSON.stringify({ models: [{ id: "x" }] }), "utf8");
    const schema = makeIo();
    expect(await runCli(["verify", invalid], schema.io)).toBe(1);
    expect(schema.stdout + schema.stderr).toMatch(/ERROR|must be/);

    const nulName = validateRouterConfig({
      models: [{ ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile), id: "bad\0id" }],
    });
    expect(nulName.valid).toBe(false);
    expect(nulName.errors.some((e) => e.includes("NUL"))).toBe(true);
    expect(validateRouterConfig({
      models: [{ ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile), name: "bad\0name" }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile), modelId: "bad\0model" }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile), headers: { "x-tenant": "a\0b" } }],
    }).valid).toBe(false);
  });

  it("rejects empty, non-HTTP, and malformed provider endpoints without fallback", async () => {
    const base = DEFAULT_REFERENCE_MODELS[3] as ModelProfile;
    expect(validateRouterConfig({ models: [{ ...base, endpoint: "" }] }).valid).toBe(false);
    expect(validateRouterConfig({ models: [{ ...base, endpoint: "not a url" }] }).valid).toBe(false);
    expect(validateRouterConfig({ models: [{ ...base, endpoint: "file:///tmp/v1" }] }).valid).toBe(false);
    expect(validateRouterConfig({ models: [{ ...base, endpoint: "ftp://example.com/v1" }] }).valid).toBe(false);
    expect(validateRouterConfig({ models: [{ ...base, endpoint: "https://user:pass@api.openai.com/v1" }] }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, provider: "custom", customBaseUrl: "javascript:alert(1)" }],
    }).valid).toBe(false);
    expect(validateRouterConfig({
      models: [{ ...base, endpoint: "https://api.openai.com/v1\0" }],
    }).errors.some((e) => e.includes("NUL"))).toBe(true);

    const unknownProvider = {
      ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile),
      id: "mystery",
      provider: "not-a-provider" as ProviderKind,
    };
    expect(validateRouterConfig({ models: [unknownProvider] }).valid).toBe(false);
    const planned = planRoute([unknownProvider], { estimatedInputTokens: 10 });
    expect(planned.candidates).toHaveLength(0);
    expect(planned.filteredOut[0]?.reasons.some((r) => r.includes("Unknown provider"))).toBe(true);

    expect(() => resolveAdapter("not-a-provider" as ProviderKind, createBuiltInAdapters())).toThrow(/No adapter registered/);
  });

  it("fails closed on oversized or NUL prompts and unknown requested models", async () => {
    expect(executionRequestProblem({ prompt: "ok", signals: {} })).toBeNull();
    expect(executionRequestProblem({ prompt: 1 as unknown as string, signals: {} })).toMatch(/prompt must be a string/);
    expect(executionRequestProblem({ prompt: "bad\0prompt", signals: {} })).toMatch(/NUL/);
    expect(executionRequestProblem({ prompt: "x".repeat(1_048_577), signals: {} })).toMatch(/character limit/);
    expect(executionRequestProblem({ prompt: "ok", systemPrompt: "sys\0", signals: {} })).toMatch(/NUL/);
    expect(executionRequestProblem({ prompt: "ok", systemPrompt: "y".repeat(1_048_577), signals: {} })).toMatch(/character limit/);
    expect(executionRequestProblem({ prompt: "ok", systemPrompt: 1 as unknown as string, signals: {} })).toMatch(/systemPrompt must be a string/);
    expect(executionRequestProblem({
      prompt: "ok",
      signals: {},
      images: [{ mimeType: "image/png", base64Data: "abc\0" }],
    })).toMatch(/NUL/);
    expect(executionRequestProblem({
      prompt: "ok",
      signals: {},
      images: [{ mimeType: "image/png", base64Data: "a".repeat(8_388_609) }],
    })).toMatch(/character limit/);
    expect(executionRequestProblem({
      prompt: "ok",
      signals: {},
      images: [undefined as unknown as { mimeType: string; base64Data: string }],
    })).toMatch(/missing/);
    expect(executionRequestProblem({
      prompt: "ok",
      signals: {},
      images: [{ mimeType: "image/png", base64Data: "aaaa" }],
    })).toBeNull();
    expect(jsonExceedsDepth([[nest(40)]])).toBe(true);
    expect(helpVersionUsageError(["score"])).toBeNull();
    expect(helpVersionUsageError(["--help", "extra"])).toMatch(/Unexpected arguments/);
    expect(extraPositionalError([])).toBeNull();
    expect(extraPositionalError(["unknown-cmd", "x"])).toBeNull();
    expect(extraPositionalError(["score", "extra"])).toMatch(/Unexpected argument/);

    const nul = await routeAndExecute(
      { models: DEFAULT_REFERENCE_MODELS },
      { prompt: "secret\0", signals: { estimatedInputTokens: 4 } },
    );
    expect(nul.ok).toBe(false);
    expect(nul.error).toMatch(/NUL/);

    const unknownModel = await routeAndExecute(
      { models: [{ ...(DEFAULT_REFERENCE_MODELS[1] as ModelProfile), provider: "not-a-provider" as ProviderKind }] },
      { prompt: "hi", signals: { estimatedInputTokens: 4 } },
    );
    expect(unknownModel.ok).toBe(false);
    expect(unknownModel.error).toMatch(/Invalid router config|provider/);

    const state = path.join(dir, "policy.json");
    await fs.writeFile(state, "{", "utf8");
    await expect(loadPolicyState(state)).rejects.toThrow(/not valid JSON/);
  });
});
