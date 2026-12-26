import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { parseCliArgs } from "../src/cliArgs.js";
import { DEFAULT_REFERENCE_MODELS, planRoute, validateRouterConfig, validateTaskSignals } from "../src/index.js";
import type { CliIo, ModelProfile } from "../src/index.js";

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

let dir = "";

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "smr-failclosed-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("CLI fail-closed parsing and hostile inputs", () => {
  it("rejects unknown flags, missing values, and invalid numerics without leaking stacks", async () => {
    const unknown = makeIo();
    expect(await runCli(["plan", "--tokens", "100", "--localonly"], unknown.io)).toBe(2);
    expect(unknown.stderr).toContain("Unknown flag");
    expect(unknown.stderr).toContain("usage");
    expect(unknown.stderr).not.toMatch(/\n\s+at\s/);

    const unknownLong = makeIo();
    expect(await runCli(["score", "--not-a-real-flag"], unknownLong.io)).toBe(2);
    expect(unknownLong.stderr).toContain("Unknown flag");
    expect(unknownLong.stderr).toContain("--help");
    expect(unknownLong.stdout).toBe("");

    const missing = makeIo();
    expect(await runCli(["plan", "--config"], missing.io)).toBe(2);
    expect(missing.stderr).toContain("Missing value for --config");

    const missingInput = makeIo();
    expect(await runCli(["plan", "--input"], missingInput.io)).toBe(2);

    const nulParse = parseCliArgs(["score", "x\0y"]);
    expect(nulParse.ok).toBe(false);
    const valuedBool = parseCliArgs(["score", "--json=1"]);
    expect(valuedBool.ok).toBe(false);
    const shortFlag = parseCliArgs(["score", "-x"]);
    expect(shortFlag.ok).toBe(false);

    for (const bad of ["NaN", "-1", "Infinity", "abc"]) {
      const tokens = makeIo();
      expect(await runCli(["plan", "--tokens", bad, "--json"], tokens.io)).toBe(2);
      expect(tokens.stderr).toContain("--tokens");
      expect(tokens.stdout).toBe("");

      const cost = makeIo();
      expect(await runCli(["plan", "--tokens", "100", "--max-cost", bad, "--json"], cost.io)).toBe(2);
      expect(cost.stderr).toContain("--max-cost");
    }

    const tier = makeIo();
    expect(await runCli(["plan", "--min-tier", "9"], tier.io)).toBe(2);
    expect(tier.stderr).toContain("--min-tier");

    const eq = makeIo();
    expect(await runCli(["score", "--tokens=20000", "--vision", "--reasoning", "--json"], eq.io)).toBe(0);
    expect(JSON.parse(eq.stdout).recommendedTier).toBe(3);

    const zero = makeIo();
    expect(await runCli(["plan", "--tokens", "0", "--max-cost", "0", "--json"], zero.io)).toBe(0);
  });

  it("rejects invalid TaskSignals JSON including non-boolean localOnly", async () => {
    const signalsPath = path.join(dir, "signals.json");
    await fs.writeFile(signalsPath, JSON.stringify({ estimatedInputTokens: 100, localOnly: "true" }));
    const local = makeIo();
    expect(await runCli(["plan", "--input", signalsPath, "--json"], local.io)).toBe(1);
    expect(local.stderr).toContain("localOnly must be a boolean");
    expect(local.stdout).toBe("");

    await fs.writeFile(signalsPath, JSON.stringify({ estimatedInputTokens: -1 }));
    const neg = makeIo();
    expect(await runCli(["plan", "--input", signalsPath], neg.io)).toBe(1);

    await fs.writeFile(signalsPath, JSON.stringify({ estimatedInputTokens: 100, maxCostUsd: "abc" }));
    const budget = makeIo();
    expect(await runCli(["plan", "--input", signalsPath], budget.io)).toBe(1);

    await fs.writeFile(signalsPath, JSON.stringify({ estimatedInputTokens: 100, minTier: 9 }));
    const minTier = makeIo();
    expect(await runCli(["plan", "--input", signalsPath], minTier.io)).toBe(1);

    await fs.writeFile(signalsPath, '{"__proto__": {"x": 1}, "estimatedInputTokens": 10}');
    const proto = makeIo();
    expect(await runCli(["plan", "--input", signalsPath], proto.io)).toBe(1);
    expect(proto.stderr).toContain("forbidden key");

    await fs.writeFile(signalsPath, JSON.stringify({ estimatedInputTokens: 10, local_only: true }));
    const typo = makeIo();
    expect(await runCli(["plan", "--input", signalsPath], typo.io)).toBe(1);
    expect(typo.stderr).toContain("Unknown task signal");
  });

  it("refuses symlink config, signals, and policy state paths", async () => {
    const realCfg = path.join(dir, "real.json");
    const linkCfg = path.join(dir, "link.json");
    await fs.writeFile(realCfg, JSON.stringify({ models: DEFAULT_REFERENCE_MODELS }));
    await fs.symlink(realCfg, linkCfg);

    const verify = makeIo();
    expect(await runCli(["verify", linkCfg], verify.io)).toBe(1);
    expect(verify.stderr).toContain("symlink");

    const realSig = path.join(dir, "sig.json");
    const linkSig = path.join(dir, "sig-link.json");
    await fs.writeFile(realSig, JSON.stringify({ estimatedInputTokens: 10, localOnly: true }));
    await fs.symlink(realSig, linkSig);
    const plan = makeIo();
    expect(await runCli(["plan", "--input", linkSig], plan.io)).toBe(1);

    const realState = path.join(dir, "policy.json");
    const linkState = path.join(dir, "policy-link.json");
    await fs.writeFile(realState, JSON.stringify({ schemaVersion: 1, seats: [], rolePolicies: {}, overrides: [], audit: [] }));
    await fs.symlink(realState, linkState);
    const inspect = makeIo();
    expect(await runCli(["policy", "inspect", "--state", linkState], inspect.io)).toBe(1);
    expect(inspect.stderr).toMatch(/symlink|Policy command failed/);
  });

  it("rejects invalid circuitBreaker config and prototype keys on the config object", async () => {
    const model = DEFAULT_REFERENCE_MODELS[1] as ModelProfile;
    expect(validateRouterConfig({ models: [model], circuitBreaker: { failureThreshold: -1, cooldownMs: 10 } }).valid).toBe(false);
    expect(validateRouterConfig({ models: [model], circuitBreaker: { failureThreshold: Number.NaN, cooldownMs: Number.POSITIVE_INFINITY } }).valid).toBe(false);
    expect(validateRouterConfig({ models: [model], circuitBreaker: { failureThreshold: 3, cooldownMs: 0 } }).valid).toBe(true);
    expect(validateRouterConfig({ models: [model], circuitBreaker: "nope" }).valid).toBe(false);

    const protoCfg = JSON.parse('{"__proto__": {"polluted": true}, "models": []}') as unknown;
    expect(validateRouterConfig(protoCfg).valid).toBe(false);

    const raw = JSON.stringify({ models: [model] }).replace(/}$/, ',"circuitBreaker":{"failureThreshold":-1,"cooldownMs":1}}');
    const cfgPath = path.join(dir, "breaker.json");
    await fs.writeFile(cfgPath, raw);
    const verify = makeIo();
    expect(await runCli(["verify", cfgPath], verify.io)).toBe(1);
  });

  it("validates TaskSignals helpers and fail-closes non-boolean localOnly in planRoute", () => {
    expect(validateTaskSignals(null).valid).toBe(false);
    expect(validateTaskSignals([]).valid).toBe(false);
    expect(validateTaskSignals({ localOnly: true, estimatedInputTokens: 10 }).valid).toBe(true);
    expect(validateTaskSignals({ requiredCapabilities: ["text"] }).valid).toBe(true);
    expect(validateTaskSignals({ requiredCapabilities: ["nope"] }).valid).toBe(false);
    expect(validateTaskSignals({ requiredCapabilities: "text" }).valid).toBe(false);

    const leaked = planRoute(DEFAULT_REFERENCE_MODELS, { estimatedInputTokens: 100, localOnly: "true" as unknown as boolean });
    expect(leaked.candidates.every((c) => c.model.local === true)).toBe(true);
  });

  it("documents --version in help and keeps user errors free of stack traces", async () => {
    const help = makeIo();
    expect(await runCli(["--help"], help.io)).toBe(0);
    expect(help.stdout).toContain("--version");
    expect(help.stdout).toContain("BYOK");

    const extra = makeIo();
    expect(await runCli(["score", "extra"], extra.io)).toBe(2);
    expect(extra.stderr).toContain("Unexpected argument");

    let caught = "";
    const throwing: CliIo = {
      stdout: () => { throw new Error("stdout exploded"); },
      stderr: (t: string) => { caught += t; },
    };
    expect(await runCli(["--help"], throwing)).toBe(1);
    expect(caught).toContain("stdout exploded");

    const missing = makeIo();
    expect(await runCli(["verify", path.join(dir, "missing.json")], missing.io)).toBe(1);
    expect(missing.stderr).not.toMatch(/\n\s+at\s/);
    expect(missing.stdout).not.toMatch(/\n\s+at\s/);
  });
});
