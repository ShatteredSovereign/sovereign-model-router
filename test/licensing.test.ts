import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activateLicenseKey,
  DEFAULT_LICENSE_STATE_FILE,
  earlyAdopterUpdatesThrough,
  isAcceptedProductSku,
  isVersionEntitled,
  loadLicensePublicKey,
  loadLicenseStatus,
  MODEL_ROUTER_SKU,
  perpetualFallbackActive,
  SUITE_SKU,
  verifyLicenseEntitlement,
} from "../src/index.js";
import { addUtcMonths, isIsoDate, parseSemver, utcDayOf } from "../src/support/license-dates.js";
import { defaultSeatsForTier, resolveEntitlementTier, seatsAllowedForTier } from "../src/support/license-sku.js";
import { readLicenseKeyFile } from "../src/support/license-store.js";
import { whatsNewStatePathProblem } from "../src/whatsNewState.js";

interface TestKeys {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
  readonly pem: string;
}

function makeKeys(): TestKeys {
  const pair = generateKeyPairSync("ed25519");
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    pem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function signKey(privateKey: KeyObject, payload: Record<string, unknown>): string {
  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign(null, Buffer.from(`SOV1.${payloadPart}`, "ascii"), privateKey).toString("base64url");
  return `SOV1.${payloadPart}.${signature}`;
}

function basePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    licenseId: "lic-test-1",
    accountEmail: "buyer@example.com",
    productSku: MODEL_ROUTER_SKU,
    tier: "core",
    seats: 1,
    issuedAt: 1_767_225_600,
    expiresAt: null,
    kind: "paid",
    note: "secret-note",
    license_type: "perpetual_snapshot",
    entitled_through: null,
    snapshot_branch: "0.2",
    ...overrides,
  };
}

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "smr-license-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("offline Ed25519 license verification", () => {
  it("verifies a standalone sovereign-model-router key and strips PII", () => {
    const keys = makeKeys();
    const key = signKey(keys.privateKey, basePayload());
    const result = verifyLicenseEntitlement(key, keys.pem);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entitlement.productSku).toBe(MODEL_ROUTER_SKU);
    expect(result.entitlement.tier).toBe("core");
    expect(result.entitlement.seats).toBe(1);
    expect(result.entitlement.updatesThrough).toBe("2028-01-01");
    expect(JSON.stringify(result.entitlement)).not.toContain("buyer@example.com");
    expect(JSON.stringify(result.entitlement)).not.toContain("lic-test-1");
    expect(JSON.stringify(result.entitlement)).not.toContain("secret-note");
  });

  it("accepts the four signed-key bundle scales on the suite SKU", () => {
    const keys = makeKeys();
    const scales: ReadonlyArray<readonly [string, number, string]> = [
      ["core", 1, "core"],
      ["standard", 3, "standard"],
      ["complex", 3, "complex"],
      ["full-practice", 10, "full_practice"],
    ];
    for (const [tier, seats, expected] of scales) {
      const key = signKey(keys.privateKey, basePayload({ productSku: SUITE_SKU, tier, seats }));
      const result = verifyLicenseEntitlement(key, keys.publicKey);
      expect(result.ok, tier).toBe(true);
      if (!result.ok) continue;
      expect(result.entitlement.tier).toBe(expected);
      expect(result.entitlement.seats).toBe(seats);
    }
  });

  it("fails closed on malformed keys, bad signatures, bad payloads, and bad public keys", () => {
    const keys = makeKeys();
    const other = makeKeys();
    const valid = signKey(keys.privateKey, basePayload());
    expect(verifyLicenseEntitlement("not-a-key", keys.pem)).toEqual({ ok: false, reason: "malformed" });
    expect(verifyLicenseEntitlement(`SOV1.${"a".repeat(5000)}.${"b".repeat(86)}`, keys.pem).ok).toBe(false);
    expect(verifyLicenseEntitlement(valid, other.pem)).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyLicenseEntitlement(signKey(keys.privateKey, basePayload({ productSku: "other-sku" })), keys.pem)).toEqual({
      ok: false,
      reason: "invalid_payload",
    });
    expect(verifyLicenseEntitlement(valid, "not-a-public-key")).toEqual({ ok: false, reason: "bad_public_key" });
    const tampered = `${valid.slice(0, -2)}aa`;
    expect(verifyLicenseEntitlement(tampered, keys.pem).ok).toBe(false);
  });

  it("loads PEM, escaped PEM, SPKI DER, raw 32-byte keys, and KeyObjects", () => {
    const keys = makeKeys();
    const der = keys.publicKey.export({ type: "spki", format: "der" });
    const jwk = keys.publicKey.export({ format: "jwk" });
    const raw = Buffer.from(String(jwk.x), "base64url");
    expect(loadLicensePublicKey(keys.pem)?.asymmetricKeyType).toBe("ed25519");
    expect(loadLicensePublicKey(keys.pem.replace(/\n/g, "\\n"))?.asymmetricKeyType).toBe("ed25519");
    expect(loadLicensePublicKey(der.toString("base64"))?.asymmetricKeyType).toBe("ed25519");
    expect(loadLicensePublicKey(raw.toString("base64"))?.asymmetricKeyType).toBe("ed25519");
    expect(loadLicensePublicKey(keys.publicKey)?.asymmetricKeyType).toBe("ed25519");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(loadLicensePublicKey(rsa.publicKey)).toBeNull();
  });

  it("rejects seat counts above each scale ceiling, including Firm above 10", () => {
    const keys = makeKeys();
    expect(verifyLicenseEntitlement(signKey(keys.privateKey, basePayload({ seats: 2 })), keys.pem).ok).toBe(false);
    expect(verifyLicenseEntitlement(signKey(keys.privateKey, basePayload({
      productSku: SUITE_SKU,
      tier: "full_practice",
      seats: 11,
    })), keys.pem).ok).toBe(false);
  });

  it("honors the 2-year early-adopter window, Feb 29 clamp, and perpetual fallback", () => {
    expect(earlyAdopterUpdatesThrough(new Date(Date.UTC(2024, 1, 29)))).toBe("2026-02-28");
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2026-12-24")).toBe(true);
    expect(parseSemver("v0.2.1")).toEqual({ branch: "0.2", patch: 1 });
    expect(parseSemver("nope")).toBeNull();
    expect(utcDayOf(new Date(Date.UTC(2026, 11, 27)))).toBe("2026-12-27");
    expect(addUtcMonths(new Date(Date.UTC(2026, 0, 31)), 1).toISOString().slice(0, 10)).toBe("2026-02-28");

    const inWindow = {
      license_type: "perpetual_snapshot" as const,
      entitled_through: null,
      snapshot_branch: "0.2",
      updatesThrough: "2028-01-01",
    };
    expect(isVersionEntitled("2026-12-24", "0.2.0", inWindow)).toBe(true);
    const expired = { ...inWindow, updatesThrough: "2025-01-01" };
    expect(isVersionEntitled("2026-12-24", "0.2.0", expired)).toBe(false);
    expect(isVersionEntitled("2026-12-24", "0.2.1", expired)).toBe(true);
    expect(isVersionEntitled("2026-12-24", "0.3.0", expired)).toBe(false);
    expect(perpetualFallbackActive(expired, "2026-12-27")).toBe(true);
    expect(perpetualFallbackActive(inWindow, "2026-12-27")).toBe(false);
    expect(isVersionEntitled("bad", "0.2.0", inWindow)).toBe(false);
    expect(isVersionEntitled("2026-12-24", "nope", inWindow)).toBe(false);
    expect(isVersionEntitled("2026-06-01", "1.0.0", {
      license_type: "subscription",
      entitled_through: "2026-12-31",
      snapshot_branch: null,
    })).toBe(true);
    expect(isVersionEntitled("2027-01-01", "1.0.0", {
      license_type: "subscription",
      entitled_through: "2026-12-31",
      snapshot_branch: null,
    })).toBe(false);
    expect(isVersionEntitled("2026-12-24", "0.2.1", {
      license_type: "perpetual_snapshot",
      entitled_through: null,
      snapshot_branch: "0.2",
      updatesThrough: "2025-01-01",
      critical_patches: ["0.2.1"],
    })).toBe(true);
  });

  it("maps SKU aliases, default seats, and accepted product SKUs", () => {
    expect(isAcceptedProductSku(MODEL_ROUTER_SKU)).toBe(true);
    expect(isAcceptedProductSku(SUITE_SKU)).toBe(true);
    expect(isAcceptedProductSku("sovereign-payroll")).toBe(false);
    expect(resolveEntitlementTier("Personal")).toBe("core");
    expect(resolveEntitlementTier("business")).toBe("standard");
    expect(resolveEntitlementTier("solo-cpa")).toBe("complex");
    expect(resolveEntitlementTier("firm")).toBe("full_practice");
    expect(resolveEntitlementTier(12)).toBe("core");
    expect(defaultSeatsForTier("full_practice")).toBe(9);
    expect(defaultSeatsForTier("standard")).toBe(3);
    expect(seatsAllowedForTier("full_practice", 10)).toBe(true);
    expect(seatsAllowedForTier("core", 0)).toBe(false);
  });

  it("activates a valid key locally and reports status without a network call", async () => {
    const keys = makeKeys();
    const statePath = path.join(dir, DEFAULT_LICENSE_STATE_FILE);
    const key = signKey(keys.privateKey, basePayload({ productSku: SUITE_SKU, tier: "standard", seats: 3 }));
    const missing = await loadLicenseStatus(statePath, keys.pem);
    expect(missing.activated).toBe(false);
    const activated = await activateLicenseKey(statePath, key, keys.pem);
    expect(activated.ok).toBe(true);
    const stored = JSON.parse(await readFile(statePath, "utf8")) as { licenseKey: string; issuedAt: string };
    expect(stored.licenseKey).toBe(key);
    expect(stored.issuedAt).toBe("2026-01-01");
    expect(JSON.stringify(stored)).not.toContain("buyer@example.com");
    const status = await loadLicenseStatus(statePath, keys.pem);
    expect(status.activated).toBe(true);
    expect(status.entitlement?.tier).toBe("standard");
    const vault = path.join(dir, "vault", "license.json");
    expect(whatsNewStatePathProblem(vault)).not.toBeNull();
    expect((await activateLicenseKey(vault, key, keys.pem)).ok).toBe(false);
    expect((await loadLicenseStatus(vault, keys.pem)).reason).toBe("unsafe_path");
    const keyFile = path.join(dir, "license.key");
    await writeFile(keyFile, `${key}\n`, "utf8");
    expect(await readLicenseKeyFile(keyFile)).toBe(key);
    expect(await readLicenseKeyFile(path.join(dir, "missing.key"))).toBeNull();
    expect(await readLicenseKeyFile(vault)).toBeNull();
  });
});
