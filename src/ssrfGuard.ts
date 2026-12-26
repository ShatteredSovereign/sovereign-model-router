/**
 * Fail-closed SSRF and TLS guard for outbound provider endpoints.
 * Blocks non-HTTP(S) schemes, credentialed URLs, and private/loopback/
 * link-local/metadata destinations unless a contracted deployment opts in.
 *
 * @packageDocumentation
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { METADATA_HOSTNAMES } from "./constants.js";
import { isBlockedIpLiteral, isIpLiteral, stripIpBrackets } from "./ipClassify.js";
import { ProviderHttpError } from "./httpClient.js";
import { tryParseUrl } from "./endpointLocal.js";

/** Resolves a hostname to IP address strings. */
export type HostLookup = (hostname: string) => Promise<readonly string[]>;

/** Per-endpoint SSRF and TLS policy. */
export interface EndpointSafetyPolicy {
  /** When true, private/loopback/link-local destinations are permitted. */
  readonly allowPrivateNetwork: boolean;
  /** When true, plaintext HTTP is permitted. HTTPS is required otherwise. */
  readonly allowInsecureHttp: boolean;
}

const LOOPBACK_HOSTS = new Set<string>(["localhost", "localhost."]);

/** Default DNS lookup used by the SSRF guard. */
export async function defaultHostLookup(hostname: string): Promise<readonly string[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => entry.address);
}

function normalizeHost(hostname: string): string {
  return stripIpBrackets(hostname).replace(/\.$/, "").toLowerCase();
}

function isLoopbackHostname(host: string): boolean {
  return LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");
}

function reject(message: string): never {
  throw new ProviderHttpError(message, false);
}

function assertSchemeAndTls(parsed: URL, policy: EndpointSafetyPolicy): void {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    reject(`Endpoint scheme "${parsed.protocol}" is not allowed; use https:`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    reject("Endpoint URL must not include credentials");
  }
  if (parsed.protocol === "http:" && !policy.allowInsecureHttp) {
    reject("Endpoint must use https: unless allowInsecureHttp is explicitly enabled");
  }
}

function hostLooksPrivate(host: string): boolean {
  if (isLoopbackHostname(host) || METADATA_HOSTNAMES.has(host)) return true;
  return isIpLiteral(host) && isBlockedIpLiteral(host);
}

function assertLiteralHost(host: string, policy: EndpointSafetyPolicy): void {
  if (METADATA_HOSTNAMES.has(host) && !policy.allowPrivateNetwork) {
    reject(`Endpoint host "${host}" is a blocked metadata destination`);
  }
  if (!hostLooksPrivate(host)) return;
  if (!policy.allowPrivateNetwork) {
    reject(`Endpoint host "${host}" resolves to a blocked private, loopback, link-local, or metadata address`);
  }
}

async function assertResolvedAddresses(
  host: string,
  policy: EndpointSafetyPolicy,
  lookupImpl: HostLookup,
): Promise<void> {
  if (isIpLiteral(host) || isLoopbackHostname(host)) return;
  let addresses: readonly string[];
  try {
    addresses = await lookupImpl(host);
  } catch {
    reject(`Endpoint host "${host}" could not be resolved`);
  }
  if (addresses.length === 0) reject(`Endpoint host "${host}" could not be resolved`);
  if (policy.allowPrivateNetwork) return;
  for (const address of addresses) {
    if (isBlockedIpLiteral(address)) {
      reject(`Endpoint host "${host}" resolves to a blocked private, loopback, link-local, or metadata address`);
    }
  }
}

/**
 * Validates an outbound provider URL and resolves DNS, failing closed on
 * SSRF-sensitive destinations unless the caller opted in.
 */
export async function assertSafeEndpoint(
  rawUrl: string,
  policy: EndpointSafetyPolicy,
  lookupImpl: HostLookup = defaultHostLookup,
): Promise<URL> {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) reject("Endpoint is not a valid URL");
  assertSchemeAndTls(parsed, policy);
  const host = normalizeHost(parsed.hostname);
  if (host.length === 0) reject("Endpoint URL is missing a hostname");
  assertLiteralHost(host, policy);
  await assertResolvedAddresses(host, policy, lookupImpl);
  return parsed;
}

/** Builds an SSRF policy from optional model flags, defaulting to fail-closed. */
export function endpointPolicyFromFlags(
  allowPrivateNetwork: boolean | undefined,
  allowInsecureHttp: boolean | undefined,
): EndpointSafetyPolicy {
  return {
    allowPrivateNetwork: allowPrivateNetwork === true,
    allowInsecureHttp: allowInsecureHttp === true,
  };
}
