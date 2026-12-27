/**
 * CLI dispatch for user-initiated release commands: check-update, update, and whats-new.
 * These commands never run on startup and never phone home in the background.
 *
 * @packageDocumentation
 */
import { PACKAGE_VERSION } from "./constants.js";
import { handleUpdateCommand } from "./updateCommand.js";
import { handleWhatsNewCommand } from "./whatsNewCli.js";
import type { CliIo } from "./types.js";

const RELEASE_COMMANDS = new Set<string>(["check-update", "update", "whats-new"]);

function isReleaseCommand(command: string | undefined): boolean {
  return command !== undefined && RELEASE_COMMANDS.has(command);
}

/**
 * Dispatch `check-update`, `update`, or `whats-new`.
 * Returns `null` when `argv` is not a release command.
 */
export async function dispatchReleaseCommand(
  argv: readonly string[],
  io: CliIo,
): Promise<number | null> {
  const command = argv[0];
  if (!isReleaseCommand(command)) return null;
  if (command === "whats-new") return handleWhatsNewCommand(argv.slice(1), io, PACKAGE_VERSION);
  if (command === "update") return handleUpdateCommand("update", argv.slice(1), io);
  return handleUpdateCommand("check-update", argv.slice(1), io);
}
