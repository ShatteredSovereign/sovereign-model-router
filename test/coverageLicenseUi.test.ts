import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { isVersionEntitled, perpetualFallbackActive, verifyLicenseEntitlement } from "../src/index.js";
import { isIsoDate, parseSemver } from "../src/support/license-dates.js";
import { toEntitlement } from "../src/support/license-payload.js";
import { defaultSeatsForTier, resolveEntitlementTier, seatsAllowedForTier } from "../src/support/license-sku.js";
import { activateLicenseKey, loadLicenseStatus, readLicenseKeyFile } from "../src/support/license-store.js";
import { isSameOriginRequest, readCsrfToken, readSessionToken } from "../src/ui/csrf.js";
import { parseJsonObject } from "../src/ui/httpUtil.js";
import { licensePayload } from "../src/ui/runtime.js";
import { startRouterUiServer, type RouterUiServerHandle } from "../src/ui/server.js";
import { applyPolicyUpdate, applyProviderUpdate, emptyUiState, loadUiState, saveUiState } from "../src/ui/state.js";
import type { CliIo } from "../src/types.js";

function signRaw(privateKey: KeyObject, payloadPart: string): string {
  const signature = sign(null, Buffer.from(`SOV1.${payloadPart}`, "ascii"), privateKey).toString("base64url");
  return `SOV1.${payloadPart}.${signature}`;
}

function signPayload(privateKey: KeyObject, payload: Record<string, unknown>): string {
  return signRaw(privateKey, Buffer.from(JSON.stringify(payload), "utf8").toString("base64url"));
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    licenseId: "lic-cov",
    accountEmail: "cov@example.com",
    productSku: "sovereign-model-router",
    tier: "core",
    issuedAt: 1_767_225_600,
    expiresAt: null,
    ...overrides,
  };
}

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "smr-cov-ui-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("license and UI coverage gaps", () => {
  it("covers remaining entitlement, payload, SKU, and verify branches", () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(isIsoDate(12)).toBe(false);
    expect(parseSemver(12)).toBeNull();
    expect(resolveEntitlementTier("unknown-scale")).toBe("core");
    expect(defaultSeatsForTier("core")).toBe(1);
    expect(defaultSeatsForTier("complex")).toBe(3);
    expect(seatsAllowedForTier("standard", 1.5)).toBe(false);

    expect(isVersionEntitled("2026-12-24", "0.2.0", {
      license_type: "perpetual_snapshot",
      entitled_through: "not-a-date",
      snapshot_branch: "0.2",
    })).toBe(false);
    expect(isVersionEntitled("2026-12-24", "0.2.0", {
      license_type: "subscription",
      entitled_through: null,
      snapshot_branch: null,
    })).toBe(true);
    expect(perpetualFallbackActive({
      license_type: "subscription",
      entitled_through: null,
      snapshot_branch: null,
    }, "2026-12-27")).toBe(false);
    expect(perpetualFallbackActive({
      license_type: "perpetual_snapshot",
      entitled_through: null,
      snapshot_branch: null,
    }, "bad")).toBe(false);
    expect(perpetualFallbackActive({
      license_type: "perpetual_snapshot",
      entitled_through: null,
      snapshot_branch: null,
      updatesThrough: "nope",
    }, "2026-12-27")).toBe(false);
    expect(perpetualFallbackActive({
      license_type: "perpetual_snapshot",
      entitled_through: null,
      snapshot_branch: null,
    }, "2026-12-27")).toBe(true);

    expect(toEntitlement(payload({ license_type: "community" }))).toBeNull();
    expect(toEntitlement(payload({ licenseId: 1 }))).toBeNull();
    const omittedType = toEntitlement(payload());
    expect(omittedType?.license_type).toBe("perpetual_snapshot");
    const sub = toEntitlement(payload({ expiresAt: 1_800_000_000 }));
    expect(sub?.license_type).toBe("subscription");
    expect(sub?.entitled_through).toBe("2027-01-15");
    expect(toEntitlement(payload({ entitled_through: "2027-06-01", license_type: "subscription" }))?.entitled_through).toBe("2027-06-01");
    expect(toEntitlement(payload({ entitled_through: "nope" }))).toBeNull();
    expect(toEntitlement(payload({ expiresAt: Number.MAX_SAFE_INTEGER }))).toBeNull();
    expect(toEntitlement(payload({ snapshot_branch: "bad" }))).toBeNull();
    expect(toEntitlement(payload({ snapshot_branch: null }))?.snapshot_branch).toBeNull();
    const withPatches = toEntitlement(payload({ critical_patches: ["0.2.1", "nope", 3] }));
    expect(withPatches?.critical_patches).toEqual(["0.2.1"]);
    expect(toEntitlement(payload({ updatesThrough: "2028-06-01" }))?.updatesThrough).toBe("2028-06-01");
    expect(toEntitlement(payload({ updatesThrough: null }))?.updatesThrough).toBeNull();
    expect(toEntitlement(payload({ updatesThrough: "bad" }))).toBeNull();
    expect(toEntitlement(payload({ issuedAt: 253_402_300_800 }))).toBeNull();
    expect(toEntitlement(payload({ seats: 1, tier: "standard" }))?.seats).toBe(1);
    expect(toEntitlement(payload({ productSku: " sovereign-suite ", tier: "firm" }))?.tier).toBe("full_practice");

    const arrayPayload = Buffer.from("[]", "utf8").toString("base64url");
    expect(verifyLicenseEntitlement(signRaw(pair.privateKey, arrayPayload), pem)).toEqual({ ok: false, reason: "invalid_payload" });
    const badJson = Buffer.from("{", "utf8").toString("base64url");
    expect(verifyLicenseEntitlement(signRaw(pair.privateKey, badJson), pem)).toEqual({ ok: false, reason: "invalid_payload" });
    expect(verifyLicenseEntitlement(`SOV1.${"a".repeat(20)}.${"b".repeat(10)}`, pem).ok).toBe(false);
    expect(verifyLicenseEntitlement(`SOV1.$$$.${"a".repeat(86)}`, pem).ok).toBe(false);
    expect(verifyLicenseEntitlement(signPayload(pair.privateKey, payload({ license_type: "perpetual_snapshot" })), pem).ok).toBe(true);
  });

  it("covers license store failure paths and CLI text/json branches", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const pemPath = path.join(dir, "pub.pem");
    await writeFile(pemPath, pem, "utf8");
    const key = signPayload(pair.privateKey, payload({ license_type: "perpetual_snapshot", snapshot_branch: "0.2" }));
    const badState = path.join(dir, "bad.json");
    await writeFile(badState, "{", "utf8");
    expect((await loadLicenseStatus(badState, pem)).activated).toBe(false);
    expect((await loadLicenseStatus(badState, pem)).status).toBe("tampered");
    const emptyKey = path.join(dir, "empty.key");
    await writeFile(emptyKey, "  \n", "utf8");
    expect(await readLicenseKeyFile(emptyKey)).toBeNull();
    const dirState = path.join(dir, "as-dir");
    await mkdir(dirState);
    expect((await activateLicenseKey(dirState, key, pem)).ok).toBe(false);
    const storedBad = path.join(dir, "stored.json");
    await writeFile(storedBad, `${JSON.stringify({ licenseKey: "SOV1.aaaa.bbbb" })}\n`, "utf8");
    expect((await loadLicenseStatus(storedBad, pem)).reason).toBe("malformed");

    const out: string[] = [];
    const err: string[] = [];
    const io: CliIo = { stdout: (t) => out.push(t), stderr: (t) => err.push(t), cwd: dir };
    const state = path.join(dir, "lic.json");
    expect(await runCli(["license", "activate", "--key", key, "--public-key-file", pemPath, "--state", state], io)).toBe(0);
    expect(out.join("")).toContain("License: activated");
    out.length = 0;
    expect(await runCli(["license", "status", "--public-key-file", pemPath, "--state", state, "--json"], io)).toBe(0);
    expect(JSON.parse(out.join("")).activated).toBe(true);
    const missingFile = { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) };
    expect(await runCli(["license", "activate", "--license-file", path.join(dir, "nope.key"), "--public-key-file", pemPath, "--state", state], missingFile)).toBe(2);
    expect(await runCli(["license"], missingFile)).toBe(2);
    expect(await runCli(["help", "license", "status"], missingFile)).toBe(0);
    expect(await runCli(["help", "license", "deactivate"], missingFile)).toBe(0);
    expect(await runCli(["license", "deactivate", "--state", path.join(dir, "missing-act.json")], missingFile)).toBe(0);
    expect(await runCli(["license", "status", "--help", "extra"], missingFile)).toBe(2);
  });

  it("covers CSRF cookie/bearer parsing and UI state edge cases", async () => {
    const reqCookie = { headers: { cookie: "other=1; smr_session=abc; flag" } } as unknown as IncomingMessage;
    expect(readSessionToken(reqCookie, new URL("http://127.0.0.1/"))).toBe("abc");
    const reqBearer = { headers: { authorization: "Bearer tok" } } as unknown as IncomingMessage;
    expect(readSessionToken(reqBearer, new URL("http://127.0.0.1/?token="))).toBe("tok");
    const reqNone = { headers: { authorization: "Basic x" } } as unknown as IncomingMessage;
    expect(readSessionToken(reqNone, new URL("http://127.0.0.1/"))).toBeUndefined();
    expect(readCsrfToken({ headers: {} } as IncomingMessage, "body-csrf")).toBe("body-csrf");
    expect(isSameOriginRequest({ headers: { origin: "" } } as unknown as IncomingMessage, "http://127.0.0.1:1")).toBe(false);
    expect(isSameOriginRequest({ headers: { referer: "http://127.0.0.1:1/app" } } as unknown as IncomingMessage, "http://127.0.0.1:1")).toBe(true);
    expect(parseJsonObject("{")).toBeNull();
    expect(licensePayload({
      activated: false,
      entitlement: null,
      reason: null,
      status: "community",
      seats: null,
      modules: [],
      updatesUntil: null,
      issuedAt: null,
      activatedAt: null,
      keyFingerprint: null,
      notice: "This app never phones home. After the update window, the perpetual offline fallback stays active.",
    })).toMatchObject({ activated: false, reason: "not_activated", phoneHome: false });

    const vault = path.join(dir, "vault", "ui.json");
    expect(await loadUiState(vault)).toEqual(emptyUiState());
    const weird = path.join(dir, "weird.json");
    await writeFile(weird, "[]\n", "utf8");
    expect(await loadUiState(weird)).toEqual(emptyUiState());
    const rich = path.join(dir, "rich.json");
    await writeFile(rich, `${JSON.stringify({
      providers: { openai: { apiKey: "short" }, anthropic: { apiKey: "sk-ant-123456" }, gemini: "nope" },
      policy: { sessionCapCents: -1, tierBudgetsCents: [1, 2], failureThreshold: 0 },
      ledger: { callCount: 2, totalCostCents: 9, byProvider: { openai: 9, bad: -1, skip: "x", constructor: 1 } },
    })}\n`, "utf8");
    const loaded = await loadUiState(rich);
    expect(loaded.providers.openai).toBeUndefined();
    expect(loaded.providers.anthropic?.apiKey).toBe("sk-ant-123456");
    expect(loaded.ledger.byProvider["openai"]).toBe(9);
    const kept = applyProviderUpdate(loaded, { anthropic: 12, openai: "tiny" });
    expect(kept.providers.anthropic?.apiKey).toBe("sk-ant-123456");
    const policy = applyPolicyUpdate(loaded, { dailyCapCents: 5 });
    expect(policy.policy.dailyCapCents).toBe(5);
    const asDir = path.join(dir, "ui-dir");
    await mkdir(asDir);
    expect(await saveUiState(asDir, emptyUiState())).toBe(false);
  });

  it("covers UI routes without a public key, cookie auth, bad bodies, and shutdown races", async () => {
    const handle = await startRouterUiServer({
      cwd: `${dir}/`,
      changelogMarkdown: "## [0.2.0] - 2026-12-24\n",
    });
    try {
      const origin = `http://127.0.0.1:${String(handle.port)}`;
      const bounced = await fetch(handle.url, { redirect: "manual" });
      const cookie = bounced.headers.get("set-cookie") ?? "";
      const home = await fetch(`${origin}/`, { headers: { cookie } });
      expect(home.status).toBe(200);
      const missing = await fetch(`${origin}/api/license`, { headers: { cookie } });
      expect(await missing.json()).toMatchObject({ status: "community", phoneHome: false });
      const activate = await fetch(`${origin}/api/license`, {
        method: "POST",
        headers: { cookie, origin, "x-csrf-token": handle.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({ key: "x" }),
      });
      expect(activate.status).toBe(400);
      const badJson = await fetch(`${origin}/api/policy`, {
        method: "POST",
        headers: { cookie, origin, "x-csrf-token": handle.csrfToken, "content-type": "application/json" },
        body: "{",
      });
      expect(badJson.status).toBe(400);
      const unknown = await fetch(`${origin}/api/nope`, {
        method: "POST",
        headers: { cookie, origin, "x-csrf-token": handle.csrfToken, "content-type": "application/json" },
        body: "{}",
      });
      expect(unknown.status).toBe(404);
      const missingGet = await fetch(`${origin}/missing`, { headers: { cookie } });
      expect(missingGet.status).toBe(404);
      const unauthPost = await fetch(`${origin}/api/policy`, { method: "POST", headers: { origin }, body: "{}" });
      expect(unauthPost.status).toBe(401);
      const huge = await fetch(`${origin}/api/policy`, {
        method: "POST",
        headers: { cookie, origin, "x-csrf-token": handle.csrfToken, "content-type": "application/json" },
        body: `{"x":"${"a".repeat(300_000)}"}`,
      });
      expect(huge.status).toBe(400);
      const bodyCsrf = await fetch(`${origin}/api/updates/check`, {
        method: "POST",
        headers: { cookie, referer: `${origin}/`, "content-type": "application/json" },
        body: JSON.stringify({ csrf: handle.csrfToken }),
      });
      expect(bodyCsrf.status).toBe(200);
      await handle.close();
      await handle.close().catch(() => undefined);
    } finally {
      await handle.close().catch(() => undefined);
    }
  });

  it("covers UI license activate failure and GET license before activation", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const handle: RouterUiServerHandle = await startRouterUiServer({
      port: 0,
      uiStatePath: path.join(dir, "ui.json"),
      licenseStatePath: path.join(dir, "license.json"),
      publicKey: pem,
      changelogMarkdown: "",
    });
    try {
      const origin = `http://127.0.0.1:${String(handle.port)}`;
      const status = await fetch(`${origin}/api/license`, { headers: { "x-smr-token": handle.token } });
      expect(await status.json()).toMatchObject({ activated: false });
      const bad = await fetch(`${origin}/api/license/activate`, {
        method: "POST",
        headers: {
          origin,
          "x-smr-token": handle.token,
          "x-csrf-token": handle.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(bad.status).toBe(400);
    } finally {
      await handle.close();
    }
  });

  it("covers ui CLI default port, public key file, invalid port text, and SIGINT hold", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pemPath = path.join(dir, "pub.pem");
    await writeFile(pemPath, pair.publicKey.export({ type: "spki", format: "pem" }), "utf8");
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIo = {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      cwd: dir,
      env: { CI: "true", SOVEREIGN_LICENSE_PUBLIC_KEY: "  " },
      changelogMarkdown: "## [0.2.0] - 2026-12-24\n",
      uiOnStarted: () => {
        setImmediate(() => {
          process.emit("SIGINT");
        });
      },
    };
    expect(await runCli(["ui", "--public-key-file", pemPath], io)).toBe(0);
    expect(out.join("")).toContain("127.0.0.1");
    const badPort: CliIo = { stdout: (t) => out.push(t), stderr: (t) => err.push(t), uiHoldUntilStop: async () => undefined };
    expect(await runCli(["ui", "--port", "abc", "--no-open"], badPort)).toBe(2);
    const envKey: string[] = [];
    expect(await runCli(["ui", "--no-open"], {
      stdout: (t) => envKey.push(t),
      stderr: (t) => err.push(t),
      cwd: dir,
      env: { CI: "1", SOVEREIGN_LICENSE_PUBLIC_KEY: pair.publicKey.export({ type: "spki", format: "pem" }).toString() },
      uiHoldUntilStop: async () => undefined,
    })).toBe(0);
  });
});
