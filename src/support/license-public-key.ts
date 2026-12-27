/**
 * Resolves the Ed25519 license verification public key. The public key is not
 * a secret. Resolution never contacts a server.
 *
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { readBoundedRegularFile } from "../safeRead.js";
import { whatsNewStatePathProblem } from "../whatsNewState.js";

/**
 * Production Ed25519 public key (raw 32-byte base64url) for Infinite Systems LLC
 * SOV1 licenses. Tests and operators override it with `--public-key-file` or
 * `SOVEREIGN_LICENSE_PUBLIC_KEY`.
 */
export const EMBEDDED_LICENSE_PUBLIC_KEY = "_iYZmfKxGXABBr_iJ0CnDiTjaQaJOW7SZn9J50yg6LQ";

const MAX_PUBLIC_KEY_BYTES = 8 * 1024;
const RAW_PUBLIC_KEY_BYTES = 32;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

async function fromFile(path: string): Promise<string | null> {
  if (whatsNewStatePathProblem(path) !== null) return null;
  try {
    return nonEmpty(await readBoundedRegularFile(path, MAX_PUBLIC_KEY_BYTES)) ?? null;
  } catch {
    // intentional-fallback: a missing or unreadable public-key file fails closed.
    return null;
  }
}

/** Decodes a canonical raw 32-byte Ed25519 public key from base64url text. */
export function decodeCanonicalRawPublicKey(value: string): Buffer {
  const raw = Buffer.from(value, "base64url");
  if (raw.length !== RAW_PUBLIC_KEY_BYTES || raw.toString("base64url") !== value) {
    throw new Error("License public key is not a canonical 32-byte Ed25519 value");
  }
  return raw;
}

/** Decodes the embedded production key to its raw 32-byte Ed25519 form. */
export function embeddedLicensePublicKeyBytes(): Buffer {
  return decodeCanonicalRawPublicKey(EMBEDDED_LICENSE_PUBLIC_KEY);
}

/** Wraps a raw 32-byte Ed25519 public key in SPKI DER for `node:crypto`. */
export function rawEd25519PublicKeyToSpki(raw: Buffer): Buffer {
  if (raw.length !== RAW_PUBLIC_KEY_BYTES) {
    throw new Error("Ed25519 public key must be exactly 32 bytes");
  }
  return Buffer.concat([ED25519_SPKI_PREFIX, raw]);
}

/** SHA-256 hex digest of the raw 32-byte embedded production public key. */
export function embeddedLicensePublicKeySha256(): string {
  return createHash("sha256").update(embeddedLicensePublicKeyBytes()).digest("hex");
}

/**
 * Loads the verification public key. `--public-key-file` wins, then the
 * caller-supplied environment value, then the embedded production key.
 * A named public-key file that cannot be read fails closed.
 */
export async function resolveLicensePublicKey(
  publicKeyFile?: string,
  envValue?: string,
): Promise<string | null> {
  if (publicKeyFile !== undefined) return fromFile(publicKeyFile);
  return nonEmpty(envValue) ?? nonEmpty(EMBEDDED_LICENSE_PUBLIC_KEY) ?? null;
}
