import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { CliIo } from "../src/types.js";

function makeIo(env: Record<string, string | undefined> = {}): CliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (t) => { out.push(t); },
    stderr: (t) => { err.push(t); },
    env,
  };
}

function signKey(privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"], payload: Record<string, unknown>): string {
  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign(null, Buffer.from(`SOV1.${payloadPart}`, "ascii"), privateKey).toString("base64url");
  return `SOV1.${payloadPart}.${signature}`;
}

let dir = "";
let pemPath = "";
let statePath = "";
let licenseKey = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "smr-license-cli-"));
  pemPath = path.join(dir, "license.pub");
  statePath = path.join(dir, "license.json");
  const pair = generateKeyPairSync("ed25519");
  await writeFile(pemPath, pair.publicKey.export({ type: "spki", format: "pem" }), "utf8");
  licenseKey = signKey(pair.privateKey, {
    licenseId: "lic-cli",
    accountEmail: "cli@example.com",
    productSku: "sovereign-model-router",
    tier: "core",
    seats: 1,
    issuedAt: 1_767_225_600,
    expiresAt: null,
    kind: "paid",
    license_type: "perpetual_snapshot",
    entitled_through: null,
    snapshot_branch: "0.2",
  });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("license CLI", () => {
  it("reports not activated, then activates and prints offline status", async () => {
    const missing = makeIo();
    expect(await runCli(["license", "status", "--public-key-file", pemPath, "--state", statePath], missing)).toBe(1);
    expect(missing.out.join("")).toContain("not activated");
    expect(missing.out.join("")).toContain("never phones home");

    const activate = makeIo();
    expect(await runCli([
      "license", "activate", "--key", licenseKey, "--public-key-file", pemPath, "--state", statePath, "--json",
    ], activate)).toBe(0);
    const activated = JSON.parse(activate.out.join("")) as { activated: boolean; phoneHome: boolean; productSku: string };
    expect(activated.activated).toBe(true);
    expect(activated.phoneHome).toBe(false);
    expect(activated.productSku).toBe("sovereign-model-router");

    const status = makeIo();
    expect(await runCli(["license", "status", "--public-key-file", pemPath, "--state", statePath], status)).toBe(0);
    expect(status.out.join("")).toContain("License: activated (offline Ed25519)");
    expect(status.out.join("")).toContain("Personal");
    expect(status.out.join("")).toContain("2-Year Early Adopter Update Guarantee");
  });

  it("accepts a positional key, a license file, and an env public key", async () => {
    const pem = await (await import("node:fs/promises")).readFile(pemPath, "utf8");
    const positional = makeIo({ SOVEREIGN_LICENSE_PUBLIC_KEY: pem });
    expect(await runCli(["license", "activate", licenseKey, "--state", statePath], positional)).toBe(0);

    const keyFile = path.join(dir, "key.txt");
    await writeFile(keyFile, licenseKey, "utf8");
    const fromFile = makeIo({ SOVEREIGN_LICENSE_PUBLIC_KEY: pem });
    expect(await runCli(["license", "activate", "--license-file", keyFile, "--state", path.join(dir, "other.json"), "--json"], fromFile)).toBe(0);
  });

  it("fails closed on missing public key, missing key, bad subcommand, and invalid signature", async () => {
    const noPub = makeIo();
    expect(await runCli(["license", "status", "--state", statePath], noPub)).toBe(1);
    expect(noPub.err.join("")).toContain("Missing license public key");

    const noKey = makeIo();
    expect(await runCli(["license", "activate", "--public-key-file", pemPath, "--state", statePath], noKey)).toBe(2);

    const badSub = makeIo();
    expect(await runCli(["license", "nope"], badSub)).toBe(2);

    const bad = makeIo();
    expect(await runCli([
      "license", "activate", "--key", "SOV1.aaaa.bbbb", "--public-key-file", pemPath, "--state", statePath,
    ], bad)).toBe(1);
    expect(bad.err.join("")).toContain("License activation failed");
  });
});
