/**
 * CLI handler for `whats-new`: local first-launch notes and dismissible state.
 * Reads CHANGELOG.md from disk and a local state file. Zero network calls.
 *
 * @packageDocumentation
 */
import * as os from "node:os";
import { changelogDeltaHasNotes, computeChangelogDelta, latestDocumentedVersion } from "./changelogDelta.js";
import { formatChangelogDelta } from "./changelogFormat.js";
import { readLocalChangelogMarkdown } from "./changelogLoad.js";
import { CLI_USAGE_EXIT } from "./constants.js";
import {
  markVersionSeen,
  readLastSeenVersion,
  resolveWhatsNewStatePath,
  shouldShowWhatsNew,
  whatsNewStatePathProblem,
} from "./whatsNewState.js";
import type { CliIo } from "./types.js";

const BOOLEAN_FLAGS = new Set(["--json", "--all", "--peek", "--dismiss"]);

interface WhatsNewFlags {
  readonly json: boolean;
  readonly all: boolean;
  readonly peek: boolean;
  readonly dismiss: boolean;
  readonly statePath?: string;
  readonly error?: string;
}

/**
 * Handle `whats-new [--all] [--peek] [--dismiss] [--state <file>] [--json]`.
 * Shows unseen notes after an update. `--dismiss` records the current version.
 */
export async function handleWhatsNewCommand(
  args: readonly string[],
  io: CliIo,
  version: string,
): Promise<number> {
  const flags = parseWhatsNewFlags(args);
  if (flags.error !== undefined) {
    io.stderr(`${flags.error}\n`);
    return CLI_USAGE_EXIT;
  }
  const statePath = resolveStatePath(flags, io);
  const pathError = whatsNewStatePathProblem(statePath);
  if (pathError !== null) {
    io.stderr(`${pathError}\n`);
    return CLI_USAGE_EXIT;
  }
  if (flags.dismiss) return dismissWhatsNew(flags, io, version, statePath);
  return emitWhatsNew(flags, io, version, statePath);
}

interface WhatsNewParse {
  readonly seen: Set<string>;
  statePath?: string;
  error?: string;
}

function consumeWhatsNewArg(args: readonly string[], index: number, parsed: WhatsNewParse): number {
  const arg = args[index] ?? "";
  if (arg === "--state") return consumeStateFlag(args, index, parsed);
  if (!BOOLEAN_FLAGS.has(arg)) {
    parsed.error = `Unknown option for whats-new: ${arg}. Run "sovereign-model-router --help" for usage.`;
    return index;
  }
  parsed.seen.add(arg);
  return index;
}

function consumeStateFlag(args: readonly string[], index: number, parsed: WhatsNewParse): number {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("-")) {
    parsed.error = "Missing value for --state.";
    return index;
  }
  parsed.statePath = value;
  return index + 1;
}

function parseWhatsNewFlags(args: readonly string[]): WhatsNewFlags {
  const parsed: WhatsNewParse = { seen: new Set<string>() };
  for (let i = 0; i < args.length; i += 1) {
    i = consumeWhatsNewArg(args, i, parsed);
    if (parsed.error !== undefined) return emptyFlags(parsed.error);
  }
  return {
    json: parsed.seen.has("--json"),
    all: parsed.seen.has("--all"),
    peek: parsed.seen.has("--peek"),
    dismiss: parsed.seen.has("--dismiss"),
    ...(parsed.statePath !== undefined ? { statePath: parsed.statePath } : {}),
  };
}

function emptyFlags(error: string): WhatsNewFlags {
  return { json: false, all: false, peek: false, dismiss: false, error };
}

async function dismissWhatsNew(
  flags: WhatsNewFlags,
  io: CliIo,
  version: string,
  statePath: string,
): Promise<number> {
  const ok = await markVersionSeen(statePath, version);
  if (!ok) {
    io.stderr("Could not persist What's New dismiss state.\n");
    return 1;
  }
  if (flags.json) {
    io.stdout(`${JSON.stringify({ dismissed: true, version, statePath }, null, 2)}\n`);
    return 0;
  }
  io.stdout(`What's New dismissed for v${version}.\n`);
  return 0;
}

async function emitWhatsNew(
  flags: WhatsNewFlags,
  io: CliIo,
  version: string,
  statePath: string,
): Promise<number> {
  const markdown = loadMarkdown(io);
  const show = flags.all || await shouldShowWhatsNew(statePath, version);
  const fromVersion = flags.all ? "0.0.0" : (await readLastSeenVersion(statePath)) ?? "0.0.0";
  const toVersion = flags.all ? (latestDocumentedVersion(markdown) ?? version) : version;
  const delta = computeChangelogDelta(markdown, fromVersion, toVersion);
  writeWhatsNewOutput(flags, io, { delta, show, version });
  return 0;
}

function loadMarkdown(io: CliIo): string {
  return io.changelogMarkdown ?? readLocalChangelogMarkdown(io.scriptPath, io.cwd ?? "") ?? "";
}

function resolveStatePath(flags: WhatsNewFlags, io: CliIo): string {
  if (flags.statePath !== undefined) return flags.statePath;
  if (io.statePath !== undefined && io.statePath.trim() !== "") return io.statePath;
  return resolveWhatsNewStatePath(io.env ?? {}, io.homedir ?? os.homedir());
}

function writeWhatsNewOutput(
  flags: WhatsNewFlags,
  io: CliIo,
  view: {
    readonly delta: ReturnType<typeof computeChangelogDelta>;
    readonly show: boolean;
    readonly version: string;
  },
): void {
  if (flags.json) {
    io.stdout(`${JSON.stringify({ show: view.show, version: view.version, delta: view.delta }, null, 2)}\n`);
    return;
  }
  if (!view.show) {
    io.stdout("No unseen release notes.\n");
    return;
  }
  if (!changelogDeltaHasNotes(view.delta) && !flags.all) {
    io.stdout(`What's New (v${view.version})\n\nNo documented changes in this range.\n`);
    return;
  }
  io.stdout(formatChangelogDelta(view.delta, { format: "text" }));
}
