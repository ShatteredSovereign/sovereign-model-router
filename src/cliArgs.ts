/**
 * Fail-closed CLI argv parsing: known flags only, required values, finite numerics.
 *
 * @packageDocumentation
 */
import type { ModelTier } from "./types.js";

/** Parsed CLI positionals and flags, or a user-facing parse error. */
export type CliParseResult =
  | { readonly ok: true; readonly positionals: readonly string[]; readonly flags: ReadonlyMap<string, string | boolean> }
  | { readonly ok: false; readonly error: string };

const VALUE_FLAGS = new Set<string>([
  "--input",
  "--config",
  "--tokens",
  "--output-tokens",
  "--chars",
  "--pages",
  "--max-cost",
  "--max-latency",
  "--min-tier",
  "--max-tier",
  "--title",
  "--summary",
  "--logs",
  "--state",
  "--seat",
  "--role",
  "--client",
  "--engagement",
  "--model",
  "--tier",
  "--expires",
  "--granted-by",
  "--revoked-by",
  "--reason",
  "--override",
  "--workstation",
  "--key",
  "--file",
  "--license-file",
  "--public-key-file",
  "--port",
]);

const BOOLEAN_FLAGS = new Set<string>([
  "--json",
  "--vision",
  "--schema",
  "--math",
  "--reasoning",
  "--deterministic",
  "--local-only",
  "--help",
  "-h",
  "--version",
  "-v",
  "--bug",
  "--feature",
  "--no-open",
  "--stdin",
]);

const NON_NEGATIVE_NUMERIC_FLAGS = new Set<string>([
  "--tokens",
  "--output-tokens",
  "--chars",
  "--pages",
  "--max-cost",
  "--max-latency",
]);

const TIER_FLAGS = new Set<string>(["--min-tier", "--max-tier"]);

interface SplitFlag {
  readonly name: string;
  readonly inline: string | undefined;
}

function splitFlag(arg: string): SplitFlag {
  if (!arg.startsWith("--")) return { name: arg, inline: undefined };
  const eq = arg.indexOf("=");
  if (eq <= 2) return { name: arg, inline: undefined };
  return { name: arg.slice(0, eq), inline: arg.slice(eq + 1) };
}

function missingValue(name: string): CliParseResult {
  return { ok: false, error: `Missing value for ${name}.` };
}

function assignValueFlag(
  name: string,
  value: string | undefined,
  flags: Map<string, string | boolean>,
): CliParseResult | null {
  if (value === undefined || value.length === 0) return missingValue(name);
  flags.set(name, value);
  return null;
}

function parseValueFlag(
  split: SplitFlag,
  next: string | undefined,
  flags: Map<string, string | boolean>,
): { readonly consumed: number; readonly error?: string } {
  const value = split.inline !== undefined ? split.inline : next;
  const failed = assignValueFlag(split.name, value, flags);
  if (failed && !failed.ok) return { consumed: 0, error: failed.error };
  return { consumed: split.inline !== undefined ? 0 : 1 };
}

function parseBooleanFlag(
  split: SplitFlag,
  flags: Map<string, string | boolean>,
): { readonly consumed: number; readonly error?: string } {
  if (split.inline !== undefined) return { consumed: 0, error: `Flag ${split.name} does not take a value.` };
  flags.set(split.name, true);
  return { consumed: 0 };
}

function parseFlagToken(
  arg: string,
  next: string | undefined,
  flags: Map<string, string | boolean>,
): { readonly consumed: number; readonly error?: string } {
  const split = splitFlag(arg);
  if (VALUE_FLAGS.has(split.name)) return parseValueFlag(split, next, flags);
  if (BOOLEAN_FLAGS.has(split.name)) return parseBooleanFlag(split, flags);
  return {
    consumed: 0,
    error: `Unknown flag "${split.name}". Run "sovereign-model-router --help" for usage.`,
  };
}

function parseNumericFlag(name: string, raw: string): string | null {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return `${name} must be a finite number >= 0.`;
  }
  return null;
}

function parseTierFlag(name: string, raw: string): string | null {
  const parsed = Number(raw);
  if (parsed === 0 || parsed === 1 || parsed === 2 || parsed === 3) return null;
  return `${name} must be 0, 1, 2, or 3.`;
}

function firstFlagError(
  flags: ReadonlyMap<string, string | boolean>,
  names: ReadonlySet<string>,
  check: (name: string, raw: string) => string | null,
): string | null {
  for (const name of names) {
    const raw = flags.get(name);
    if (typeof raw !== "string") continue;
    const err = check(name, raw);
    if (err) return err;
  }
  return null;
}

/** Returns a user-facing error when numeric or tier flags are present but invalid (FM-029). */
export function validateNumericCliFlags(flags: ReadonlyMap<string, string | boolean>): string | null {
  return firstFlagError(flags, NON_NEGATIVE_NUMERIC_FLAGS, parseNumericFlag)
    ?? firstFlagError(flags, TIER_FLAGS, parseTierFlag);
}

function nulArgError(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (arg.includes("\0")) return "CLI arguments must not contain NUL bytes.";
  }
  return null;
}

/** Parses argv into positionals and flags, rejecting unknown flags and missing values. */
export function parseCliArgs(argv: readonly string[]): CliParseResult {
  const nulError = nulArgError(argv);
  if (nulError) return { ok: false, error: nulError };
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    const parsed = parseFlagToken(arg, argv[i + 1], flags);
    if (parsed.error) return { ok: false, error: parsed.error };
    i += parsed.consumed;
  }
  const numericError = validateNumericCliFlags(flags);
  if (numericError) return { ok: false, error: numericError };
  return { ok: true, positionals, flags };
}

/** Reads a previously validated non-negative numeric flag. */
export function readNumFlag(flags: ReadonlyMap<string, string | boolean>, key: string): number | undefined {
  const raw = flags.get(key);
  if (typeof raw !== "string") return undefined;
  return Number(raw);
}

/** Reads a previously validated tier flag. */
export function readTierFlag(flags: ReadonlyMap<string, string | boolean>, key: string): ModelTier | undefined {
  const n = readNumFlag(flags, key);
  if (n === 0 || n === 1 || n === 2 || n === 3) return n;
  return undefined;
}
