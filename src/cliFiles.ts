/**
 * CLI file loading for router configs and TaskSignals, with fail-closed validation.
 *
 * @packageDocumentation
 */
import { DEFAULT_REFERENCE_MODELS } from "./defaultCatalog.js";
import { formatValidation, getCrossHintForPath } from "./format.js";
import { parseJsonFailClosed } from "./jsonLoad.js";
import { readBoundedRegularFile } from "./safeRead.js";
import { validateTaskSignals } from "./signalValidation.js";
import type { CliIo, RouterConfig, TaskSignals } from "./types.js";
import { validateRouterConfig } from "./validation.js";

const MAX_CLI_JSON_BYTES = 16 * 1024 * 1024;

async function readJsonFile(filePath: string, io: CliIo): Promise<unknown> {
  const hint = getCrossHintForPath(filePath);
  try {
    const raw = await readBoundedRegularFile(filePath, MAX_CLI_JSON_BYTES);
    return parseJsonFailClosed(raw, "JSON file");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`Failed to read JSON file "${filePath}": ${msg}\n`);
    if (hint) io.stderr(`${hint}\n`);
    return null;
  }
}

/** Loads and schema-validates a TaskSignals JSON file. */
export async function loadSignalsFile(inputPath: string, io: CliIo): Promise<TaskSignals | null> {
  const parsed = await readJsonFile(inputPath, io);
  if (parsed === null) return null;
  const validation = validateTaskSignals(parsed);
  if (!validation.valid) {
    io.stderr(`${validation.errors.join("\n")}\n`);
    return null;
  }
  return validation.signals;
}

/** Loads the default catalog or a validated router config model list. */
export async function loadPlanModels(
  flags: ReadonlyMap<string, string | boolean>,
  io: CliIo,
): Promise<RouterConfig["models"] | null> {
  const configPath = flags.get("--config");
  if (typeof configPath !== "string") return DEFAULT_REFERENCE_MODELS;
  const parsed = await readJsonFile(configPath, io);
  if (parsed === null) return null;
  const validation = validateRouterConfig(parsed);
  if (!validation.valid) {
    io.stderr(formatValidation(validation));
    return null;
  }
  return (parsed as RouterConfig).models;
}

/** Loads and validates a router config file for `verify`. */
export async function loadVerifyConfig(filePath: string, io: CliIo): Promise<ReturnType<typeof validateRouterConfig> | null> {
  const parsed = await readJsonFile(filePath, io);
  if (parsed === null) return null;
  return validateRouterConfig(parsed);
}
