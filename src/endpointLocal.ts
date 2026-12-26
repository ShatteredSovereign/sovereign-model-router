/**
 * Loopback and RFC1918 endpoint checks used by local-only routing and config validation.
 *
 * @packageDocumentation
 */
import {
  IPV4_CLASS_A_PRIVATE,
  IPV4_CLASS_B_FIRST,
  IPV4_CLASS_B_MAX_SECOND,
  IPV4_CLASS_B_MIN_SECOND,
  IPV4_CLASS_C_FIRST,
  IPV4_CLASS_C_SECOND,
  IPV4_LOOPBACK_PREFIX,
  IPV4_MAX_OCTET,
} from "./constants.js";

const LOOPBACK_HOSTS = new Set<string>(["localhost", "127.0.0.1", "::1", "[::1]"]);

function parseIpv4Octets(host: string): readonly [number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  const valid = nums.every((n) => Number.isInteger(n) && n >= 0 && n <= IPV4_MAX_OCTET);
  return valid ? [nums[0] ?? -1, nums[1] ?? -1] : null;
}

function isPrivateIpv4(host: string): boolean {
  const octets = parseIpv4Octets(host);
  if (!octets) return false;
  const [first, second] = octets;
  if (first === IPV4_CLASS_A_PRIVATE || first === IPV4_LOOPBACK_PREFIX) return true;
  if (first === IPV4_CLASS_C_FIRST && second === IPV4_CLASS_C_SECOND) return true;
  return first === IPV4_CLASS_B_FIRST && second >= IPV4_CLASS_B_MIN_SECOND && second <= IPV4_CLASS_B_MAX_SECOND;
}

/** Return true when a hostname resolves strictly to loopback or RFC1918 local network. */
export function isLocalEndpointUrl(endpoint: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) {
    return true;
  }
  return isPrivateIpv4(host);
}

/** Parses a URL string, returning null when the value is not a valid URL. */
export function tryParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}
