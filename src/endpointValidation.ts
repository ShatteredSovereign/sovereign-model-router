/**
 * Static endpoint, customBaseUrl, TLS, and SSRF flag validation for router configs.
 *
 * @packageDocumentation
 */
import { METADATA_HOSTNAMES, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS } from "./constants.js";
import { isLocalEndpointUrl, tryParseUrl } from "./endpointLocal.js";
import { isBlockedIpLiteral, stripIpBrackets } from "./ipClassify.js";
import { containsNul } from "./inputGuards.js";
import type { ModelProfile } from "./types.js";

/** Collects endpoint validation errors and warnings. */
export interface EndpointValidationSink {
  readonly prefix: string;
  readonly errors: string[];
  readonly warnings: string[];
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hostOf(parsed: URL): string {
  return stripIpBrackets(parsed.hostname).replace(/\.$/, "").toLowerCase();
}

function checkTransport(parsed: URL, model: Partial<ModelProfile>, field: string, sink: EndpointValidationSink): void {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    sink.errors.push(`${sink.prefix}.${field} must use http: or https:.`);
    return;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    sink.errors.push(`${sink.prefix}.${field} must not include credentials.`);
  }
  if (parsed.protocol === "http:" && model.allowInsecureHttp !== true) {
    sink.errors.push(`${sink.prefix}.${field} must use https: unless allowInsecureHttp is true.`);
  }
}

function checkPrivateHost(parsed: URL, model: Partial<ModelProfile>, field: string, sink: EndpointValidationSink): void {
  const host = hostOf(parsed);
  const blocked = host === "localhost" || host.endsWith(".localhost") || METADATA_HOSTNAMES.has(host) || isBlockedIpLiteral(host);
  if (blocked && model.allowPrivateNetwork !== true) {
    sink.errors.push(`${sink.prefix}.${field} host "${parsed.hostname}" is blocked unless allowPrivateNetwork is true.`);
  }
}

function checkLocalClaim(parsed: URL, model: Partial<ModelProfile>, raw: string, sink: EndpointValidationSink): void {
  if (model.local === true && model.endpoint && !isLocalEndpointUrl(raw)) {
    sink.warnings.push(`${sink.prefix} is marked local=true but endpoint host "${parsed.hostname}" is not loopback/private.`);
  }
}

function validateUrlField(
  raw: unknown,
  field: "endpoint" | "customBaseUrl",
  model: Partial<ModelProfile>,
  sink: EndpointValidationSink,
): void {
  if (raw === undefined) return;
  if (!isNonEmptyString(raw)) {
    sink.errors.push(`${sink.prefix}.${field} must be a non-empty URL string.`);
    return;
  }
  if (containsNul(raw)) {
    sink.errors.push(`${sink.prefix}.${field} must not contain NUL bytes.`);
    return;
  }
  const parsed = tryParseUrl(raw);
  if (!parsed) {
    sink.errors.push(`${sink.prefix}.${field} is not a valid URL.`);
    return;
  }
  checkTransport(parsed, model, field, sink);
  checkPrivateHost(parsed, model, field, sink);
  if (field === "endpoint") checkLocalClaim(parsed, model, raw, sink);
}

function validateBooleanFlag(value: unknown, field: string, sink: EndpointValidationSink): void {
  if (value === undefined) return;
  if (typeof value !== "boolean") {
    sink.errors.push(`${sink.prefix}.${field} must be a boolean.`);
  }
}

function validateTimeout(model: Partial<ModelProfile>, sink: EndpointValidationSink): void {
  if (model.timeoutMs === undefined) return;
  const value = model.timeoutMs;
  if (typeof value !== "number" || !Number.isFinite(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) {
    sink.errors.push(`${sink.prefix}.timeoutMs must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}.`);
  }
}

/** Validates endpoint URLs, custom bases, TLS/SSRF flags, and per-model timeouts. */
export function validateModelEndpoints(model: Partial<ModelProfile>, sink: EndpointValidationSink): void {
  validateUrlField(model.endpoint, "endpoint", model, sink);
  validateUrlField(model.customBaseUrl, "customBaseUrl", model, sink);
  validateBooleanFlag(model.allowPrivateNetwork, "allowPrivateNetwork", sink);
  validateBooleanFlag(model.allowInsecureHttp, "allowInsecureHttp", sink);
  validateTimeout(model, sink);
  if (model.provider === "custom" && model.customBaseUrl === undefined && model.endpoint === undefined) {
    sink.errors.push(`${sink.prefix} provider "custom" requires customBaseUrl or endpoint.`);
  }
}
