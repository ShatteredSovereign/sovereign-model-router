/**
 * CLI dispatch helpers for policy, license, and loopback UI commands.
 *
 * @packageDocumentation
 */
import { runLicenseCli } from "./licenseCli.js";
import { runPolicyCli } from "./policyCli.js";
import { runUiCli } from "./uiCli.js";
import type { CliIo } from "./types.js";

type Flags = ReadonlyMap<string, string | boolean>;
type Handler = (
  positionals: readonly string[],
  flags: Flags,
  io: CliIo,
) => Promise<number> | number;

const HANDLERS = new Map<string, Handler>([
  ["policy", (pos, flags, io) => runPolicyCli(pos, flags, io)],
  ["license", (pos, flags, io) => runLicenseCli(pos, flags, io)],
  ["ui", (_pos, flags, io) => runUiCli(flags, io)],
]);

/** Returns the handler for policy, license, or ui, or undefined for other commands. */
export function ownerCommandHandler(command: string): Handler | undefined {
  if (!HANDLERS.has(command)) return undefined;
  return HANDLERS.get(command);
}
