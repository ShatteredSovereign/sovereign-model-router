import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { CliIo } from "../src/index.js";
import {
  buildFeedbackUrl,
  checkUpdate,
  DEFAULT_REFERENCE_MODELS,
  getCrossHintForPath,
  isNewerVersion,
  redactText,
} from "../src/index.js";
import { runCli } from "../src/cli.js";

function makeIo(extra: { isTty?: boolean; isCi?: boolean; fetchImpl?: typeof fetch } = {}): { io: CliIo; readonly stdout: string; readonly stderr: string } {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (t: string) => { out += t; },
      stderr: (t: string) => { err += t; },
      ...extra,
    },
    get stdout() { return out; },
    get stderr() { return err; },
  };
}

describe("CLI commands", () => {
  it("prints version and interactive vs non-interactive help", async () => {
    const v = makeIo();
    expect(await runCli(["--version"], v.io)).toBe(0);
    expect(v.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);

    const ttyHelp = makeIo({ isTty: true, isCi: false });
    expect(await runCli(["--help"], ttyHelp.io)).toBe(0);
    expect(ttyHelp.stdout).toContain("Star on GitHub:");

    const ciHelp = makeIo({ isTty: true, isCi: true });
    expect(await runCli(["--help"], ciHelp.io)).toBe(0);
    expect(ciHelp.stdout).not.toContain("Star on GitHub:");
  });

  it("runs score and plan in human and JSON modes", async () => {
    const s = makeIo();
    expect(await runCli(["score", "--tokens", "6000", "--schema", "--math"], s.io)).toBe(0);
    expect(s.stdout).toContain("Complexity Score:");

    const sj = makeIo();
    expect(await runCli(["score", "--tokens", "20000", "--vision", "--reasoning", "--json"], sj.io)).toBe(0);
    expect(JSON.parse(sj.stdout).recommendedTier).toBe(3);

    const p = makeIo();
    expect(await runCli(["plan", "--tokens", "1000", "--local-only"], p.io)).toBe(0);
    expect(p.stdout).toContain("Selected Tier:");
    expect(p.stdout).toContain("Filtered Out");

    const pj = makeIo();
    expect(await runCli(["plan", "--chars", "200", "--deterministic", "--min-tier", "0", "--max-tier", "2", "--max-cost", "0.05", "--max-latency", "2000", "--pages", "2", "--output-tokens", "256", "--json"], pj.io)).toBe(0);
    expect(JSON.parse(pj.stdout).deterministicBypass).toBe(true);
  });

  it("verifies valid and invalid config files and emits cross-hints for .pdf/.docx", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "smr-cli-"));
    try {
      const validPath = path.join(dir, "valid.json");
      const invalidPath = path.join(dir, "invalid.json");
      const sigPath = path.join(dir, "signals.json");
      const pdfPath = path.join(dir, "statement.pdf");
      await fs.writeFile(validPath, JSON.stringify({ models: DEFAULT_REFERENCE_MODELS }));
      await fs.writeFile(invalidPath, JSON.stringify({ models: [] }));
      await fs.writeFile(sigPath, JSON.stringify({ estimatedInputTokens: 500, localOnly: true }));
      await fs.writeFile(pdfPath, "%PDF-1.7");

      const ok = makeIo();
      expect(await runCli(["verify", validPath], ok.io)).toBe(0);
      expect(ok.stdout).toContain("Config valid: yes");

      const badHuman = makeIo();
      expect(await runCli(["verify", invalidPath], badHuman.io)).toBe(1);
      expect(badHuman.stdout).toContain("ERROR:");

      const badPlan = makeIo();
      expect(await runCli(["plan", "--config", invalidPath], badPlan.io)).toBe(1);
      expect(badPlan.stderr).toContain("ERROR:");

      const warnPath = path.join(dir, "warn.json");
      await fs.writeFile(
        warnPath,
        JSON.stringify({
          models: [{ ...DEFAULT_REFERENCE_MODELS[1], endpoint: "https://api.openai.com/v1/chat/completions", local: true }],
        }),
      );
      const warnIo = makeIo();
      expect(await runCli(["verify", warnPath], warnIo.io)).toBe(0);
      expect(warnIo.stdout).toContain("WARN:");

      const bad = makeIo();
      expect(await runCli(["verify", invalidPath, "--json"], bad.io)).toBe(1);
      expect(JSON.parse(bad.stdout).valid).toBe(false);

      const planCfg = makeIo();
      expect(await runCli(["plan", "--config", validPath, "--input", sigPath, "--json"], planCfg.io)).toBe(0);
      expect(JSON.parse(planCfg.stdout).candidates.length).toBeGreaterThan(0);

      const pdfErr = makeIo();
      expect(await runCli(["verify", pdfPath], pdfErr.io)).toBe(1);
      expect(pdfErr.stderr).toContain("sovereign-pdf-extract");

      const missing = makeIo();
      expect(await runCli(["verify"], missing.io)).toBe(1);

      const unknown = makeIo();
      expect(await runCli(["nope"], unknown.io)).toBe(2);
      expect(unknown.stderr).toContain("Unknown command");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("handles check-update and feedback commands cleanly", async () => {
    const up = makeIo({
      fetchImpl: async () => new Response(JSON.stringify({ version: "0.9.0" }), { status: 200 }),
    });
    expect(await runCli(["check-update", "--json"], up.io)).toBe(0);
    expect(JSON.parse(up.stdout).updateAvailable).toBe(true);

    const notPub = await checkUpdate({
      fetchImpl: async () => new Response("Not Found", { status: 404 }),
    });
    expect(notPub.status).toBe("not-published");

    const httpErr = await checkUpdate({
      fetchImpl: async () => new Response("Bad Gateway", { status: 502 }),
    });
    expect(httpErr.status).toBe("error");

    const badJson = await checkUpdate({
      fetchImpl: async () => new Response(JSON.stringify({}), { status: 200 }),
    });
    expect(badJson.status).toBe("error");

    const netErr = await checkUpdate({
      fetchImpl: async () => { throw new Error("offline"); },
    });
    expect(netErr.status).toBe("error");

    const upHuman = makeIo({
      fetchImpl: async () => new Response(JSON.stringify({ version: "0.1.0" }), { status: 200 }),
    });
    expect(await runCli(["check-update"], upHuman.io)).toBe(0);
    expect(upHuman.stdout).toContain("up to date");

    expect(isNewerVersion("1.0.0", "0.9.9")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.1.9")).toBe(true);
    expect(isNewerVersion("0.1.2", "0.1.1")).toBe(true);
    expect(isNewerVersion("0.1.-1", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);
    expect(isNewerVersion("weird", "0.1.0")).toBe(true);

    const fb = makeIo({ isTty: true, isCi: false });
    expect(await runCli(["feedback", "--bug", "--title", "Timeout", "--summary", "key=sk-1234567890abcdef1234", "--logs", "/home/alice/app.log"], fb.io)).toBe(0);
    expect(fb.stdout).not.toContain("sk-1234567890abcdef1234");
    expect(fb.stdout).not.toContain("alice");

    const fbj = makeIo();
    expect(await runCli(["feedback", "--feature", "--title", "Add metric", "--json"], fbj.io)).toBe(0);
    expect(JSON.parse(fbj.stdout).url).toContain("template=feature_request.yml");

    expect(redactText("Bearer abcdefgh12345678 /Users/bob/file")).toContain("[REDACTED]");
    expect(buildFeedbackUrl({ type: "feature", summary: "test" })).toContain("feature_request.yml");
    expect(getCrossHintForPath("report.xlsx")).toContain("sovereign-ooxml-text-extract");
    expect(getCrossHintForPath("router.json")).toBeNull();
  });
});
