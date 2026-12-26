import { describe, expect, it } from "vitest";
import {
  assertSafeEndpoint,
  defaultHostLookup,
  endpointPolicyFromFlags,
  isBlockedIpLiteral,
  isIpLiteral,
  ProviderHttpError,
} from "../src/index.js";

const closed = endpointPolicyFromFlags(undefined, undefined);
const openPrivate = endpointPolicyFromFlags(true, true);

describe("IP classification", () => {
  it("blocks loopback, RFC1918, link-local, metadata, CGNAT, and mapped IPv6", () => {
    expect(isBlockedIpLiteral("127.0.0.1")).toBe(true);
    expect(isBlockedIpLiteral("10.0.0.5")).toBe(true);
    expect(isBlockedIpLiteral("172.16.0.10")).toBe(true);
    expect(isBlockedIpLiteral("192.168.1.50")).toBe(true);
    expect(isBlockedIpLiteral("169.254.169.254")).toBe(true);
    expect(isBlockedIpLiteral("100.64.0.1")).toBe(true);
    expect(isBlockedIpLiteral("0.0.0.0")).toBe(true);
    expect(isBlockedIpLiteral("::1")).toBe(true);
    expect(isBlockedIpLiteral("[::1]")).toBe(true);
    expect(isBlockedIpLiteral("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedIpLiteral("fc00::1")).toBe(true);
    expect(isBlockedIpLiteral("fe80::1")).toBe(true);
    expect(isIpLiteral("8.8.8.8")).toBe(true);
    expect(isBlockedIpLiteral("8.8.8.8")).toBe(false);
    expect(isBlockedIpLiteral("1.1.1.1")).toBe(false);
  });
});

describe("assertSafeEndpoint", () => {
  it("allows public HTTPS hosts and rejects non-HTTP schemes, credentials, and HTTP by default", async () => {
    const lookup = async (): Promise<readonly string[]> => ["1.1.1.1"];
    const ok = await assertSafeEndpoint("https://llm.example.com/v1/chat/completions", closed, lookup);
    expect(ok.protocol).toBe("https:");

    await expect(assertSafeEndpoint("file:///etc/passwd", closed, lookup)).rejects.toThrow(ProviderHttpError);
    await expect(assertSafeEndpoint("ftp://example.com/v1", closed, lookup)).rejects.toThrow(/scheme/);
    await expect(assertSafeEndpoint("https://user:pass@llm.example.com/v1", closed, lookup)).rejects.toThrow(/credentials/);
    await expect(assertSafeEndpoint("http://llm.example.com/v1", closed, lookup)).rejects.toThrow(/https/);
    await expect(assertSafeEndpoint("not a url", closed, lookup)).rejects.toThrow(/valid URL/);
  });

  it("fail-closes private, loopback, link-local, and metadata destinations unless opted in", async () => {
    const lookup = async (): Promise<readonly string[]> => ["1.1.1.1"];
    await expect(assertSafeEndpoint("https://127.0.0.1/v1", closed, lookup)).rejects.toThrow(/blocked/);
    await expect(assertSafeEndpoint("https://169.254.169.254/latest", closed, lookup)).rejects.toThrow(/blocked/);
    await expect(assertSafeEndpoint("https://localhost/v1", closed, lookup)).rejects.toThrow(/blocked/);
    await expect(assertSafeEndpoint("https://metadata.google.internal/v1", closed, lookup)).rejects.toThrow(/blocked|metadata/);
    await expect(assertSafeEndpoint("https://10.0.0.8/v1", closed, lookup)).rejects.toThrow(/blocked/);

    const allowed = await assertSafeEndpoint("http://127.0.0.1:8000/v1", openPrivate, lookup);
    expect(allowed.hostname).toBe("127.0.0.1");
  });

  it("fail-closes DNS results that resolve to private addresses and DNS failures", async () => {
    await expect(
      assertSafeEndpoint("https://evil.example/v1", closed, async () => ["127.0.0.1"]),
    ).rejects.toThrow(/blocked/);
    await expect(
      assertSafeEndpoint("https://evil.example/v1", closed, async () => ["169.254.169.254"]),
    ).rejects.toThrow(/blocked/);
    await expect(
      assertSafeEndpoint("https://missing.example/v1", closed, async () => {
        throw new Error("ENOTFOUND");
      }),
    ).rejects.toThrow(/could not be resolved/);
    await expect(
      assertSafeEndpoint("https://empty.example/v1", closed, async () => []),
    ).rejects.toThrow(/could not be resolved/);
  });

  it("resolves localhost through the default DNS lookup", async () => {
    const addresses = await defaultHostLookup("localhost");
    expect(addresses.length).toBeGreaterThan(0);
  });
});
