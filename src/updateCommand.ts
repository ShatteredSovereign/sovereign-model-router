/**
 * CLI handlers for `check-update`, `check-update --apply`, and `update`.
 *
 * @packageDocumentation
 */
import {
  compareAgainstChangelog,
  deltaForUpdate,
  resolveChangelogSource,
  writeChangelogDelta,
} from "./changelogCheck.js";
import type { ChangelogDelta } from "./changelogDelta.js";
import { checkUpdate } from "./checkUpdate.js";
import { PACKAGE_NAME, PACKAGE_VERSION } from "./constants.js";
import { formatCheckUpdate } from "./format.js";
import {
  applyUpdate,
  detectInstallMode,
  detectLocalPackageManager,
  isGlobalInstall,
} from "./selfUpdate.js";
import type { InstallMode, UpdateOutcome } from "./selfUpdate.js";
import type { CheckUpdateResult, CliIo } from "./types.js";

export type { CommandRunner } from "./selfUpdate.js";

/** Process I/O subset needed by the update commands. */
export type UpdateIo = CliIo;

const BOOLEAN_FLAGS = new Set(["--json", "--apply", "--dry-run", "--quiet"]);
const VALUE_FLAGS = new Set(["--changelog", "--manifest"]);

interface UpdateFlags {
  readonly json: boolean;
  readonly apply: boolean;
  readonly dryRun: boolean;
  readonly changelogPath?: string;
  readonly manifestPath?: string;
  readonly error?: string;
}

function parseUpdateFlags(command: string, args: readonly string[]): UpdateFlags {
  const parsed = collectUpdateArgs(args);
  if (parsed.error !== undefined) return { json: false, apply: false, dryRun: false, error: parsed.error };
  return finalizeUpdateFlags(command, parsed);
}

interface CollectedUpdateArgs {
  readonly flags: Set<string>;
  changelogPath?: string;
  manifestPath?: string;
  error?: string;
}

function assignValueFlag(collected: CollectedUpdateArgs, arg: string, value: string): void {
  if (arg === "--changelog") collected.changelogPath = value;
  else collected.manifestPath = value;
}

function consumeUpdateArg(args: readonly string[], index: number, collected: CollectedUpdateArgs): number {
  const arg = args[index] ?? "";
  if (VALUE_FLAGS.has(arg)) {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("-")) {
      collected.error = `Missing value for ${arg}.`;
      return index;
    }
    assignValueFlag(collected, arg, value);
    return index + 1;
  }
  if (!BOOLEAN_FLAGS.has(arg)) {
    collected.error = `Unknown option: ${arg}. Run "sovereign-model-router --help" for usage.`;
    return index;
  }
  collected.flags.add(arg);
  return index;
}

function collectUpdateArgs(args: readonly string[]): CollectedUpdateArgs {
  const collected: CollectedUpdateArgs = { flags: new Set<string>() };
  for (let i = 0; i < args.length; i += 1) {
    i = consumeUpdateArg(args, i, collected);
    if (collected.error !== undefined) return collected;
  }
  return collected;
}

function bothManifestsError(parsed: CollectedUpdateArgs): string | undefined {
  if (parsed.changelogPath !== undefined && parsed.manifestPath !== undefined) {
    return "Use either --changelog or --manifest, not both.";
  }
  return undefined;
}

function localApplyError(parsed: CollectedUpdateArgs): string | undefined {
  const local = parsed.changelogPath !== undefined || parsed.manifestPath !== undefined;
  if (!local) return undefined;
  if (parsed.flags.has("--apply") || parsed.flags.has("--dry-run")) {
    return "--apply and --dry-run cannot be combined with --changelog or --manifest.";
  }
  return undefined;
}

function localFlagError(command: string, parsed: CollectedUpdateArgs): string | undefined {
  const both = bothManifestsError(parsed);
  if (both !== undefined) return both;
  const local = parsed.changelogPath !== undefined || parsed.manifestPath !== undefined;
  if (command === "update" && local) return "--changelog and --manifest apply to check-update only.";
  return localApplyError(parsed) ?? dryRunWithoutApply(command, parsed);
}

function dryRunWithoutApply(command: string, parsed: CollectedUpdateArgs): string | undefined {
  if (command === "check-update" && parsed.flags.has("--dry-run") && !parsed.flags.has("--apply")) {
    return "--dry-run requires --apply (or use the update command)";
  }
  return undefined;
}

function finalizeUpdateFlags(command: string, parsed: CollectedUpdateArgs): UpdateFlags {
  const json = parsed.flags.has("--json");
  const dryRun = parsed.flags.has("--dry-run");
  const error = localFlagError(command, parsed);
  if (error !== undefined) return { json, apply: false, dryRun, error };
  return successUpdateFlags(command, parsed, json, dryRun);
}

function successUpdateFlags(
  command: string,
  parsed: CollectedUpdateArgs,
  json: boolean,
  dryRun: boolean,
): UpdateFlags {
  return {
    json,
    dryRun,
    apply: command === "update" || parsed.flags.has("--apply"),
    ...(parsed.changelogPath !== undefined ? { changelogPath: parsed.changelogPath } : {}),
    ...(parsed.manifestPath !== undefined ? { manifestPath: parsed.manifestPath } : {}),
  };
}

function detectMode(io: UpdateIo): { readonly mode: InstallMode; readonly scriptPath: string | undefined } {
  const scriptPath = io.scriptPath ?? process.argv[1];
  return { mode: detectInstallMode({ scriptPath, env: io.env ?? {} }), scriptPath };
}

function describeOutcome(result: CheckUpdateResult, outcome: UpdateOutcome): string {
  const head = `Update available: ${result.currentVersion} -> ${result.latestVersion ?? ""} (install: ${outcome.installMode})`;
  if (outcome.applied) return `${head}\nUpdated with: ${outcome.upgradeCommand}\n`;
  if (outcome.dryRun) return `${head}\nDry run: would run: ${outcome.upgradeCommand}\n`;
  if (isGlobalInstall(outcome.installMode)) return `${head}\nRun: ${outcome.upgradeCommand}\n`;
  return `${head}\nThis install is not modified automatically. To upgrade, run:\n  ${outcome.upgradeCommand}\n`;
}

function finishApply(
  result: CheckUpdateResult,
  flags: UpdateFlags,
  io: UpdateIo,
  delta: ChangelogDelta | null,
): number {
  if (!flags.json) writeChangelogDelta(io, delta);
  const { mode, scriptPath } = detectMode(io);
  const outcome = applyUpdate({
    packageName: PACKAGE_NAME,
    installMode: mode,
    localManager: detectLocalPackageManager(scriptPath),
    dryRun: flags.dryRun,
    ...(io.commandRunner !== undefined ? { runner: io.commandRunner } : {}),
  });
  if (flags.json) {
    io.stdout(`${JSON.stringify({ ...result, ...(delta !== null ? { changelogDelta: delta } : {}), update: outcome }, null, 2)}\n`);
    return outcome.error === undefined ? 0 : 1;
  }
  if (outcome.error !== undefined) {
    io.stderr(`Update failed: ${outcome.error}\nRun manually: ${outcome.upgradeCommand}\n`);
    return 1;
  }
  io.stdout(describeOutcome(result, outcome));
  return 0;
}

function reportNoChange(
  result: CheckUpdateResult,
  flags: UpdateFlags,
  io: UpdateIo,
  delta: ChangelogDelta | null,
): number {
  if (flags.json) {
    io.stdout(`${JSON.stringify({ ...result, ...(delta !== null ? { changelogDelta: delta } : {}) }, null, 2)}\n`);
    return result.status === "error" ? 1 : 0;
  }
  const formatted = formatCheckUpdate(result);
  if (result.status === "error") {
    io.stderr(formatted);
    return 1;
  }
  io.stdout(formatted);
  writeChangelogDelta(io, delta);
  return 0;
}

async function handleLocalChangelogCheck(flags: UpdateFlags, io: UpdateIo, version: string): Promise<number> {
  try {
    const source = await resolveChangelogSource(io, flags.changelogPath, flags.manifestPath);
    return emitLocalChangelogResult(compareAgainstChangelog(source, version), flags, io);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`Could not read changelog or release manifest: ${msg}\n`);
    return 1;
  }
}

function emitLocalChangelogResult(
  result: ReturnType<typeof compareAgainstChangelog>,
  flags: UpdateFlags,
  io: UpdateIo,
): number {
  if (flags.json) {
    io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return result.status === "error" ? 1 : 0;
  }
  if (result.status === "error") {
    io.stderr(`${result.message}\n`);
    return 1;
  }
  io.stdout(`${result.message}\n`);
  writeChangelogDelta(io, result.updateAvailable ? result.changelogDelta : null);
  return 0;
}

async function loadNotesSource(io: UpdateIo): Promise<string | readonly unknown[]> {
  try {
    return await resolveChangelogSource(io, undefined, undefined);
  } catch {
    // intentional-fallback: missing local notes simply omit the What's New delta.
    return "";
  }
}

/**
 * Handle `check-update [--changelog <file>] [--manifest <file>] [--apply] [--dry-run] [--json]`
 * and `update [--dry-run] [--json]`. Network access happens only because the user ran the command.
 * `--changelog` / `--manifest` compare locally and never contact npm.
 */
export async function handleUpdateCommand(
  command: "check-update" | "update",
  args: readonly string[],
  io: UpdateIo,
  version: string = PACKAGE_VERSION,
): Promise<number> {
  const flags = parseUpdateFlags(command, args);
  if (flags.error !== undefined) {
    io.stderr(`${flags.error}\n`);
    return 2;
  }
  if (usesLocalManifest(flags)) return handleLocalChangelogCheck(flags, io, version);
  return handleNpmUpdateCheck(flags, io, version);
}

function usesLocalManifest(flags: UpdateFlags): boolean {
  return flags.changelogPath !== undefined || flags.manifestPath !== undefined;
}

async function handleNpmUpdateCheck(
  flags: UpdateFlags,
  io: UpdateIo,
  version: string,
): Promise<number> {
  const result = await checkUpdate({
    currentVersion: version,
    ...(io.fetchImpl !== undefined ? { fetchImpl: io.fetchImpl } : {}),
  });
  const source = await loadNotesSource(io);
  const delta = deltaForUpdate(source, result.currentVersion, result.latestVersion, result.updateAvailable);
  const canApply = flags.apply && result.status !== "error" && result.updateAvailable;
  return canApply ? finishApply(result, flags, io, delta) : reportNoChange(result, flags, io, delta);
}
