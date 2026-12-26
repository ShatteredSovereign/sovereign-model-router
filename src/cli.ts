/**
 * Command-line interface for sovereign-model-router.
 *
 * @packageDocumentation
 */
import { handleUpdateCommand } from "./updateCommand.js";
import { parseCliArgs, readNumFlag, readTierFlag } from "./cliArgs.js";
import {
  argvContainsNul,
  CLI_USAGE_EXIT,
  extraPositionalError,
  helpVersionUsageError,
  wantsHelp,
  wantsVersion,
} from "./cliHelp.js";
import { loadPlanModels, loadSignalsFile, loadVerifyConfig } from "./cliFiles.js";
import { runPolicyCli } from "./policyCli.js";
import { PACKAGE_VERSION, REPO_URL } from "./constants.js";
import { buildFeedbackUrl, redactText } from "./feedback.js";
import { formatHelp, formatPlan, formatScore, formatValidation } from "./format.js";
import { planRoute, scoreTaskComplexity } from "./scorer.js";
import type { CliIo, TaskSignals } from "./types.js";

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
    const loaded = await loadSignalsFile(inputPath, io);
    if (!loaded) return null;
    base = loaded;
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
  const models = await loadPlanModels(flags, io);
  if (!models) return 1;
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
  const result = await loadVerifyConfig(target, io);
  if (result === null) return 1;
  const asJson = flags.get("--json") === true;
  io.stdout(asJson ? `${JSON.stringify(result, null, 2)}\n` : formatValidation(result));
  return result.valid ? 0 : 1;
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

type CommandHandler = (
  positionals: readonly string[],
  flags: ReadonlyMap<string, string | boolean>,
  io: CliIo,
) => Promise<number> | number;

const COMMANDS = new Map<string, CommandHandler>([
  ["score", (_pos, flags, io) => handleScore(flags, io)],
  ["plan", (_pos, flags, io) => handlePlan(flags, io)],
  ["verify", (pos, flags, io) => handleVerify(pos, flags, io)],
  ["check-update", (_pos, _flags, io) => handleUpdateCommand("check-update", [], io)],
  ["feedback", (_pos, flags, io) => handleFeedback(flags, io)],
  ["policy", (pos, flags, io) => runPolicyCli(pos, flags, io)],
]);

function writeHelp(io: CliIo): number {
  io.stdout(formatHelp(io.isTty === true && io.isCi !== true));
  return 0;
}

function dispatchParsedCli(
  positionals: readonly string[],
  flags: ReadonlyMap<string, string | boolean>,
  io: CliIo,
): Promise<number> | number {
  const cmd = positionals[0];
  if (!cmd) return writeHelp(io);
  const extra = extraPositionalError(positionals);
  if (extra) {
    io.stderr(`${extra}\n`);
    return CLI_USAGE_EXIT;
  }
  const handler = COMMANDS.get(cmd);
  if (typeof handler !== "function") {
    io.stderr(`Unknown command "${String(cmd)}". Run "sovereign-model-router --help" for usage.\n`);
    return 1;
  }
  return handler(positionals, flags, io);
}

function usageFail(io: CliIo, message: string): number {
  io.stderr(`${message}\n`);
  return CLI_USAGE_EXIT;
}

function dispatchMeta(argv: readonly string[], io: CliIo): number | null {
  if (argvContainsNul(argv)) return usageFail(io, "CLI arguments must not contain NUL bytes.");
  const metaError = helpVersionUsageError(argv);
  if (metaError) return usageFail(io, metaError);
  if (wantsVersion(argv)) {
    io.stdout(`${PACKAGE_VERSION}\n`);
    return 0;
  }
  if (wantsHelp(argv) || argv.length === 0) return writeHelp(io);
  return null;
}

async function dispatchCli(argv: readonly string[], io: CliIo): Promise<number> {
  const meta = dispatchMeta(argv, io);
  if (meta !== null) return meta;
  if (argv[0] === "check-update") return handleUpdateCommand("check-update", argv.slice(1), io);
  if (argv[0] === "update") return handleUpdateCommand("update", argv.slice(1), io);
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) return usageFail(io, parsed.error);
  return dispatchParsedCli(parsed.positionals, parsed.flags, io);
}

/**
 * Executes the sovereign-model-router CLI with injectable I/O streams.
 */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    return await dispatchCli(argv, io);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`sovereign-model-router failed: ${redactText(msg)}\n`);
    return 1;
  }
}
