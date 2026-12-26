/**
 * Command-line interface for sovereign-model-router.
 *
 * @packageDocumentation
 */
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import { handleUpdateCommand } from "./updateCommand.js";
import { runPolicyCli } from "./policyCli.js";
import { PACKAGE_VERSION, REPO_URL } from "./constants.js";
import { DEFAULT_REFERENCE_MODELS } from "./defaultCatalog.js";
import { buildFeedbackUrl } from "./feedback.js";
import {
  formatHelp,
  formatPlan,
  formatScore,
  formatValidation,
  getCrossHintForPath,
} from "./format.js";
import { planRoute, scoreTaskComplexity } from "./scorer.js";
import type { CliIo, ModelTier, RouterConfig, TaskSignals } from "./types.js";
import { validateRouterConfig } from "./validation.js";

interface ParsedFlags {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string | boolean>;
}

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
]);

function parseFlagToken(
  arg: string,
  next: string | undefined,
  flags: Map<string, string | boolean>,
  positionals: string[],
): number {
  if (VALUE_FLAGS.has(arg)) {
    if (next !== undefined) flags.set(arg, next);
    return next !== undefined ? 1 : 0;
  }
  if (arg.startsWith("-")) {
    flags.set(arg, true);
    return 0;
  }
  positionals.push(arg);
  return 0;
}

function parseArgs(argv: readonly string[]): ParsedFlags {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i += 1) {
    i += parseFlagToken(argv[i] ?? "", argv[i + 1], flags, positionals);
  }
  return { positionals, flags };
}

function readNumFlag(flags: ReadonlyMap<string, string | boolean>, key: string): number | undefined {
  const raw = flags.get(key);
  if (typeof raw !== "string") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function readTierFlag(flags: ReadonlyMap<string, string | boolean>, key: string): ModelTier | undefined {
  const n = readNumFlag(flags, key);
  if (n === 0 || n === 1 || n === 2 || n === 3) return n;
  return undefined;
}

const MAX_CLI_JSON_BYTES = 16 * 1024 * 1024;

async function readBoundedJsonText(filePath: string): Promise<string> {
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const fh = await fs.open(filePath, fsConstants.O_RDONLY | noFollow);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error("Not a regular file");
    if (st.size > MAX_CLI_JSON_BYTES) throw new Error(`File exceeds ${MAX_CLI_JSON_BYTES} byte limit`);
    return await fh.readFile("utf8");
  } finally {
    await fh.close();
  }
}

async function readJsonFile(filePath: string, io: CliIo): Promise<unknown> {
  const hint = getCrossHintForPath(filePath);
  try {
    const raw = await readBoundedJsonText(filePath);
    return JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`Failed to read JSON file "${filePath}": ${msg}\n`);
    if (hint) io.stderr(`${hint}\n`);
    return null;
  }
}

const BOOLEAN_SIGNAL_FLAGS: readonly (readonly [string, keyof TaskSignals])[] = [
  ["--vision", "requiresVision"],
  ["--schema", "requiresStrictSchema"],
  ["--math", "requiresMathInvariants"],
  ["--reasoning", "requiresMultiStepReasoning"],
  ["--deterministic", "deterministicEligible"],
  ["--local-only", "localOnly"],
];

const NUMERIC_SIGNAL_FLAGS: readonly (readonly [string, keyof TaskSignals])[] = [
  ["--tokens", "estimatedInputTokens"],
  ["--output-tokens", "estimatedOutputTokens"],
  ["--chars", "inputChars"],
  ["--pages", "pageCount"],
  ["--max-cost", "maxCostUsd"],
  ["--max-latency", "maxLatencyMs"],
];

function applySignalFlags(base: TaskSignals, flags: ReadonlyMap<string, string | boolean>): TaskSignals {
  const out: Record<string, unknown> = { ...base };
  for (const [flag, key] of BOOLEAN_SIGNAL_FLAGS) {
    if (flags.get(flag) === true) out[key] = true;
  }
  for (const [flag, key] of NUMERIC_SIGNAL_FLAGS) {
    const val = readNumFlag(flags, flag);
    if (val !== undefined) out[key] = val;
  }
  const minTier = readTierFlag(flags, "--min-tier");
  if (minTier !== undefined) out.minTier = minTier;
  const maxTier = readTierFlag(flags, "--max-tier");
  if (maxTier !== undefined) out.maxTier = maxTier;
  return out as TaskSignals;
}

async function buildSignalsFromFlags(flags: ReadonlyMap<string, string | boolean>, io: CliIo): Promise<TaskSignals | null> {
  const inputPath = flags.get("--input");
  let base: TaskSignals = {};
  if (typeof inputPath === "string") {
    const parsed = await readJsonFile(inputPath, io);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    base = parsed as TaskSignals;
  }
  return applySignalFlags(base, flags);
}

async function handleScore(flags: ReadonlyMap<string, string | boolean>, io: CliIo): Promise<number> {
  const signals = await buildSignalsFromFlags(flags, io);
  if (!signals) return 1;
  const result = scoreTaskComplexity(signals);
  const asJson = flags.get("--json") === true;
  io.stdout(asJson ? `${JSON.stringify(result, null, 2)}\n` : formatScore(result));
  return 0;
}

async function handlePlan(flags: ReadonlyMap<string, string | boolean>, io: CliIo): Promise<number> {
  const signals = await buildSignalsFromFlags(flags, io);
  if (!signals) return 1;
  let models = DEFAULT_REFERENCE_MODELS;
  const configPath = flags.get("--config");
  if (typeof configPath === "string") {
    const parsed = await readJsonFile(configPath, io);
    if (parsed === null) return 1;
    const validation = validateRouterConfig(parsed);
    if (!validation.valid) {
      io.stderr(formatValidation(validation));
      return 1;
    }
    models = (parsed as RouterConfig).models;
  }
  const decision = planRoute(models, signals);
  const asJson = flags.get("--json") === true;
  io.stdout(asJson ? `${JSON.stringify(decision, null, 2)}\n` : formatPlan(decision));
  return 0;
}

async function handleVerify(positionals: readonly string[], flags: ReadonlyMap<string, string | boolean>, io: CliIo): Promise<number> {
  const target = positionals[1] ?? (typeof flags.get("--config") === "string" ? String(flags.get("--config")) : undefined);
  if (!target) {
    io.stderr("Usage: sovereign-model-router verify <router.json> [--json]\n");
    return 1;
  }
  const parsed = await readJsonFile(target, io);
  if (parsed === null) return 1;
  const result = validateRouterConfig(parsed);
  const asJson = flags.get("--json") === true;
  io.stdout(asJson ? `${JSON.stringify(result, null, 2)}\n` : formatValidation(result));
  return result.valid ? 0 : 1;
}

async function handleCheckUpdate(args: readonly string[], io: CliIo): Promise<number> {
  return handleUpdateCommand("check-update", args, io);
}

async function handleUpdate(args: readonly string[], io: CliIo): Promise<number> {
  return handleUpdateCommand("update", args, io);
}

function readStringFlag(flags: ReadonlyMap<string, string | boolean>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === "string" ? val : undefined;
}

function buildFeedbackOptionsFromFlags(flags: ReadonlyMap<string, string | boolean>): {
  type: "bug" | "feature";
  title?: string;
  summary?: string;
  logs?: string;
} {
  const type = flags.get("--bug") === true ? "bug" : "feature";
  const title = readStringFlag(flags, "--title");
  const summary = readStringFlag(flags, "--summary");
  const logs = readStringFlag(flags, "--logs");
  return {
    type,
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
    ...(logs ? { logs } : {}),
  };
}

function handleFeedback(flags: ReadonlyMap<string, string | boolean>, io: CliIo): number {
  const opts = buildFeedbackOptionsFromFlags(flags);
  const url = buildFeedbackUrl(opts);
  if (flags.get("--json") === true) {
    io.stdout(`${JSON.stringify({ type: opts.type, url, repository: REPO_URL }, null, 2)}\n`);
    return 0;
  }
  io.stdout(`Feedback URL (redacted, nothing sent automatically):\n${url}\n`);
  if (io.isTty === true && io.isCi !== true) {
    io.stdout(`\nStar on GitHub: ${REPO_URL}\n`);
  }
  return 0;
}

/**
 * Executes the sovereign-model-router CLI with injectable I/O streams.
 */
type CommandHandler = (
  positionals: readonly string[],
  flags: ReadonlyMap<string, string | boolean>,
  io: CliIo,
) => Promise<number> | number;

const COMMANDS = new Map<string, CommandHandler>([
  ["score", (_pos, flags, io) => handleScore(flags, io)],
  ["plan", (_pos, flags, io) => handlePlan(flags, io)],
  ["verify", (pos, flags, io) => handleVerify(pos, flags, io)],
  ["check-update", (_pos, _flags, io) => handleCheckUpdate([], io)],
  ["feedback", (_pos, flags, io) => handleFeedback(flags, io)],
  ["policy", (pos, flags, io) => runPolicyCli(pos, flags, io)],
]);

function isVersionRequested(flags: ReadonlyMap<string, string | boolean>): boolean {
  return flags.get("--version") === true || flags.get("-v") === true;
}

function isHelpRequested(cmd: string | undefined, flags: ReadonlyMap<string, string | boolean>): boolean {
  return !cmd || cmd === "help" || flags.get("--help") === true || flags.get("-h") === true;
}

/**
 * Executes the sovereign-model-router CLI with injectable I/O streams.
 */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  if (argv[0] === "check-update") return handleCheckUpdate(argv.slice(1), io);
  if (argv[0] === "update") return handleUpdate(argv.slice(1), io);
  const { positionals, flags } = parseArgs(argv);
  const cmd = positionals[0];
  if (isVersionRequested(flags)) {
    io.stdout(`${PACKAGE_VERSION}\n`);
    return 0;
  }
  if (isHelpRequested(cmd, flags)) {
    io.stdout(formatHelp(io.isTty === true && io.isCi !== true));
    return 0;
  }
  const handler = cmd ? COMMANDS.get(cmd) : undefined;
  if (typeof handler !== "function") {
    io.stderr(`Unknown command "${String(cmd)}". Run "sovereign-model-router --help" for usage.\n`);
    return 1;
  }
  return handler(positionals, flags, io);
}
