/**
 * Local first-launch What's New state. Reads and writes a caller-supplied
 * state file only. Never phones home and refuses vault or secret directories.
 *
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { compareSemver } from "./checkUpdate.js";
import { normalizeVersion } from "./changelogParse.js";
import { assertWritableNotSymlink, isNotFoundError, readBoundedRegularFile } from "./safeRead.js";

/** On-disk What's New state. */
export interface WhatsNewStateFile {
  readonly lastSeenVersion: string;
}

const STATE_FILE_MODE = 0o600;
const MAX_STATE_BYTES = 4096;
const VAULT_SEGMENTS = new Set([
  "vault",
  "vaults",
  ".vault",
  "sovereign-vault",
  ".sovereign-vault",
  "secret",
  "secrets",
  ".secret",
  ".secrets",
]);

/**
 * Resolve the default local state path from injected environment values.
 * Callers may override with `SOVEREIGN_WHATS_NEW_STATE`.
 */
export function resolveWhatsNewStatePath(
  env: Readonly<Record<string, string | undefined>>,
  homedir: string,
): string {
  const override = env["SOVEREIGN_WHATS_NEW_STATE"]?.trim();
  if (override !== undefined && override !== "") return override;
  const xdg = env["XDG_CONFIG_HOME"]?.trim();
  const base = xdg !== undefined && xdg !== "" ? xdg : path.join(homedir, ".config");
  return path.join(base, "sovereign-model-router", "whats-new.json");
}

/** Returns a user-facing error when a What's New state path is a vault or secret directory. */
export function whatsNewStatePathProblem(statePath: unknown): string | null {
  if (typeof statePath !== "string" || statePath.trim() === "") return "What's New state path must be a non-empty string.";
  if (statePath.includes("\0")) return "What's New state path must not contain NUL bytes.";
  if (isVaultOrSecretPath(path.resolve(statePath))) {
    return "Refusing What's New state path under a vault or secret directory.";
  }
  return null;
}

/**
 * Read the last seen version from a local state file.
 * Missing, unreadable, malformed, or refused paths return `null`.
 */
export async function readLastSeenVersion(statePath: unknown): Promise<string | null> {
  if (whatsNewStatePathProblem(statePath) !== null) return null;
  const raw = await readStateFile(String(statePath));
  if (raw === null) return null;
  return parseLastSeenVersion(raw);
}

/**
 * Persist `version` as seen. Returns false when the path is unsafe or the
 * write fails. Never throws.
 */
export async function markVersionSeen(statePath: unknown, version: unknown): Promise<boolean> {
  if (whatsNewStatePathProblem(statePath) !== null) return false;
  const normalized = normalizeVersion(version);
  if (normalized === null) return false;
  return writeStateFile(path.resolve(String(statePath)), normalized);
}

/**
 * Return true when a dismissible What's New report should be shown for
 * `currentVersion`. First launch (no last-seen version) returns true.
 */
export async function shouldShowWhatsNew(statePath: unknown, currentVersion: unknown): Promise<boolean> {
  const current = normalizeVersion(currentVersion);
  if (current === null) return false;
  const lastSeen = await readLastSeenVersion(statePath);
  if (lastSeen === null) return true;
  return compareSemver(current, lastSeen) > 0;
}

function isVaultOrSecretPath(resolved: string): boolean {
  return resolved.split(/[\\/]/).some((segment) => VAULT_SEGMENTS.has(segment.toLowerCase()));
}

async function readStateFile(resolved: string): Promise<string | null> {
  try {
    return await readBoundedRegularFile(resolved, MAX_STATE_BYTES);
  } catch {
    // intentional-fallback: missing or unreadable state is treated as unseen.
    return null;
  }
}

function parseLastSeenVersion(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { lastSeenVersion?: unknown };
    return normalizeVersion(parsed.lastSeenVersion);
  } catch {
    // intentional-fallback: malformed state is treated as unseen.
    return null;
  }
}

async function writeStateFile(resolved: string, version: string): Promise<boolean> {
  const payload = `${JSON.stringify({ lastSeenVersion: version }, null, 2)}\n`;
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
