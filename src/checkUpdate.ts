/**
 * Manual-only npm registry update check for sovereign-model-router.
 *
 * @packageDocumentation
 */
import { PACKAGE_NAME, PACKAGE_VERSION } from "./constants.js";
import type { CheckUpdateResult } from "./types.js";

const DEFAULT_REGISTRY_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;
const DEFAULT_CHECK_TIMEOUT_MS = 5_000;
const HTTP_NOT_FOUND = 404;

function parseSemver(version: string): readonly [number, number, number] | null {
  const clean = version.trim().replace(/^v/, "").split("-")[0] ?? "";
  const parts = clean.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

function comparePart(left: number, right: number): number {
  if (left === right) return 0;
  return left > right ? 1 : -1;
}

function compareMalformed(left: string, right: string): number {
  if (left === right) return 0;
  return left > right ? 1 : -1;
}

/** Compare two semver strings. Returns 1, -1, or 0; malformed values fall back to string order. */
export function compareSemver(left: string, right: string): number {
  const l = parseSemver(left);
  const r = parseSemver(right);
  if (l === null || r === null) return compareMalformed(left, right);
  return compareParsed(l, r);
}

function compareParsed(left: readonly [number, number, number], right: readonly [number, number, number]): number {
  const major = comparePart(left[0], right[0]);
  if (major !== 0) return major;
  const minor = comparePart(left[1], right[1]);
  if (minor !== 0) return minor;
  return comparePart(left[2], right[2]);
}

/** Return true when latest has strictly higher semver precedence than current. */
export function isNewerVersion(latest: string, current: string): boolean {
  const l = parseSemver(latest);
  const c = parseSemver(current);
  if (l === null || c === null) {
    return latest !== current;
  }
  return compareParsed(l, c) > 0;
}

/** Optional overrides for {@link checkUpdate}. */
export interface CheckUpdateOptions {
  /** Current local version override. */
  readonly currentVersion?: string;
  /** Registry endpoint URL override. */
  readonly registryUrl?: string;
  /** HTTP timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** Fetch implementation override. */
  readonly fetchImpl?: typeof fetch;
}

function makeStatusResult(
  currentVersion: string,
  status: "not-published" | "error",
  message: string,
): CheckUpdateResult {
  return {
    packageName: PACKAGE_NAME,
    currentVersion,
    latestVersion: null,
    updateAvailable: false,
    status,
    message,
  };
}

function evaluateLatestVersion(currentVersion: string, latestVersion: string): CheckUpdateResult {
  const updateAvailable = isNewerVersion(latestVersion, currentVersion);
  return {
    packageName: PACKAGE_NAME,
    currentVersion,
    latestVersion,
    updateAvailable,
    status: updateAvailable ? "update-available" : "up-to-date",
    message: updateAvailable
      ? `Update available: ${currentVersion} -> ${latestVersion}. Run: npm install -g ${PACKAGE_NAME}@latest`
      : `${PACKAGE_NAME} is up to date (${currentVersion}).`,
  };
}

async function parseRegistryResponse(response: Response, currentVersion: string): Promise<CheckUpdateResult> {
  if (response.status === HTTP_NOT_FOUND) {
    return makeStatusResult(
      currentVersion,
      "not-published",
      `${PACKAGE_NAME} is not yet published on npm (local version ${currentVersion}).`,
    );
  }
  if (!response.ok) {
    return makeStatusResult(currentVersion, "error", `Registry check failed with HTTP ${response.status}.`);
  }
  const body = (await response.json()) as { version?: unknown };
  if (typeof body.version !== "string") {
    return makeStatusResult(currentVersion, "error", "Registry response did not include a valid version field.");
  }
  return evaluateLatestVersion(currentVersion, body.version);
}

/**
 * Manual-only npm registry update check. Never called automatically.
 */
export async function checkUpdate(options: CheckUpdateOptions = {}): Promise<CheckUpdateResult> {
  const currentVersion = options.currentVersion ?? PACKAGE_VERSION;
  const registryUrl = options.registryUrl ?? DEFAULT_REGISTRY_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(registryUrl, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    return await parseRegistryResponse(response, currentVersion);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return makeStatusResult(currentVersion, "error", `Could not reach npm registry: ${detail}`);
  } finally {
    clearTimeout(timer);
  }
}
