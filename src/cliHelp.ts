/**
 * CLI help/version detection and fail-closed trailing-argument checks.
 *
 * @packageDocumentation
 */
import { CLI_USAGE_EXIT } from "./constants.js";

export { CLI_USAGE_EXIT };

const HELP_FLAGS = new Set<string>(["--help", "-h"]);
const VERSION_FLAGS = new Set<string>(["--version", "-v"]);
const COMMANDS = new Set<string>(["score", "plan", "verify", "check-update", "update", "whats-new", "policy", "feedback", "license", "ui"]);
const POLICY_SUBS = new Set<string>(["inspect", "check", "register-seat", "grant-override", "revoke-override"]);
const LICENSE_SUBS = new Set<string>(["status", "activate", "deactivate"]);

const MAX_POSITIONALS: ReadonlyMap<string, number> = new Map<string, number>([
  ["score", 1],
  ["plan", 1],
  ["verify", 2],
  ["feedback", 1],
  ["policy", 2],
  ["license", 3],
  ["ui", 1],
  ["check-update", 1],
  ["update", 1],
  ["whats-new", 1],
  ["help", 1],
]);

/** True when any argv token contains a NUL byte. */
export function argvContainsNul(argv: readonly string[]): boolean {
  return argv.some((arg) => arg.includes("\0"));
}

/** True when the invocation requests help text. */
export function wantsHelp(argv: readonly string[]): boolean {
  return argv[0] === "help" || argv.some((arg) => HELP_FLAGS.has(arg));
}

/** True when the invocation requests the package version. */
export function wantsVersion(argv: readonly string[]): boolean {
  return argv.some((arg) => VERSION_FLAGS.has(arg));
}

function remainingAfterMeta(argv: readonly string[]): string[] {
  const rest = argv.filter((arg) => !HELP_FLAGS.has(arg) && !VERSION_FLAGS.has(arg));
  return rest[0] === "help" ? rest.slice(1) : rest;
}

function isKnownSubcommandHelp(remaining: readonly string[], command: string, subs: ReadonlySet<string>): boolean {
  return remaining.length === 2 && remaining[0] === command && subs.has(remaining[1] ?? "");
}

function remainingIsAllowedHelpForm(remaining: readonly string[]): boolean {
  if (remaining.length === 0) return true;
  if (remaining.length === 1 && COMMANDS.has(remaining[0] ?? "")) return true;
  if (isKnownSubcommandHelp(remaining, "policy", POLICY_SUBS)) return true;
  return isKnownSubcommandHelp(remaining, "license", LICENSE_SUBS);
}

/**
 * Returns a usage error when `--help`/`--version` is combined with unknown
 * flags or trailing arguments.
 */
export function helpVersionUsageError(argv: readonly string[]): string | null {
  if (!wantsHelp(argv) && !wantsVersion(argv)) return null;
  if (remainingIsAllowedHelpForm(remainingAfterMeta(argv))) return null;
  return "Unexpected arguments after --help/--version. Run \"sovereign-model-router --help\" for usage.";
}

/** Returns a usage error when a command receives unexpected extra positionals. */
export function extraPositionalError(positionals: readonly string[]): string | null {
  const cmd = positionals[0];
  if (cmd === undefined) return null;
  const max = MAX_POSITIONALS.get(cmd);
  if (max === undefined) return null;
  if (positionals.length <= max) return null;
  return `Unexpected argument "${String(positionals[max])}". Run "sovereign-model-router --help" for usage.`;
}
