/**
 * Offline Ed25519 license key verification (zero network, zero telemetry).
 *
 * License keys use the infinitesystems.org format `SOV1.<payload>.<signature>`:
 * the payload is base64url JSON and the signature is Ed25519 over the ASCII text
 * `SOV1.<payload>`. Only the public key is needed, so verification never
 * contacts a server.
 *
 * @packageDocumentation
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { rawEd25519PublicKeyToSpki } from "./license-public-key.js";
import { toEntitlement, type LicenseEntitlement } from "./license-payload.js";

export { isIsoDate, earlyAdopterUpdatesThrough } from "./license-dates.js";
export {
  isVersionEntitled,
  perpetualFallbackActive,
  type EntitlementTier,
  type LicenseType,
  type PaidLicenseType,
  type VersionEntitlement,
} from "./entitlement-rules.js";
export type { LicenseEntitlement } from "./license-payload.js";
export {
  MODEL_ROUTER_SKU,
  SUITE_SKU,
  SCALE_LABELS,
  SCALE_MAX_SEATS,
  isAcceptedProductSku,
} from "./license-sku.js";

export const LICENSE_PREFIX = "SOV1";
const MAX_KEY_LENGTH = 4096;
const SIGNATURE_BYTES = 64;
const RAW_PUBLIC_KEY_BYTES = 32;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** Why a license key failed offline verification. */
export type LicenseVerifyFailure = "malformed" | "bad_signature" | "invalid_payload" | "bad_public_key";

/** Result of offline license verification. */
export type LicenseVerifyResult =
  | { readonly ok: true; readonly entitlement: LicenseEntitlement }
  | { readonly ok: false; readonly reason: LicenseVerifyFailure };

function ed25519OrNull(key: KeyObject): KeyObject | null {
  return key.type === "public" && key.asymmetricKeyType === "ed25519" ? key : null;
}

function publicKeyFromRaw(bytes: Buffer): KeyObject {
  return createPublicKey({ key: rawEd25519PublicKeyToSpki(bytes), format: "der", type: "spki" });
}

function decodePublicKeyBytes(text: string): Buffer {
  if (BASE64URL.test(text) && !text.includes("+") && !text.includes("/")) {
    return Buffer.from(text, "base64url");
  }
  return Buffer.from(text, "base64");
}

function publicKeyFromText(text: string): KeyObject {
  if (text.includes("-----BEGIN")) return createPublicKey(text);
  const bytes = decodePublicKeyBytes(text);
  if (bytes.length === RAW_PUBLIC_KEY_BYTES) return publicKeyFromRaw(bytes);
  return createPublicKey({ key: bytes, format: "der", type: "spki" });
}

/** Loads an Ed25519 public key from PEM, base64/base64url SPKI DER, the raw 32 bytes, or a KeyObject. */
export function loadLicensePublicKey(value: string | KeyObject): KeyObject | null {
  try {
    if (typeof value !== "string") return ed25519OrNull(value);
    return ed25519OrNull(publicKeyFromText(value.trim().replace(/\\n/g, "\n")));
  } catch {
    // intentional-fallback: an unreadable public key means no license can be verified (fail closed).
    return null;
  }
}

interface KeyParts {
  readonly payloadPart: string;
  readonly signature: Buffer;
}

function isBase64UrlToken(value: string): boolean {
  return value !== "" && BASE64URL.test(value);
}

function hasKeyShape(parts: readonly string[]): boolean {
  return parts.length === 3 && parts[0] === LICENSE_PREFIX;
}

function decodeSignature(signaturePart: string): Buffer | null {
  if (!BASE64URL.test(signaturePart)) return null;
  const signature = Buffer.from(signaturePart, "base64url");
  const canonical = signature.length === SIGNATURE_BYTES && signature.toString("base64url") === signaturePart;
  return canonical ? signature : null;
}

function splitKey(key: string): KeyParts | null {
  const trimmed = key.trim();
  if (trimmed.length > MAX_KEY_LENGTH) return null;
  const parts = trimmed.split(".");
  if (!hasKeyShape(parts)) return null;
  const payloadPart = parts[1] ?? "";
  const signature = decodeSignature(parts[2] ?? "");
  if (!isBase64UrlToken(payloadPart) || signature === null) return null;
  return { payloadPart, signature };
}

function signatureValid(parts: KeyParts, publicKey: KeyObject): boolean {
  try {
    const signed = Buffer.from(`${LICENSE_PREFIX}.${parts.payloadPart}`, "ascii");
    return verify(null, signed, publicKey, parts.signature);
  } catch {
    // intentional-fallback: a verification error is treated as an invalid signature (fail closed).
    return false;
  }
}

function parsePayload(payloadPart: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    // intentional-fallback: malformed JSON is reported as invalid_payload by the caller.
    return null;
  }
}

/**
 * Verifies a signed license key offline and returns its PII-free entitlement.
 * The signature is checked before the payload is parsed.
 */
export function verifyLicenseEntitlement(key: string, publicKey: string | KeyObject): LicenseVerifyResult {
  const loaded = loadLicensePublicKey(publicKey);
  if (loaded === null) return { ok: false, reason: "bad_public_key" };
  const parts = splitKey(key);
  if (parts === null) return { ok: false, reason: "malformed" };
  if (!signatureValid(parts, loaded)) return { ok: false, reason: "bad_signature" };
  const payload = parsePayload(parts.payloadPart);
  const entitlement = payload === null ? null : toEntitlement(payload);
  if (entitlement === null) return { ok: false, reason: "invalid_payload" };
  return { ok: true, entitlement };
}
