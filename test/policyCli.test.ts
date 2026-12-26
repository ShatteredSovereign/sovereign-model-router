import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { loadPolicyState } from "../src/policyState.js";
import type { CliIo } from "../src/types.js";

let dir = "";
let state = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "smr-policy-"));
  state = path.join(dir, "policy.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function io(): CliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (t) => out.push(t), stderr: (t) => err.push(t) };
}

async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const streams = io();
  const code = await runCli([...args, "--state", state], streams);
  return { code, out: streams.out.join(""), err: streams.err.join("") };
}

const future = new Date(Date.now() + 3_600_000).toISOString();

describe("policy CLI", () => {
  it("inspects firm defaults when no state file exists", async () => {
    const r = await run(["policy", "inspect"]);
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.out) as { rolePolicies: Record<string, { maxTier: string }>; auditChainValid: boolean };
    expect(parsed.rolePolicies["bookkeeper"]?.maxTier).toBe("fast");
    expect(parsed.auditChainValid).toBe(true);
    const help = io();
    await runCli(["--help"], help);
    expect(help.out.join("")).toContain("policy <inspect|check|register-seat|grant-override|revoke-override>");
  });

  it("registers seats, grants, checks, and revokes overrides end to end", async () => {
    expect((await run(["policy", "register-seat", "--seat", "owner-1", "--role", "owner"])).code).toBe(0);
    expect((await run(["policy", "register-seat", "--seat", "book-1", "--role", "bookkeeper"])).code).toBe(0);

    const denied = await run(["policy", "check", "--seat", "book-1", "--model", "tier3-frontier-reasoning", "--workstation", "PC-02"]);
    expect(denied.code).toBe(3);
    expect(JSON.parse(denied.out)).toMatchObject({ code: "TIER_POLICY_DENIED", allowed: false });

    const granted = await run([
      "policy", "grant-override", "--seat", "book-1", "--tier", "frontier_reasoning", "--expires", future,
      "--granted-by", "owner-1", "--reason", "review crunch", "--client", "client-a",
    ]);
    expect(granted.code).toBe(0);
    expect(JSON.parse(granted.out)).toMatchObject({ granted: { overrideId: "ovr-1" } });

    const allowed = await run(["policy", "check", "--seat", "book-1", "--client", "client-a", "--model", "grok-3"]);
    expect(allowed.code).toBe(0);
    expect(JSON.parse(allowed.out)).toMatchObject({ allowed: true, appliedOverrideId: "ovr-1" });

    const leak = await run(["policy", "check", "--seat", "book-1", "--client", "client-b", "--model", "grok-3"]);
    expect(leak.code).toBe(3);

    const roleOnly = await run(["policy", "check", "--role", "manager", "--engagement", "eng-1"]);
    expect(roleOnly.code).toBe(3);

    const inspect = await run(["policy", "inspect", "--seat", "book-1"]);
    const view = JSON.parse(inspect.out) as { seats: unknown[]; overrides: { active: boolean }[]; auditEntries: number };
    expect(view.seats).toHaveLength(1);
    expect(view.overrides[0]?.active).toBe(true);
    expect(view.auditEntries).toBeGreaterThanOrEqual(3);

    const revoked = await run(["policy", "revoke-override", "--override", "ovr-1", "--revoked-by", "owner-1"]);
    expect(revoked.code).toBe(0);
    const after = await run(["policy", "check", "--seat", "book-1", "--client", "client-a", "--model", "grok-3"]);
    expect(after.code).toBe(3);
  });

  it("fails closed on bad usage, unauthorized grants, and unknown subcommands", async () => {
    expect((await run(["policy", "register-seat", "--seat", "x"])).code).toBe(1);
    expect((await run(["policy", "register-seat", "--seat", "x", "--role", "ceo"])).code).toBe(1);
    expect((await run(["policy", "grant-override", "--seat", "book-1"])).code).toBe(1);
    await run(["policy", "register-seat", "--seat", "book-1", "--role", "bookkeeper"]);
    const bad = await run([
      "policy", "grant-override", "--seat", "book-1", "--tier", "frontier_reasoning", "--expires", "tomorrow",
      "--granted-by", "book-1", "--reason", "x",
    ]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("ISO-8601");
    const unauth = await run([
      "policy", "grant-override", "--seat", "book-1", "--tier", "frontier_reasoning", "--expires", future,
      "--granted-by", "book-1", "--reason", "x", "--engagement", "eng-9",
    ]);
    expect(unauth.err).toContain("partner or owner");
    expect((await run(["policy", "revoke-override"])).code).toBe(1);
    expect((await run(["policy", "revoke-override", "--override", "ovr-9", "--granted-by", "book-1"])).code).toBe(1);
    const unknown = await run(["policy", "frobnicate"]);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("Unknown policy subcommand");
  });

  it("refuses to load a tampered audit chain or malformed state", async () => {
    await run(["policy", "register-seat", "--seat", "book-1", "--role", "bookkeeper"]);
    await run(["policy", "check", "--seat", "book-1", "--model", "grok-3"]);
    const raw = JSON.parse(await readFile(state, "utf8")) as { audit: { seatId: string }[] };
    const first = raw.audit[0];
    if (first) first.seatId = "owner-1";
    await writeFile(state, JSON.stringify(raw), "utf8");
    const tampered = await run(["policy", "inspect"]);
    expect(tampered.code).toBe(1);
    expect(tampered.err).toContain("hash chain");

    await writeFile(state, "[]", "utf8");
    expect((await run(["policy", "inspect"])).err).toContain("JSON object");
    await writeFile(state, "{not json", "utf8");
    expect((await run(["policy", "inspect"])).code).toBe(1);
  });

  it("loads role policies and overrides from a persisted state file", async () => {
    await writeFile(
      state,
      JSON.stringify({
        schemaVersion: 1,
        seats: [{ seatId: "s1", role: "staff_accountant" }],
        rolePolicies: { staff_accountant: { maxTier: "fast" }, bogus_role: { maxTier: "fast" }, manager: 7 },
        overrides: [{ overrideId: "ovr-3", seatId: "s1", maxTier: "standard", expiresAt: future, grantedBySeatId: "o", reason: "r", grantedAt: future }, { overrideId: "__proto__" }],
        audit: [],
      }),
      "utf8",
    );
    const engine = await loadPolicyState(state);
    expect(engine.getRolePolicies().get("staff_accountant")?.maxTier).toBe("fast");
    expect(engine.listOverrides().map((o) => o.overrideId)).toEqual(["ovr-3"]);
    await writeFile(state, JSON.stringify({ seats: "nope", rolePolicies: [], overrides: null }), "utf8");
    expect((await loadPolicyState(state)).listSeats()).toHaveLength(0);
    await writeFile(state, JSON.stringify({ seats: ["junk"] }), "utf8");
    await expect(loadPolicyState(state)).rejects.toThrow(/seatId/);
    const missing = await loadPolicyState(path.join(dir, "missing", "x.json"));
    expect(missing.listSeats()).toHaveLength(0);
  });

  it("surfaces unreadable state files as command failures", async () => {
    const r = await run(["policy", "inspect"]);
    expect(r.code).toBe(0);
    const streams = io();
    const code = await runCli(["policy", "inspect", "--state", dir], streams);
    expect(code).toBe(1);
  });

  it("refuses to load or overwrite a symlink policy state path", async () => {
    const real = path.join(dir, "real-policy.json");
    const link = path.join(dir, "link-policy.json");
    await writeFile(real, JSON.stringify({ schemaVersion: 1, seats: [], rolePolicies: {}, overrides: [], audit: [] }), "utf8");
    await symlink(real, link);
    const streams = io();
    expect(await runCli(["policy", "inspect", "--state", link], streams)).toBe(1);
    expect(streams.err.join("")).toMatch(/symlink/);
    const writeStreams = io();
    expect(await runCli(["policy", "register-seat", "--seat", "s1", "--role", "intern", "--state", link], writeStreams)).toBe(1);
  });
});
