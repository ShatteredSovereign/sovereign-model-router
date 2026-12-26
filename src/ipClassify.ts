/**
 * Pure IP classification for SSRF defense: loopback, private, link-local,
 * CGNAT, multicast, and cloud metadata ranges.
 *
 * @packageDocumentation
 */
import {
  IPV4_BENCHMARK_FIRST,
  IPV4_BENCHMARK_MAX_SECOND,
  IPV4_BENCHMARK_MIN_SECOND,
  IPV4_CGNAT_FIRST,
  IPV4_CGNAT_MAX_SECOND,
  IPV4_CGNAT_MIN_SECOND,
  IPV4_CLASS_A_PRIVATE,
  IPV4_CLASS_B_FIRST,
  IPV4_CLASS_B_MAX_SECOND,
  IPV4_CLASS_B_MIN_SECOND,
  IPV4_CLASS_C_FIRST,
  IPV4_CLASS_C_SECOND,
  IPV4_IETF_SECOND,
  IPV4_IETF_THIRD,
  IPV4_LINK_LOCAL_FIRST,
  IPV4_LINK_LOCAL_SECOND,
  IPV4_LOOPBACK_PREFIX,
  IPV4_MAX_OCTET,
  IPV4_METADATA_HOST,
  IPV4_MULTICAST_MIN,
  IPV4_UNSPECIFIED_PREFIX,
  IPV6_LINK_LOCAL_MASK,
  IPV6_LINK_LOCAL_VALUE,
  IPV6_MAPPED_MARKER,
  IPV6_MULTICAST_MASK,
  IPV6_MULTICAST_VALUE,
  IPV6_ULA_MASK,
  IPV6_ULA_VALUE,
} from "./constants.js";

/** Four IPv4 octets. */
export type Ipv4Octets = readonly [number, number, number, number];

/** Strips surrounding brackets from an IPv6 hostname literal. */
export function stripIpBrackets(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) return host.slice(1, -1);
  return host;
}

function octetAt(parts: readonly string[], index: number): number | null {
  const raw = parts[index];
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > IPV4_MAX_OCTET) return null;
  return String(value) === raw ? value : null;
}

/** Parses a dotted-decimal IPv4 address, returning null when the host is not IPv4. */
export function parseIpv4Octets(host: string): Ipv4Octets | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const a = octetAt(parts, 0);
  const b = octetAt(parts, 1);
  const c = octetAt(parts, 2);
  const d = octetAt(parts, 3);
  if (a === null || b === null || c === null || d === null) return null;
  return [a, b, c, d];
}

function isRfc1918(a: number, b: number): boolean {
  if (a === IPV4_CLASS_A_PRIVATE) return true;
  if (a === IPV4_CLASS_C_FIRST && b === IPV4_CLASS_C_SECOND) return true;
  return a === IPV4_CLASS_B_FIRST && b >= IPV4_CLASS_B_MIN_SECOND && b <= IPV4_CLASS_B_MAX_SECOND;
}

function isCgnatOrLinkLocal(a: number, b: number): boolean {
  if (a === IPV4_LINK_LOCAL_FIRST && b === IPV4_LINK_LOCAL_SECOND) return true;
  return a === IPV4_CGNAT_FIRST && b >= IPV4_CGNAT_MIN_SECOND && b <= IPV4_CGNAT_MAX_SECOND;
}

function isBenchmarkOrIetf(octets: Ipv4Octets): boolean {
  const [a, b, c] = octets;
  if (a === IPV4_CLASS_C_FIRST && b === IPV4_IETF_SECOND && c === IPV4_IETF_THIRD) return true;
  return a === IPV4_BENCHMARK_FIRST && b >= IPV4_BENCHMARK_MIN_SECOND && b <= IPV4_BENCHMARK_MAX_SECOND;
}

function isSpecialUseIpv4(octets: Ipv4Octets): boolean {
  if (isCgnatOrLinkLocal(octets[0], octets[1])) return true;
  if (isBenchmarkOrIetf(octets)) return true;
  return octets[0] >= IPV4_MULTICAST_MIN;
}

function isPrivateOrLocalIpv4(octets: Ipv4Octets): boolean {
  const [a] = octets;
  if (a === IPV4_UNSPECIFIED_PREFIX || a === IPV4_LOOPBACK_PREFIX) return true;
  if (isRfc1918(a, octets[1])) return true;
  return isSpecialUseIpv4(octets);
}

/** True when an IPv4 literal is loopback, private, link-local, metadata, or otherwise non-public. */
export function isBlockedIpv4(host: string): boolean {
  if (host === IPV4_METADATA_HOST) return true;
  const octets = parseIpv4Octets(host);
  return octets !== null && isPrivateOrLocalIpv4(octets);
}

function parseHextet(raw: string): number | null {
  if (!/^[0-9a-f]{1,4}$/i.test(raw)) return null;
  return Number.parseInt(raw, 16);
}

function splitHextets(raw: string): string[] {
  return raw === "" ? [] : raw.split(":");
}

function parseHextetList(parts: readonly string[]): number[] | null {
  const out: number[] = [];
  for (const part of parts) {
    const n = parseHextet(part);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

function expandCompressed(head: readonly string[], tail: readonly string[]): number[] | null {
  const left = parseHextetList(head);
  const right = parseHextetList(tail);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function expandUncompressed(parts: readonly string[]): number[] | null {
  if (parts.length !== 8) return null;
  return parseHextetList(parts);
}

function mappedIpv4FromDotted(host: string): number[] | null {
  const lastColon = host.lastIndexOf(":");
  if (lastColon < 0) return null;
  const ipv4 = parseIpv4Octets(host.slice(lastColon + 1));
  if (!ipv4) return null;
  const prefix = expandIpv6Core(`${host.slice(0, lastColon)}:0:0`);
  if (!prefix) return null;
  prefix[6] = ((ipv4[0] << 8) | ipv4[1]) & 0xffff;
  prefix[7] = ((ipv4[2] << 8) | ipv4[3]) & 0xffff;
  return prefix;
}

function expandIpv6Core(zoneless: string): number[] | null {
  if (zoneless.includes(".")) return mappedIpv4FromDotted(zoneless);
  const halves = zoneless.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 1) return expandUncompressed(splitHextets(halves[0] ?? ""));
  return expandCompressed(splitHextets(halves[0] ?? ""), splitHextets(halves[1] ?? ""));
}

function expandIpv6(host: string): number[] | null {
  const zoneless = host.split("%")[0] ?? host;
  const parts = expandIpv6Core(zoneless);
  return parts !== null && parts.length === 8 ? parts : null;
}

function isIpv4Mapped(parts: readonly number[]): boolean {
  return parts[0] === 0 && parts[1] === 0 && parts[2] === 0 && parts[3] === 0 && parts[4] === 0 && parts[5] === IPV6_MAPPED_MARKER;
}

function mappedIpv4(parts: readonly number[]): string | null {
  if (!isIpv4Mapped(parts)) return null;
  const hi = parts[6] ?? 0;
  const lo = parts[7] ?? 0;
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isUnspecifiedOrLoopbackV6(parts: readonly number[]): boolean {
  const headZero = parts.slice(0, 7).every((p) => p === 0);
  if (parts.every((p) => p === 0)) return true;
  return headZero && parts[7] === 1;
}

function isBlockedIpv6Parts(parts: readonly number[]): boolean {
  const mapped = mappedIpv4(parts);
  if (mapped) return isBlockedIpv4(mapped);
  if (isUnspecifiedOrLoopbackV6(parts)) return true;
  const first = parts[0] ?? 0;
  if ((first & IPV6_ULA_MASK) === IPV6_ULA_VALUE) return true;
  if ((first & IPV6_LINK_LOCAL_MASK) === IPV6_LINK_LOCAL_VALUE) return true;
  return (first & IPV6_MULTICAST_MASK) === IPV6_MULTICAST_VALUE;
}

/** True when an IPv6 literal is loopback, unique-local, link-local, mapped-private, or multicast. */
export function isBlockedIpv6(host: string): boolean {
  const parts = expandIpv6(stripIpBrackets(host).toLowerCase());
  return parts !== null && isBlockedIpv6Parts(parts);
}

/** True when a hostname is an IP literal in a blocked SSRF range. */
export function isBlockedIpLiteral(host: string): boolean {
  const bare = stripIpBrackets(host).toLowerCase();
  if (bare.includes(":")) return isBlockedIpv6(bare);
  return isBlockedIpv4(bare);
}

/** True when the host string is an IPv4 or IPv6 literal. */
export function isIpLiteral(host: string): boolean {
  const bare = stripIpBrackets(host);
  if (bare.includes(":")) return expandIpv6(bare.toLowerCase()) !== null;
  return parseIpv4Octets(bare) !== null;
}
