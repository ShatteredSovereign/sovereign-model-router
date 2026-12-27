import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activateLicenseKey,
  deactivateLicenseKey,
  decodeCanonicalRawPublicKey,
  EMBEDDED_LICENSE_PUBLIC_KEY,
  embeddedLicensePublicKeyBytes,
  embeddedLicensePublicKeySha256,
  loadLicensePublicKey,
  loadLicenseStatus,
  rawEd25519PublicKeyToSpki,
  resolveLicensePublicKey,
  verifyLicenseEntitlement,
} from "../src/index.js";
import { startRouterUiServer, type RouterUiServerHandle } from "../src/ui/server.js";

function signPayload(privateKey: KeyObject, payload: Record<string, unknown>): string {
  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign(null, Buffer.from(`SOV1.${payloadPart}`, "ascii"), privateKey).toString("base64url");
  return `SOV1.${payloadPart}.${signature}`;
}

async function postLicense(
  origin: string,
  handle: RouterUiServerHandle,
  licenseKey: string,
): Promise<Response> {
  return fetch(`${origin}/api/license`, {
    method: "POST",
    headers: {
      origin,
      "x-smr-token": handle.token,
      "x-csrf-token": handle.csrfToken,
      "content-type": "application/json",
    },
    body: JSON.stringify({ licenseKey }),
  });
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    licenseId: "lic-act",
    accountEmail: "buyer@example.com",
    productSku: "sovereign-model-router",
    tier: "core",
    seats: 1,
    modules: ["sovereign-model-router"],
    issuedAt: 1_767_225_600,
    expiresAt: null,
    license_type: "perpetual_snapshot",
    entitled_through: null,
    snapshot_branch: "0.2",
    ...overrides,
  };
}

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "smr-license-act-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("embedded license public key", () => {
  it("embeds the production key, converts SPKI, and honors file then env overrides", async () => {
    expect(EMBEDDED_LICENSE_PUBLIC_KEY).toBe("_iYZmfKxGXABBr_iJ0CnDiTjaQaJOW7SZn9J50yg6LQ");
    const raw = embeddedLicensePublicKeyBytes();
    expect(raw.length).toBe(32);
    const spki = rawEd25519PublicKeyToSpki(raw);
    expect(spki.subarray(0, 12).toString("hex")).toBe("302a300506032b6570032100");
    expect(loadLicensePublicKey(EMBEDDED_LICENSE_PUBLIC_KEY)?.asymmetricKeyType).toBe("ed25519");
    expect(embeddedLicensePublicKeySha256()).toHaveLength(64);
    expect(() => rawEd25519PublicKeyToSpki(Buffer.alloc(16))).toThrow(/32 bytes/);
    expect(() => decodeCanonicalRawPublicKey("abc")).toThrow(/canonical 32-byte/);
    expect(decodeCanonicalRawPublicKey(EMBEDDED_LICENSE_PUBLIC_KEY).length).toBe(32);
    expect(await resolveLicensePublicKey()).toBe(EMBEDDED_LICENSE_PUBLIC_KEY);
    const pair = generateKeyPairSync("ed25519");
    const rawPub = String(pair.publicKey.export({ format: "jwk" }).x);
    expect(await resolveLicensePublicKey(undefined, rawPub)).toBe(rawPub);
    expect(await resolveLicensePublicKey(undefined, "  ")).toBe(EMBEDDED_LICENSE_PUBLIC_KEY);
    const file = path.join(dir, "pub.txt");
    await writeFile(file, `  ${rawPub}\n`, "utf8");
    expect(await resolveLicensePublicKey(file, "env-should-lose")).toBe(rawPub);
    expect(await resolveLicensePublicKey(path.join(dir, "missing.txt"), rawPub)).toBeNull();
    await writeFile(path.join(dir, "empty.txt"), "   \n", "utf8");
    expect(await resolveLicensePublicKey(path.join(dir, "empty.txt"))).toBeNull();
    expect(await resolveLicensePublicKey(path.join(dir, "vault", "pub.txt"))).toBeNull();
  });

  it("rejects a test-signed token against the embedded production key", () => {
    const pair = generateKeyPairSync("ed25519");
    const key = signPayload(pair.privateKey, payload());
    expect(verifyLicenseEntitlement(key, EMBEDDED_LICENSE_PUBLIC_KEY)).toEqual({ ok: false, reason: "bad_signature" });
  });
});

describe("PII-free license activation store", () => {
  it("activates, stores no email, deactivates, and rejects tampering", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const state = path.join(dir, "license-activation.json");
    const key = signPayload(pair.privateKey, payload());
    expect((await loadLicenseStatus(state, pem)).status).toBe("community");
    expect((await activateLicenseKey(state, key, pem)).ok).toBe(true);
    const stored = await readFile(state, "utf8");
    expect(stored).toContain(key);
    expect(stored).not.toContain("buyer@example.com");
    expect(stored).not.toContain("accountEmail");
    expect(stored).toContain("\"updatesUntil\"");
    expect(stored).toContain("\"issuedAt\"");
    expect(stored).toContain("\"activatedAt\"");
    const status = await loadLicenseStatus(state, pem);
    expect(status.activated).toBe(true);
    expect(status.modules).toEqual(["sovereign-model-router"]);
    expect(await deactivateLicenseKey(state)).toBe(true);
    expect((await loadLicenseStatus(state, pem)).status).toBe("community");
    expect(await deactivateLicenseKey(path.join(dir, "vault", "license-activation.json"))).toBe(false);
    await writeFile(state, `${JSON.stringify({ licenseKey: key, keyFingerprint: "deadbeefdeadbeef" })}\n`, "utf8");
    expect((await loadLicenseStatus(state, pem)).status).toBe("tampered");
  });
});

describe("CSRF-protected /api/license", () => {
  it("activates and deactivates with CSRF and rejects missing tokens and invalid keys", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const key = signPayload(pair.privateKey, payload({ productSku: "sovereign-suite", tier: "complex", seats: 3 }));
    const handle: RouterUiServerHandle = await startRouterUiServer({
      port: 0,
      uiStatePath: path.join(dir, "ui.json"),
      licenseStatePath: path.join(dir, "license-activation.json"),
      publicKey: pem,
      changelogMarkdown: "",
    });
    try {
      const origin = `http://127.0.0.1:${String(handle.port)}`;
      const before = await (await fetch(`${origin}/api/license`, { headers: { "x-smr-token": handle.token } })).json() as { status: string };
      expect(before.status).toBe("community");
      const denied = await fetch(`${origin}/api/license`, {
        method: "POST",
        headers: { origin, "x-smr-token": handle.token, "content-type": "application/json" },
        body: JSON.stringify({ licenseKey: key }),
      });
      expect(denied.status).toBe(403);
      const cross = await fetch(`${origin}/api/license`, {
        method: "POST",
        headers: {
          origin: "http://evil.example",
          "x-smr-token": handle.token,
          "x-csrf-token": handle.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ licenseKey: key }),
      });
      expect(cross.status).toBe(403);
      const act = await fetch(`${origin}/api/license`, {
        method: "POST",
        headers: {
          origin,
          "x-smr-token": handle.token,
          "x-csrf-token": handle.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ licenseKey: key }),
      });
      expect(act.status).toBe(200);
      const activated = await act.json() as { activated: boolean; seats: number };
      expect(activated.activated).toBe(true);
      expect(activated.seats).toBe(3);
      expect(JSON.stringify(activated)).not.toContain(key);
      expect(JSON.stringify(activated)).not.toContain("buyer@example.com");
      const bad = await postLicense(origin, handle, "SOV1.bad.sig");
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe("That license key is not a valid SOV1 key.");
      const otherPair = generateKeyPairSync("ed25519");
      const badSig = await postLicense(origin, handle, signPayload(otherPair.privateKey, payload()));
      expect(badSig.status).toBe(400);
      expect(((await badSig.json()) as { error: string }).error).toBe("That license key did not verify for this install.");
      const invalid = await postLicense(origin, handle, signPayload(pair.privateKey, payload({ productSku: "not-this-product" })));
      expect(invalid.status).toBe(400);
      expect(((await invalid.json()) as { error: string }).error).toBe("That license key is not valid for sovereign-model-router.");
      const cleared = await fetch(`${origin}/api/license`, {
        method: "DELETE",
        headers: { origin, "x-smr-token": handle.token, "x-csrf-token": handle.csrfToken, "content-type": "application/json" },
        body: "{}",
      });
      expect(cleared.status).toBe(200);
      expect(((await cleared.json()) as { status: string }).status).toBe("community");
    } finally {
      await handle.close();
    }
  });

  it("returns a clear error when the UI public key cannot be loaded", async () => {
    const handle = await startRouterUiServer({
      cwd: dir,
      publicKey: "not-a-key",
      changelogMarkdown: "",
    });
    try {
      const origin = `http://127.0.0.1:${String(handle.port)}`;
      const pair = generateKeyPairSync("ed25519");
      const failed = await postLicense(origin, handle, signPayload(pair.privateKey, payload()));
      expect(failed.status).toBe(400);
      expect(((await failed.json()) as { error: string }).error).toBe("The license public key could not be loaded.");
    } finally {
      await handle.close();
    }
  });

  it("uses the embedded production key when the UI starts with no override", async () => {
    const handle = await startRouterUiServer({
      cwd: dir,
      changelogMarkdown: "",
    });
    try {
      const origin = `http://127.0.0.1:${String(handle.port)}`;
      const status = await (await fetch(`${origin}/api/license`, { headers: { "x-smr-token": handle.token } })).json() as {
        status: string;
        phoneHome: boolean;
      };
      expect(status.status).toBe("community");
      expect(status.phoneHome).toBe(false);
    } finally {
      await handle.close();
    }
  });
});
