/**
 * Local license activation store. Writes a signed key to a caller-chosen file
 * and never phones home. Vault and secret directories are refused.
 *
 * @packageDocumentation
 */
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parseJsonFailClosed } from "../jsonLoad.js";
import { assertWritableNotSymlink, isNotFoundError, readBoundedRegularFile } from "../safeRead.js";
import { whatsNewStatePathProblem } from "../whatsNewState.js";
import { utcDayOf } from "./license-dates.js";
import { perpetualFallbackActive } from "./entitlement-rules.js";
import { verifyLicenseEntitlement, type LicenseEntitlement, type LicenseVerifyResult } from "./licensing.js";

/** Default license activation file in the current working directory. */
export const DEFAULT_LICENSE_STATE_FILE = "license-activation.json";

/** Shown whenever a paid license remains usable offline after updates end. */
export const LICENSE_PERPETUAL_NOTICE =
  "This app never phones home. After the update window, the perpetual offline fallback stays active.";

const STATE_FILE_MODE = 0o600;
const MAX_STATE_BYTES = 8192;
const MAX_KEY_FILE_BYTES = 8192;
const MAX_MODULES = 64;
const MAX_MODULE_LEN = 64;
const FINGERPRINT_HEX_LEN = 16;
const MS_PER_SECOND = 1000;

/** Offline license status for CLI and UI. */
export interface LicenseStatus {
  readonly activated: boolean;
  readonly entitlement: LicenseEntitlement | null;
  readonly reason: string | null;
  readonly status: "community" | "active" | "perpetual-fallback" | "tampered";
  readonly seats: number | null;
  readonly modules: readonly string[];
  readonly updatesUntil: string | null;
  readonly issuedAt: string | null;
  readonly activatedAt: string | null;
  readonly keyFingerprint: string | null;
  readonly notice: string;
}

interface StoredActivation {
  readonly schemaVersion: 1;
  readonly licenseKey: string;
  readonly keyFingerprint: string;
  readonly tier: string;
  readonly seats: number;
  readonly modules: readonly string[];
  readonly updatesUntil: string | null;
  readonly issuedAt: string | null;
  readonly activatedAt: string;
}

interface VerifiedClaims {
  readonly entitlement: LicenseEntitlement;
  readonly issuedAt: string | null;
  readonly modules: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** SHA-256 fingerprint of a license key, truncated for display. */
export function licenseKeyFingerprint(licenseKey: string): string {
  return createHash("sha256").update(licenseKey.trim(), "utf8").digest("hex").slice(0, FINGERPRINT_HEX_LEN);
}

function communityStatus(reason: string | null, notice = LICENSE_PERPETUAL_NOTICE): LicenseStatus {
  return {
    activated: false,
    entitlement: null,
    reason,
    status: "community",
    seats: null,
    modules: [],
    updatesUntil: null,
    issuedAt: null,
    activatedAt: null,
    keyFingerprint: null,
    notice,
  };
}

function tamperedStatus(reason: string): LicenseStatus {
  return { ...communityStatus(reason, reason), status: "tampered" };
}

/** Reads a license key file the user named explicitly. */
export async function readLicenseKeyFile(filePath: string): Promise<string | null> {
  if (whatsNewStatePathProblem(filePath) !== null) return null;
  try {
    const text = await readBoundedRegularFile(filePath, MAX_KEY_FILE_BYTES);
    const trimmed = text.trim();
    return trimmed.length === 0 ? null : trimmed;
  } catch {
    // intentional-fallback: a missing or unreadable key file is treated as absent.
    return null;
  }
}

function payloadOf(licenseKey: string): Record<string, unknown> | null {
  const part = licenseKey.trim().split(".")[1];
  if (part === undefined || part === "") return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    // intentional-fallback: a verified key with unreadable JSON is treated as missing claims.
    return null;
  }
}

function issuedAtIso(payload: Record<string, unknown> | null): string | null {
  const issued = payload?.["issuedAt"];
  if (typeof issued !== "number" || !Number.isSafeInteger(issued) || issued < 0) return null;
  const dt = new Date(issued * MS_PER_SECOND);
  return Number.isFinite(dt.getTime()) ? utcDayOf(dt) : null;
}

function modulesOf(payload: Record<string, unknown> | null, productSku: string): readonly string[] {
  const declared = payload?.["modules"];
  if (!Array.isArray(declared)) return [productSku];
  const modules = declared
    .filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_MODULE_LEN)
    .slice(0, MAX_MODULES);
  return modules.length === 0 ? [productSku] : modules;
}

function claimsOf(licenseKey: string, entitlement: LicenseEntitlement): VerifiedClaims {
  const payload = payloadOf(licenseKey);
  return { entitlement, issuedAt: issuedAtIso(payload), modules: modulesOf(payload, entitlement.productSku) };
}

function licensedStatus(claims: VerifiedClaims, activatedAt: string | null, fingerprint: string): LicenseStatus {
  const today = utcDayOf(new Date());
  const lapsed = perpetualFallbackActive(claims.entitlement, today);
  const window = claims.entitlement.updatesThrough ?? claims.entitlement.entitled_through;
  const notice = lapsed && window !== null
    ? `Update window ended (${window}). Perpetual offline fallback remains active.`
    : LICENSE_PERPETUAL_NOTICE;
  return {
    activated: true,
    entitlement: claims.entitlement,
    reason: null,
    status: lapsed ? "perpetual-fallback" : "active",
    seats: claims.entitlement.seats,
    modules: claims.modules,
    updatesUntil: claims.entitlement.updatesThrough ?? null,
    issuedAt: claims.issuedAt,
    activatedAt,
    keyFingerprint: fingerprint,
    notice,
  };
}

async function readStored(filePath: string): Promise<StoredActivation | "missing" | "tampered"> {
  try {
    const raw = await readBoundedRegularFile(filePath, MAX_STATE_BYTES);
    const parsed = parseJsonFailClosed(raw, "License state");
    if (!isRecord(parsed) || typeof parsed["licenseKey"] !== "string") return "tampered";
    const key = parsed["licenseKey"].trim();
    if (key.length === 0) return "tampered";
    return storedFromRecord(parsed, key);
  } catch (err) {
    if (isNotFoundError(err)) return "missing";
    // intentional-fallback: missing or malformed license state means not activated or tampered.
    return "tampered";
  }
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function storedModules(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function storedFromRecord(parsed: Record<string, unknown>, licenseKey: string): StoredActivation | "tampered" {
  const fingerprint = optionalString(parsed["keyFingerprint"]) ?? licenseKeyFingerprint(licenseKey);
  if (fingerprint !== licenseKeyFingerprint(licenseKey)) return "tampered";
  return {
    schemaVersion: 1,
    licenseKey,
    keyFingerprint: fingerprint,
    tier: optionalString(parsed["tier"]) ?? "",
    seats: typeof parsed["seats"] === "number" ? parsed["seats"] : 0,
    modules: storedModules(parsed["modules"]),
    updatesUntil: optionalString(parsed["updatesUntil"]),
    issuedAt: optionalString(parsed["issuedAt"]),
    activatedAt: optionalString(parsed["activatedAt"]) ?? "",
  };
}

async function writeStateFile(resolved: string, record: StoredActivation): Promise<boolean> {
  const payload = `${JSON.stringify(record, null, 2)}\n`;
  const dir = path.dirname(resolved);
  const tmp = path.join(dir, `.${path.basename(resolved)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await fs.mkdir(dir, { recursive: true });
    await assertWritableNotSymlink(resolved);
    const handle = await fs.open(tmp, "wx", STATE_FILE_MODE);
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, resolved);
    await fs.chmod(resolved, STATE_FILE_MODE);
    return true;
  } catch {
    // intentional-fallback: a failed local write leaves the previous state intact.
    await unlinkQuiet(tmp);
    return false;
  }
}

async function unlinkQuiet(target: string): Promise<void> {
  try {
    await fs.unlink(target);
  } catch (err) {
    if (!isNotFoundError(err)) return;
  }
}

function storedRecord(licenseKey: string, claims: VerifiedClaims): StoredActivation {
  return {
    schemaVersion: 1,
    licenseKey,
    keyFingerprint: licenseKeyFingerprint(licenseKey),
    tier: claims.entitlement.tier,
    seats: claims.entitlement.seats,
    modules: claims.modules,
    updatesUntil: claims.entitlement.updatesThrough ?? null,
    issuedAt: claims.issuedAt,
    activatedAt: new Date().toISOString(),
  };
}

/** Loads and verifies the locally activated license, if any. */
export async function loadLicenseStatus(statePath: string, publicKey: string): Promise<LicenseStatus> {
  if (whatsNewStatePathProblem(statePath) !== null) return tamperedStatus("unsafe_path");
  const stored = await readStored(path.resolve(statePath));
  if (stored === "missing") return communityStatus("not_activated");
  if (stored === "tampered") return tamperedStatus("tampered");
  const result = verifyLicenseEntitlement(stored.licenseKey, publicKey);
  if (!result.ok) return tamperedStatus(result.reason);
  const claims = claimsOf(stored.licenseKey, result.entitlement);
  return licensedStatus(claims, stored.activatedAt === "" ? null : stored.activatedAt, stored.keyFingerprint);
}

/** Verifies `licenseKey` offline and persists PII-free claims when the signature is valid. */
export async function activateLicenseKey(
  statePath: string,
  licenseKey: string,
  publicKey: string,
): Promise<LicenseVerifyResult> {
  const trimmed = licenseKey.trim();
  const result = verifyLicenseEntitlement(trimmed, publicKey);
  if (!result.ok) return result;
  if (whatsNewStatePathProblem(statePath) !== null) return { ok: false, reason: "malformed" };
  const saved = await writeStateFile(path.resolve(statePath), storedRecord(trimmed, claimsOf(trimmed, result.entitlement)));
  if (!saved) return { ok: false, reason: "malformed" };
  return result;
}

/** Removes the local activation record. Missing files are treated as already clear. */
export async function deactivateLicenseKey(statePath: string): Promise<boolean> {
  if (whatsNewStatePathProblem(statePath) !== null) return false;
  const resolved = path.resolve(statePath);
  try {
    await assertWritableNotSymlink(resolved);
    await fs.unlink(resolved);
    return true;
  } catch (err) {
    return isNotFoundError(err);
  }
}
