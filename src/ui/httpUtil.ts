/**
 * Bounded HTTP helpers for the local model-router UI.
 *
 * @packageDocumentation
 */
import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_BODY_BYTES = 262_144;
const HTTP_SEE_OTHER = 303;

/** HTTP 200 OK. */
export const HTTP_OK = 200;
/** HTTP 400 Bad Request. */
export const HTTP_BAD_REQUEST = 400;
/** HTTP 401 Unauthorized. */
export const HTTP_UNAUTHORIZED = 401;
/** HTTP 403 Forbidden. */
export const HTTP_FORBIDDEN = 403;
/** HTTP 404 Not Found. */
export const HTTP_NOT_FOUND = 404;
/** HTTP 405 Method Not Allowed. */
export const HTTP_METHOD_NOT_ALLOWED = 405;

/** Canonical loopback bind address for the local UI. */
export const UI_LOOPBACK_HOST = "127.0.0.1";

function isStrictLoopbackHost(host: string): boolean {
  return host.trim() === UI_LOOPBACK_HOST;
}

/**
 * Normalizes a requested UI host. Only `127.0.0.1` is accepted.
 * Returns null when the host is not the strict loopback address.
 */
export function normalizeUiHost(host: string | undefined): string | null {
  const value = host === undefined || host.trim() === "" ? UI_LOOPBACK_HOST : host.trim();
  return isStrictLoopbackHost(value) ? UI_LOOPBACK_HOST : null;
}

/** Formats an HTTP origin for the bound loopback host and port. */
export function loopbackOrigin(port: number): string {
  return `http://${UI_LOOPBACK_HOST}:${String(port)}`;
}

/** True when a Host header names this loopback origin. */
export function hostHeaderMatches(hostHeader: string | undefined, port: number): boolean {
  if (hostHeader === undefined) return false;
  const expected = `${UI_LOOPBACK_HOST}:${String(port)}`;
  return hostHeader.trim().toLowerCase() === expected;
}

/** Security headers applied to every UI response. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'",
};

/** Writes a JSON response with security headers. */
export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" });
  res.end(body);
}

/** Writes an HTML response with security headers. */
export function sendHtml(res: ServerResponse, status: number, html: string, extra?: Record<string, string>): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8", ...extra });
  res.end(html);
}

/** Writes a JavaScript or CSS asset. */
export function sendAsset(res: ServerResponse, contentType: string, body: string): void {
  res.writeHead(HTTP_OK, { ...SECURITY_HEADERS, "content-type": contentType });
  res.end(body);
}

/** Redirects to a same-origin path. */
export function sendRedirect(res: ServerResponse, location: string, extra?: Record<string, string>): void {
  res.writeHead(HTTP_SEE_OTHER, { ...SECURITY_HEADERS, location, ...extra });
  res.end();
}

/** Reads a request body with a hard size cap. */
export async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new Error("BODY_TOO_LARGE");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Parses a JSON object body, or null when malformed. */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  if (raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    // intentional-fallback: malformed JSON is rejected by the caller.
    return null;
  }
}

/** Session cookie header for the loopback UI. */
export function sessionCookie(token: string): string {
  return `smr_session=${token}; HttpOnly; SameSite=Strict; Path=/`;
}
