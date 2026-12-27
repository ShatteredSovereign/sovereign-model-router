import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { EMBEDDED_LICENSE_PUBLIC_KEY } from "../src/index.js";
import type { CliIo } from "../src/types.js";

function makeIo(env: Record<string, string | undefined> = {}, extra: Partial<CliIo> = {}): CliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (t) => { out.push(t); },
    stderr: (t) => { err.push(t); },
    env,
    cwd: dir,
    ...extra,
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
  statePath = path.join(dir, "license-activation.json");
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
  it("reports Community / Free, then activates, reports status, and deactivates", async () => {
    const missing = makeIo();
    expect(await runCli(["license", "status", "--public-key-file", pemPath, "--state", statePath], missing)).toBe(0);
    expect(missing.out.join("")).toContain("Community / Free");
    expect(missing.out.join("")).toContain("never phones home");

    const activate = makeIo();
    expect(await runCli([
      "license", "activate", "--key", licenseKey, "--public-key-file", pemPath, "--state", statePath, "--json",
    ], activate)).toBe(0);
    const activated = JSON.parse(activate.out.join("")) as { activated: boolean; phoneHome: boolean; productSku: string };
    expect(activated.activated).toBe(true);
    expect(activated.phoneHome).toBe(false);
    expect(activated.productSku).toBe("sovereign-model-router");
    const stored = await readFile(statePath, "utf8");
    expect(stored).toContain(licenseKey);
    expect(stored).not.toContain("cli@example.com");
    expect(stored).not.toContain("accountEmail");

    const status = makeIo();
    expect(await runCli(["license", "status", "--public-key-file", pemPath, "--state", statePath], status)).toBe(0);
    expect(status.out.join("")).toContain("License: activated (offline Ed25519)");
    expect(status.out.join("")).toContain("Personal");
    expect(status.out.join("")).toContain("2-Year Early Adopter Update Guarantee");

    const cleared = makeIo();
    expect(await runCli(["license", "deactivate", "--public-key-file", pemPath, "--state", statePath, "--json"], cleared)).toBe(0);
    expect(JSON.parse(cleared.out.join("")).activated).toBe(false);
  });

  it("accepts a positional key, a license file, --file, --stdin, and an env public key", async () => {
    const pem = await (await import("node:fs/promises")).readFile(pemPath, "utf8");
    const positional = makeIo({ SOVEREIGN_LICENSE_PUBLIC_KEY: pem });
    expect(await runCli(["license", "activate", licenseKey, "--state", statePath], positional)).toBe(0);

    const keyFile = path.join(dir, "key.txt");
    await writeFile(keyFile, licenseKey, "utf8");
    const fromFile = makeIo({ SOVEREIGN_LICENSE_PUBLIC_KEY: pem });
    expect(await runCli(["license", "activate", "--license-file", keyFile, "--state", path.join(dir, "other.json"), "--json"], fromFile)).toBe(0);
    const fromFileFlag = makeIo({ SOVEREIGN_LICENSE_PUBLIC_KEY: pem });
    expect(await runCli(["license", "activate", "--file", keyFile, "--state", path.join(dir, "file.json")], fromFileFlag)).toBe(0);
    const fromStdin = makeIo({ SOVEREIGN_LICENSE_PUBLIC_KEY: pem }, { readStdin: async () => `${licenseKey}\n` });
    expect(await runCli(["license", "activate", "--stdin", "--state", path.join(dir, "stdin.json")], fromStdin)).toBe(0);
    const fromPath = makeIo({ SOVEREIGN_LICENSE_PUBLIC_KEY: pem });
    expect(await runCli(["license", "activate", keyFile, "--state", path.join(dir, "path.json")], fromPath)).toBe(0);
  });

  it("uses the embedded production key by default and still fails closed on bad input", async () => {
    const status = makeIo();
    expect(await runCli(["license", "status", "--state", statePath], status)).toBe(0);
    expect(status.out.join("")).toContain("Community / Free");
    expect(EMBEDDED_LICENSE_PUBLIC_KEY).toBe("_iYZmfKxGXABBr_iJ0CnDiTjaQaJOW7SZn9J50yg6LQ");

    const embeddedActivate = makeIo();
    expect(await runCli(["license", "activate", "--key", licenseKey, "--state", statePath], embeddedActivate)).toBe(1);
    expect(embeddedActivate.err.join("")).toContain("bad_signature");

    const noKey = makeIo();
    expect(await runCli(["license", "activate", "--public-key-file", pemPath, "--state", statePath], noKey)).toBe(2);

    const badSub = makeIo();
    expect(await runCli(["license", "nope"], badSub)).toBe(2);

    const bad = makeIo();
    expect(await runCli([
      "license", "activate", "--key", "SOV1.aaaa.bbbb", "--public-key-file", pemPath, "--state", statePath,
    ], bad)).toBe(1);
    expect(bad.err.join("")).toContain("License activation failed");

    const missingPub = makeIo();
    expect(await runCli(["license", "status", "--public-key-file", path.join(dir, "missing.pub"), "--state", statePath], missingPub)).toBe(1);
    expect(missingPub.err.join("")).toContain("Could not read --public-key-file");

    const emptyStdin = makeIo({}, { readStdin: async () => "  \n" });
    expect(await runCli(["license", "activate", "--stdin", "--public-key-file", pemPath, "--state", statePath], emptyStdin)).toBe(2);
    const noStdin = makeIo();
    expect(await runCli(["license", "activate", "--stdin", "--public-key-file", pemPath, "--state", statePath], noStdin)).toBe(2);

    const cwdStatus = makeIo();
    expect(await runCli(["license", "status"], cwdStatus)).toBe(0);
    expect(cwdStatus.out.join("")).toContain("Community / Free");
  });
});
