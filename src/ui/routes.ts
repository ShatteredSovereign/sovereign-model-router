/**
 * Authenticated HTTP routes for the loopback UI.
 *
 * @packageDocumentation
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { compareAgainstChangelog } from "../changelogCheck.js";
import { formatChangelogDelta } from "../changelogFormat.js";
import { PACKAGE_VERSION } from "../constants.js";
import { activateLicenseKey, loadLicenseStatus } from "../support/license-store.js";
import { isSameOriginRequest, readCsrfToken, readSessionToken, tokensMatch } from "./csrf.js";
import {
  hostHeaderMatches,
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_METHOD_NOT_ALLOWED,
  HTTP_NOT_FOUND,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
  parseJsonObject,
  readRequestBody,
  sendAsset,
  sendHtml,
  sendJson,
  sendRedirect,
  sessionCookie,
} from "./httpUtil.js";
import { renderAuthRequiredHtml, renderUiHtml, UI_CLIENT_SCRIPT, UI_STYLES } from "./pageHtml.js";
import { applyPolicyUpdate, applyProviderUpdate, maskedProviders, saveUiState } from "./state.js";
import { licensePayload, publicStatePayload, type UiRuntime } from "./runtime.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function authed(runtime: UiRuntime, req: IncomingMessage, url: URL): boolean {
  return tokensMatch(runtime.sessionToken, readSessionToken(req, url));
}

function hostOk(runtime: UiRuntime, req: IncomingMessage): boolean {
  const host = typeof req.headers.host === "string" ? req.headers.host : undefined;
  return hostHeaderMatches(host, runtime.port);
}

async function readBodyObject(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return parseJsonObject(await readRequestBody(req));
}

function csrfOk(runtime: UiRuntime, req: IncomingMessage, body: Record<string, unknown> | null): boolean {
  const field = body !== null && typeof body["csrf"] === "string" ? body["csrf"] : undefined;
  return tokensMatch(runtime.csrfToken, readCsrfToken(req, field));
}

function reject(res: ServerResponse, status: number, error: string): void {
  sendJson(res, status, { error });
}

async function guardMutating(
  runtime: UiRuntime,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | null> {
  if (!isSameOriginRequest(req, runtime.origin)) {
    reject(res, HTTP_FORBIDDEN, "Cross-origin request blocked");
    return null;
  }
  const body = await readBodyObject(req);
  if (body === null) {
    reject(res, HTTP_BAD_REQUEST, "Invalid JSON body");
    return null;
  }
  if (!csrfOk(runtime, req, body)) {
    reject(res, HTTP_FORBIDDEN, "Invalid CSRF token");
    return null;
  }
  return body;
}

async function handleProviders(runtime: UiRuntime, body: Record<string, unknown>, res: ServerResponse): Promise<void> {
  runtime.uiState = applyProviderUpdate(runtime.uiState, {
    openai: body["openai"],
    anthropic: body["anthropic"],
    gemini: body["gemini"],
    xai: body["xai"],
  });
  await saveUiState(runtime.uiStatePath, runtime.uiState);
  sendJson(res, HTTP_OK, { ok: true, providers: maskedProviders(runtime.uiState) });
}

async function handlePolicy(runtime: UiRuntime, body: Record<string, unknown>, res: ServerResponse): Promise<void> {
  runtime.uiState = applyPolicyUpdate(runtime.uiState, {
    sessionCapCents: body["sessionCapCents"],
    dailyCapCents: body["dailyCapCents"],
    tierBudgetsCents: body["tierBudgetsCents"],
    failureThreshold: body["failureThreshold"],
    cooldownMs: body["cooldownMs"],
  });
  await saveUiState(runtime.uiStatePath, runtime.uiState);
  sendJson(res, HTTP_OK, { ok: true, policy: runtime.uiState.policy });
}

async function handleLicenseGet(runtime: UiRuntime, res: ServerResponse): Promise<void> {
  if (runtime.publicKey === null) {
    sendJson(res, HTTP_OK, { activated: false, reason: "missing_public_key", phoneHome: false });
    return;
  }
  const status = await loadLicenseStatus(runtime.licenseStatePath, runtime.publicKey);
  sendJson(res, HTTP_OK, licensePayload(status.activated, status.entitlement, status.reason));
}

async function handleLicenseActivate(runtime: UiRuntime, body: Record<string, unknown>, res: ServerResponse): Promise<void> {
  if (runtime.publicKey === null) {
    reject(res, HTTP_BAD_REQUEST, "Missing license public key");
    return;
  }
  const key = typeof body["key"] === "string" ? body["key"] : "";
  const result = await activateLicenseKey(runtime.licenseStatePath, key, runtime.publicKey);
  if (!result.ok) {
    reject(res, HTTP_BAD_REQUEST, result.reason);
    return;
  }
  sendJson(res, HTTP_OK, licensePayload(true, result.entitlement, null));
}

function handleUpdates(runtime: UiRuntime, res: ServerResponse): void {
  const result = compareAgainstChangelog(runtime.changelogMarkdown, PACKAGE_VERSION);
  sendJson(res, HTTP_OK, {
    ...result,
    text: formatChangelogDelta(result.changelogDelta, { format: "text" }),
    phoneHome: false,
  });
}

async function dispatchPost(runtime: UiRuntime, req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const body = await guardMutating(runtime, req, res);
  if (body === null) return;
  if (path === "/api/providers") return handleProviders(runtime, body, res);
  if (path === "/api/policy") return handlePolicy(runtime, body, res);
  if (path === "/api/license/activate") return handleLicenseActivate(runtime, body, res);
  if (path === "/api/updates/check") return handleUpdates(runtime, res);
  if (path === "/api/shutdown") {
    sendJson(res, HTTP_OK, { ok: true });
    runtime.requestShutdown();
    return;
  }
  reject(res, HTTP_NOT_FOUND, "Not found");
}

function servePublicAsset(path: string, res: ServerResponse): boolean {
  if (path === "/app.css") {
    sendAsset(res, "text/css; charset=utf-8", UI_STYLES);
    return true;
  }
  if (path === "/app.js") {
    sendAsset(res, "text/javascript; charset=utf-8", UI_CLIENT_SCRIPT);
    return true;
  }
  return false;
}

function serveHome(runtime: UiRuntime, url: URL, res: ServerResponse): void {
  if (url.searchParams.get("token") !== null) {
    sendRedirect(res, "/", { "set-cookie": sessionCookie(runtime.sessionToken) });
    return;
  }
  sendHtml(res, HTTP_OK, renderUiHtml(runtime.csrfToken));
}

async function serveAuthedGet(runtime: UiRuntime, url: URL, res: ServerResponse): Promise<void> {
  const path = url.pathname;
  if (path === "/") return serveHome(runtime, url, res);
  if (path === "/api/health") return sendJson(res, HTTP_OK, { ok: true, bind: "127.0.0.1" });
  if (path === "/api/state") return sendJson(res, HTTP_OK, publicStatePayload(runtime, maskedProviders(runtime.uiState)));
  if (path === "/api/license") return handleLicenseGet(runtime, res);
  reject(res, HTTP_NOT_FOUND, "Not found");
}

async function dispatchGet(runtime: UiRuntime, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (servePublicAsset(url.pathname, res)) return;
  if (!authed(runtime, req, url)) {
    if (url.pathname === "/") return sendHtml(res, HTTP_UNAUTHORIZED, renderAuthRequiredHtml());
    return reject(res, HTTP_UNAUTHORIZED, "Unauthorized");
  }
  await serveAuthedGet(runtime, url, res);
}

/** Handles one UI HTTP request. */
export async function handleUiRequest(runtime: UiRuntime, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!hostOk(runtime, req)) {
    reject(res, HTTP_FORBIDDEN, "Host must be 127.0.0.1");
    return;
  }
  const url = new URL(req.url ?? "/", runtime.origin);
  const method = req.method ?? "GET";
  if (MUTATING.has(method)) {
    if (!authed(runtime, req, url)) return reject(res, HTTP_UNAUTHORIZED, "Unauthorized");
    await dispatchPost(runtime, req, res, url.pathname);
    return;
  }
  if (method !== "GET" && method !== "HEAD") {
    reject(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
    return;
  }
  await dispatchGet(runtime, req, res, url);
}
