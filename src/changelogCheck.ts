/**
 * Local changelog/manifest comparison for user-initiated `check-update`.
 * Never opens a network connection.
 *
 * @packageDocumentation
 */
import { changelogDeltaHasNotes, computeChangelogDelta, latestDocumentedVersion } from "./changelogDelta.js";
import type { ChangelogDelta } from "./changelogDelta.js";
import { formatChangelogDelta } from "./changelogFormat.js";
import { loadUserChangelogSource, readLocalChangelogMarkdown } from "./changelogLoad.js";
import type { ChangelogSource } from "./changelogLoad.js";
import { isNewerVersion } from "./checkUpdate.js";
import { PACKAGE_NAME, PACKAGE_VERSION } from "./constants.js";
import type { CliIo } from "./types.js";

/** Result of a local changelog or release-manifest comparison. */
export interface ChangelogCheckResult {
  readonly packageName: string;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly updateAvailable: boolean;
  readonly status: "up-to-date" | "update-available" | "error";
  readonly message: string;
  readonly changelogDelta: ChangelogDelta;
}

/** Resolve changelog notes from injected test data, a user path, or local CHANGELOG.md. */
export async function resolveChangelogSource(
  io: CliIo,
  changelogPath: string | undefined,
  manifestPath: string | undefined,
): Promise<ChangelogSource> {
  if (changelogPath !== undefined) return loadUserChangelogSource(changelogPath);
  if (manifestPath !== undefined) return loadUserChangelogSource(manifestPath);
  if (io.changelogReleases !== undefined) return io.changelogReleases;
  if (io.changelogMarkdown !== undefined) return io.changelogMarkdown;
  return readLocalChangelogMarkdown(io.scriptPath, io.cwd ?? "") ?? "";
}

/** Compare `currentVersion` against the latest version documented in `source`. */
export function compareAgainstChangelog(
  source: ChangelogSource,
  currentVersion: string = PACKAGE_VERSION,
): ChangelogCheckResult {
  const latestVersion = latestDocumentedVersion(source);
  const delta = computeChangelogDelta(source, currentVersion, latestVersion ?? currentVersion);
  if (latestVersion === null) {
    return makeResult({
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      status: "error",
      message: "Changelog or release manifest did not include a version.",
      changelogDelta: delta,
    });
  }
  const updateAvailable = isNewerVersion(latestVersion, currentVersion);
  return makeResult({
    currentVersion,
    latestVersion,
    updateAvailable,
    status: updateAvailable ? "update-available" : "up-to-date",
    message: updateAvailable
      ? `Update available: ${currentVersion} -> ${latestVersion}.`
      : `${PACKAGE_NAME} is up to date (${currentVersion}).`,
    changelogDelta: delta,
  });
}

/** Attach a local changelog delta to an npm update check when a newer version exists. */
export function deltaForUpdate(
  source: ChangelogSource,
  currentVersion: string,
  latestVersion: string | null,
  updateAvailable: boolean,
): ChangelogDelta | null {
  if (!updateAvailable || latestVersion === null) return null;
  return computeChangelogDelta(source, currentVersion, latestVersion);
}

/** Print a grouped What's New delta when it contains notes. */
export function writeChangelogDelta(io: CliIo, delta: ChangelogDelta | null): void {
  if (delta === null || !changelogDeltaHasNotes(delta)) return;
  io.stdout(`\n${formatChangelogDelta(delta, { format: "text" })}`);
}

function makeResult(fields: Omit<ChangelogCheckResult, "packageName">): ChangelogCheckResult {
  return { packageName: PACKAGE_NAME, ...fields };
}
