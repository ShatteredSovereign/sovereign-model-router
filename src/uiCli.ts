/**
 * CLI launcher for `ui` / `smr ui`: loopback bind, --port, --no-open.
 *
 * @packageDocumentation
 */
import { CLI_USAGE_EXIT } from "./constants.js";
import { readLicenseKeyFile } from "./support/license-store.js";
import { openBrowserUrl } from "./ui/openBrowser.js";
import { startRouterUiServer } from "./ui/server.js";
import type { CliIo } from "./types.js";

const MAX_PORT = 65535;

type Flags = ReadonlyMap<string, string | boolean>;

function str(flags: Flags, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

function parsePort(raw: string | undefined): number | null {
  if (raw === undefined) return 0;
  if (!/^\d{1,5}$/.test(raw)) return null;
  const port = Number(raw);
  return port <= MAX_PORT ? port : null;
}

function waitUntilStopped(io: CliIo): Promise<void> {
  if (io.uiHoldUntilStop !== undefined) return io.uiHoldUntilStop();
  return new Promise((resolveStop) => {
    const stop = (): void => {
      resolveStop();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

async function resolvePublicKey(flags: Flags, io: CliIo): Promise<string | null> {
  const file = str(flags, "--public-key-file");
  if (file !== undefined) return readLicenseKeyFile(file);
  const fromEnv = io.env?.["SOVEREIGN_LICENSE_PUBLIC_KEY"];
  return typeof fromEnv === "string" && fromEnv.trim() !== "" ? fromEnv.trim() : null;
}

function uiServerOptions(flags: Flags, io: CliIo, port: number, publicKey: string | null): Parameters<typeof startRouterUiServer>[0] {
  const state = str(flags, "--state");
  return {
    port,
    cwd: io.cwd ?? "",
    publicKey,
    ...(io.changelogMarkdown !== undefined ? { changelogMarkdown: io.changelogMarkdown } : {}),
    ...(io.scriptPath !== undefined ? { scriptPath: io.scriptPath } : {}),
    ...(state !== undefined ? { uiStatePath: state } : {}),
  };
}

async function closeUiServer(close: () => Promise<void>): Promise<void> {
  try {
    await close();
  } catch {
    // intentional-fallback: the shutdown endpoint may already have closed the listener.
  }
}

/** Starts the detached loopback UI and blocks until shutdown or a stop signal. */
export async function runUiCli(flags: Flags, io: CliIo): Promise<number> {
  const port = parsePort(str(flags, "--port"));
  if (port === null) {
    io.stderr("--port must be an integer from 0 to 65535.\n");
    return CLI_USAGE_EXIT;
  }
  const publicKey = await resolvePublicKey(flags, io);
  const server = await startRouterUiServer(uiServerOptions(flags, io, port, publicKey));
  io.stdout(`sovereign-model-router UI running at ${server.url}\n`);
  if (flags.get("--no-open") !== true) {
    openBrowserUrl(server.url, { env: io.env ?? {}, platform: process.platform, noOpen: false });
  }
  io.uiOnStarted?.(server);
  await Promise.race([waitUntilStopped(io), server.stopped]);
  await closeUiServer(() => server.close());
  return 0;
}
