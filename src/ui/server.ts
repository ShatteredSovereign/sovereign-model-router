/**
 * Local-only HTTP server for the sovereign-model-router UI (127.0.0.1 only).
 *
 * @packageDocumentation
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readLocalChangelogMarkdown } from "../changelogLoad.js";
import { EMBEDDED_LICENSE_PUBLIC_KEY } from "../support/license-public-key.js";
import { DEFAULT_LICENSE_STATE_FILE } from "../support/license-store.js";
import { handleUiRequest } from "./routes.js";
import { createUiRuntime, type UiRuntime } from "./runtime.js";
import { DEFAULT_UI_STATE_FILE, loadUiState } from "./state.js";
import { HTTP_BAD_REQUEST, loopbackOrigin, normalizeUiHost, sendJson, UI_LOOPBACK_HOST } from "./httpUtil.js";

/** Running local UI server handle. */
export interface RouterUiServerHandle {
  readonly url: string;
  readonly port: number;
  readonly host: string;
  readonly token: string;
  readonly csrfToken: string;
  close(): Promise<void>;
  readonly stopped: Promise<void>;
}

/** Options for {@link startRouterUiServer}. */
export interface RouterUiServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly cwd?: string;
  readonly uiStatePath?: string;
  readonly licenseStatePath?: string;
  readonly publicKey?: string;
  readonly changelogMarkdown?: string;
  readonly scriptPath?: string;
}

function listenLoopback(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      resolveListen();
    });
  });
}

function boundPort(server: Server): number {
  const addr = server.address();
  return typeof addr === "object" && addr !== null ? addr.port : 0;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolveClose, rejectClose) => {
    server.close((err) => {
      if (err) rejectClose(err);
      else resolveClose();
    });
  });
}

function resolvePath(cwd: string, explicit: string | undefined, fallback: string): string {
  if (explicit !== undefined) return explicit;
  return cwd === "" ? fallback : `${cwd.replace(/[\\/]$/, "")}/${fallback}`;
}

async function buildRuntime(options: RouterUiServerOptions, shutdown: () => void): Promise<UiRuntime> {
  const cwd = options.cwd ?? "";
  const uiStatePath = resolvePath(cwd, options.uiStatePath, DEFAULT_UI_STATE_FILE);
  const licenseStatePath = resolvePath(cwd, options.licenseStatePath, DEFAULT_LICENSE_STATE_FILE);
  const changelog = options.changelogMarkdown
    ?? readLocalChangelogMarkdown(options.scriptPath, cwd)
    ?? "";
  return createUiRuntime({
    uiStatePath,
    licenseStatePath,
    publicKey: options.publicKey ?? EMBEDDED_LICENSE_PUBLIC_KEY,
    uiState: await loadUiState(uiStatePath),
    changelogMarkdown: changelog,
    requestShutdown: shutdown,
  });
}

function sendBadRequest(res: ServerResponse): void {
  if (!res.headersSent) sendJson(res, HTTP_BAD_REQUEST, { error: "Bad request" });
}

function onUiRequest(runtime: UiRuntime, req: IncomingMessage, res: ServerResponse): void {
  void handleUiRequest(runtime, req, res).catch(() => {
    sendBadRequest(res);
  });
}

function attachHandler(server: Server, runtime: UiRuntime): void {
  server.on("request", (req, res) => {
    onUiRequest(runtime, req, res);
  });
}

/** Starts the local UI bound strictly to 127.0.0.1. */
export async function startRouterUiServer(options: RouterUiServerOptions = {}): Promise<RouterUiServerHandle> {
  const host = normalizeUiHost(options.host);
  if (host === null) throw new Error("UI host must be 127.0.0.1");
  const server = createServer();
  let resolveStopped: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });
  const shutdown = (): void => {
    resolveStopped?.();
  };
  const runtime = await buildRuntime(options, shutdown);
  attachHandler(server, runtime);
  await listenLoopback(server, options.port ?? 0, host);
  const actualPort = boundPort(server);
  runtime.port = actualPort;
  runtime.origin = loopbackOrigin(actualPort);
  const token = runtime.sessionToken;
  return {
    url: `${runtime.origin}/?token=${token}`,
    port: actualPort,
    host: UI_LOOPBACK_HOST,
    token,
    csrfToken: runtime.csrfToken,
    close: () => closeServer(server),
    stopped,
  };
}
