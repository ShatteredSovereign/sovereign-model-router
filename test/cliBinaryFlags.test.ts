import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const binPath = path.resolve("dist/bin.js");

interface CliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runBin(args: readonly string[]): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [binPath, ...args], {
      encoding: "utf8",
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const failed = err as { code?: number | string; stdout?: string; stderr?: string };
    const numeric = typeof failed.code === "number" ? failed.code : Number(failed.code);
    return {
      code: Number.isFinite(numeric) ? numeric : 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

async function buildCliBinary(): Promise<void> {
  const tsc = path.resolve("node_modules/typescript/bin/tsc");
  await execFileAsync(process.execPath, ["-e", "require('node:fs').rmSync('dist',{recursive:true,force:true})"], {
    encoding: "utf8",
  });
  await execFileAsync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { encoding: "utf8" });
}

beforeAll(async () => {
  await buildCliBinary();
  if (!fs.existsSync(binPath)) {
    throw new Error(`Built CLI binary missing at ${binPath}`);
  }
});

const SUBCOMMANDS = [
  "score",
  "plan",
  "verify",
  "check-update",
  "update",
  "whats-new",
  "feedback",
  "policy",
  "license",
  "ui",
] as const;

describe("built CLI binary unknown-flag fail-closed exits", () => {
  it("prints help and version for the documented entry forms", async () => {
    for (const args of [["--help"], ["-h"], ["help"], ["score", "--help"], ["plan", "-h"], ["policy", "inspect", "--help"], ["check-update", "--help"], ["update", "-h"]]) {
      const result = await runBin(args);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Usage:");
      expect(result.stderr).not.toMatch(/\n\s+at\s/);
    }
    for (const args of [["--version"], ["-v"], ["score", "--version"], ["check-update", "--version"]]) {
      const result = await runBin(args);
      expect(result.code).toBe(0);
      expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it("exits 2 for unknown flags, missing values, and trailing help/version args", async () => {
    const cases: readonly (readonly string[])[] = [
      ["--bogus"],
      ["-Z"],
      ["nope"],
      ["--help", "--bogus"],
      ["-h", "--nope"],
      ["help", "--bogus"],
      ["--help", "extra"],
      ["-h", "extra"],
      ["help", "extra"],
      ["--version", "--nope"],
      ["-v", "--bogus"],
      ["--version", "extra"],
      ["-v", "extra"],
      ["--config"],
      ["plan", "--config"],
      ["score", "--tokens"],
      ["plan", "--input"],
    ];
    for (const args of cases) {
      const result = await runBin(args);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.stderr.length).toBeGreaterThan(0);
      expect(result.stderr).not.toMatch(/\n\s+at\s/);
      expect(result.stdout).toBe("");
    }
  });

  it("exits 2 for unknown flags on every subcommand of the built binary", async () => {
    for (const cmd of SUBCOMMANDS) {
      const result = await runBin([cmd, "--bogus"]);
      expect(result.code, cmd).toBe(2);
      expect(result.stderr.toLowerCase()).toMatch(/unknown/);
      expect(result.stderr).not.toMatch(/\n\s+at\s/);
    }
    const policySub = await runBin(["policy", "inspect", "--bogus"]);
    expect(policySub.code).toBe(2);
    const missing = await runBin(["policy", "register-seat", "--seat"]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("Missing value");
    const shortFlag = await runBin(["score", "-Z"]);
    expect(shortFlag.code).toBe(2);
    expect(shortFlag.stderr.toLowerCase()).toMatch(/unknown/);
    const invalid = await runBin(["not-a-command"]);
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain("Unknown command");
  });
});
