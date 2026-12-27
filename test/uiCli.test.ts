import { mkdtemp, rm } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { CliIo } from "../src/types.js";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "smr-ui-cli-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeIo(extra: Partial<CliIo> = {}): CliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (t) => { out.push(t); },
    stderr: (t) => { err.push(t); },
    cwd: dir,
    env: { CI: "1" },
    changelogMarkdown: "## [0.2.0] - 2026-12-24\n",
    ...extra,
  };
}

describe("ui CLI", () => {
  it("starts a loopback UI with --no-open and stops on the hold hook", async () => {
    let url = "";
    const io = makeIo({
      uiOnStarted: (server) => {
        url = server.url;
      },
      uiHoldUntilStop: async () => {
        expect(url.startsWith("http://127.0.0.1:")).toBe(true);
        const page = await fetch(url, { redirect: "manual" });
        expect(page.status).toBe(303);
      },
    });
    const code = await runCli(["ui", "--no-open", "--port", "0", "--state", path.join(dir, "ui.json")], io);
    expect(code).toBe(0);
    expect(io.out.join("")).toContain("UI running at http://127.0.0.1:");
    expect(io.out.join("").toLowerCase()).not.toContain("local ai");
  });

  it("rejects an invalid --port and unknown flags", async () => {
    const bad = makeIo({ uiHoldUntilStop: async () => undefined });
    expect(await runCli(["ui", "--port", "99999", "--no-open"], bad)).toBe(2);
    expect(bad.err.join("")).toContain("--port");
    const unknown = makeIo();
    expect(await runCli(["ui", "--bogus"], unknown)).toBe(2);
    const missingPub = makeIo({ uiHoldUntilStop: async () => undefined });
    expect(await runCli(["ui", "--no-open", "--public-key-file", path.join(dir, "missing.pub")], missingPub)).toBe(1);
    expect(missingPub.err.join("")).toContain("Could not read --public-key-file");
  });

  it("prints help for license and ui", async () => {
    const help = makeIo();
    expect(await runCli(["license", "--help"], help)).toBe(0);
    expect(help.out.join("")).toContain("license <status|activate|deactivate>");
    const uiHelp = makeIo();
    expect(await runCli(["ui", "-h"], uiHelp)).toBe(0);
    expect(uiHelp.out.join("")).toContain("ui [--port");
  });
});
