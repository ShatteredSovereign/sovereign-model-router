/**
 * Local license activation store. Writes a signed key to a caller-chosen file
 * and never phones home. Vault and secret directories are refused.
 *
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parseJsonFailClosed } from "../jsonLoad.js";
import { assertWritableNotSymlink, isNotFoundError, readBoundedRegularFile } from "../safeRead.js";
import { whatsNewStatePathProblem } from "../whatsNewState.js";
import { verifyLicenseEntitlement, type LicenseEntitlement, type LicenseVerifyResult } from "./licensing.js";

/** Default license state file in the current working directory. */
export const DEFAULT_LICENSE_STATE_FILE = ".sovereign-model-router-license.json";

const STATE_FILE_MODE = 0o600;
const MAX_STATE_BYTES = 8192;
const MAX_KEY_FILE_BYTES = 8192;

/** Offline license status for CLI and UI. */
export interface LicenseStatus {
  readonly activated: boolean;
  readonly entitlement: LicenseEntitlement | null;
  readonly reason: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

async function readStateKey(filePath: string): Promise<string | null> {
  try {
    const raw = await readBoundedRegularFile(filePath, MAX_STATE_BYTES);
    const parsed = parseJsonFailClosed(raw, "License state");
    if (!isRecord(parsed) || typeof parsed["licenseKey"] !== "string") return null;
    const key = parsed["licenseKey"].trim();
    return key.length === 0 ? null : key;
  } catch {
    // intentional-fallback: missing or malformed license state means not activated.
    return null;
  }
}

async function writeStateFile(resolved: string, licenseKey: string): Promise<boolean> {
  const payload = `${JSON.stringify({ schemaVersion: 1, licenseKey }, null, 2)}\n`;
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
    return true;
  } catch {
    // intentional-fallback: a failed local write leaves the previous state intact.
    await unlinkQuiet(tmp);
    return false;
  }
}

async function unlinkQuiet(tmp: string): Promise<void> {
  try {
    await fs.unlink(tmp);
  } catch (err) {
    if (!isNotFoundError(err)) return;
  }
}

/** Loads and verifies the locally activated license, if any. */
export async function loadLicenseStatus(statePath: string, publicKey: string): Promise<LicenseStatus> {
  if (whatsNewStatePathProblem(statePath) !== null) {
    return { activated: false, entitlement: null, reason: "unsafe_path" };
  }
  const key = await readStateKey(path.resolve(statePath));
  if (key === null) return { activated: false, entitlement: null, reason: "not_activated" };
  const result = verifyLicenseEntitlement(key, publicKey);
  if (!result.ok) return { activated: false, entitlement: null, reason: result.reason };
  return { activated: true, entitlement: result.entitlement, reason: null };
}

/** Verifies `licenseKey` offline and persists it when the signature is valid. */
export async function activateLicenseKey(
  statePath: string,
  licenseKey: string,
  publicKey: string,
): Promise<LicenseVerifyResult> {
  const result = verifyLicenseEntitlement(licenseKey, publicKey);
  if (!result.ok) return result;
  if (whatsNewStatePathProblem(statePath) !== null) return { ok: false, reason: "malformed" };
  const saved = await writeStateFile(path.resolve(statePath), licenseKey.trim());
  if (!saved) return { ok: false, reason: "malformed" };
  return result;
}
