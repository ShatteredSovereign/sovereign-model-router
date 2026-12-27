/**
 * Session token, CSRF, and Origin checks for the local UI.
 *
 * @packageDocumentation
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

const TOKEN_BYTES = 32;

/** Creates a hex token for one UI server process. */
export function createUiToken(): string {
  return randomBytes(TOKEN_BYTES).toString("hex");
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  return typeof raw === "string" ? raw : undefined;
}

function originFromUrl(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  try {
    return new URL(raw).origin;
  } catch {
    // intentional-fallback: a malformed Origin/Referer is treated as missing.
    return undefined;
  }
}

/** True when Origin or Referer matches the bound loopback origin. */
export function isSameOriginRequest(req: IncomingMessage, expectedOrigin: string): boolean {
  const origin = headerValue(req, "origin");
  if (origin !== undefined) return origin === expectedOrigin;
  return originFromUrl(headerValue(req, "referer")) === expectedOrigin;
}

/** Constant-time comparison of two tokens. */
export function tokensMatch(expected: string, submitted: string | undefined): boolean {
  if (submitted === undefined) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(submitted, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return undefined;
}

function bearerToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const prefix = "Bearer ";
  return header.startsWith(prefix) ? header.slice(prefix.length) : undefined;
}

/** Reads the per-session auth token from query, cookie, or Authorization. */
export function readSessionToken(req: IncomingMessage, url: URL): string | undefined {
  const query = url.searchParams.get("token") ?? undefined;
  if (query !== undefined && query.length > 0) return query;
  const header = headerValue(req, "x-smr-token") ?? bearerToken(headerValue(req, "authorization"));
  if (header !== undefined) return header;
  return cookieValue(headerValue(req, "cookie"), "smr_session");
}

/** Reads the CSRF token from header or form/json field. */
export function readCsrfToken(req: IncomingMessage, bodyToken: string | undefined): string | undefined {
  return headerValue(req, "x-csrf-token") ?? bodyToken;
}
