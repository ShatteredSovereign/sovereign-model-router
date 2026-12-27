import { generateKeyPairSync, sign } from "node:crypto";
import type { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as http from "node:http";
import type { IncomingMessage } from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startRouterUiServer, type RouterUiServerHandle } from "../src/ui/server.js";
import { maskApiKey, isUnchangedMaskedKey, escapeHtml } from "../src/ui/text.js";
import { createUiToken, isSameOriginRequest, tokensMatch } from "../src/ui/csrf.js";
import { hostHeaderMatches, loopbackOrigin, normalizeUiHost, parseJsonObject, sessionCookie } from "../src/ui/httpUtil.js";
import { openBrowserUrl } from "../src/ui/openBrowser.js";
import { applyPolicyUpdate, applyProviderUpdate, emptyUiState, loadUiState, saveUiState } from "../src/ui/state.js";
import { renderUiHtml, UI_CLIENT_SCRIPT } from "../src/ui/pageHtml.js";

const CHANGELOG = `## [0.4.0] - 2026-12-27
### Features
- Loopback UI
`;

let dir = "";
let server: RouterUiServerHandle | undefined;

function currentServer(): RouterUiServerHandle {
  if (server === undefined) throw new Error("UI server is not running");
  return server;
}
let publicPem = "";
let licenseKey = "";

function originOf(handle: RouterUiServerHandle): string {
  return `http://127.0.0.1:${String(handle.port)}`;
}

async function get(handle: RouterUiServerHandle, pathname: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${originOf(handle)}${pathname}`, { headers: { "x-smr-token": handle.token, ...headers } });
}

async function post(
  handle: RouterUiServerHandle,
  pathname: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${originOf(handle)}${pathname}`, {
    method: "POST",
    headers: {
      origin: originOf(handle),
      "x-smr-token": handle.token,
      "x-csrf-token": handle.csrfToken,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function rawRequest(handle: RouterUiServerHandle, opts: http.RequestOptions): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: handle.port, ...opts }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "smr-ui-"));
  const pair = generateKeyPairSync("ed25519");
  publicPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const payloadPart = Buffer.from(JSON.stringify({
    licenseId: "lic-ui",
    accountEmail: "ui@example.com",
    productSku: "sovereign-suite",
    tier: "complex",
    seats: 3,
    issuedAt: 1_767_225_600,
    expiresAt: null,
    kind: "paid",
    license_type: "perpetual_snapshot",
    entitled_through: null,
    snapshot_branch: "0.2",
  }), "utf8").toString("base64url");
  const signature = sign(null, Buffer.from(`SOV1.${payloadPart}`, "ascii"), pair.privateKey).toString("base64url");
  licenseKey = `SOV1.${payloadPart}.${signature}`;
  server = await startRouterUiServer({
    port: 0,
    cwd: dir,
    uiStatePath: path.join(dir, "ui.json"),
    licenseStatePath: path.join(dir, "license.json"),
    publicKey: publicPem,
    changelogMarkdown: CHANGELOG,
  });
});

afterEach(async () => {
  if (server !== undefined) await server.close().catch(() => undefined);
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe("hardened loopback UI server", () => {
  it("binds to 127.0.0.1, requires a session token, and serves the three tabs", async () => {
    const handle = currentServer();
    expect(handle.host).toBe("127.0.0.1");
    expect(handle.url.startsWith("http://127.0.0.1:")).toBe(true);
    const denied = await fetch(`${originOf(handle)}/`);
    expect(denied.status).toBe(401);
    const htmlRes = await fetch(handle.url, { redirect: "manual" });
    expect(htmlRes.status).toBe(303);
    expect(htmlRes.headers.get("set-cookie") ?? "").toContain("smr_session=");
    const html = await (await get(handle, "/")).text();
    expect(html).toContain("BYOK Provider Configuration");
    expect(html).toContain("Routing Policy &amp; Budget Guard");
    expect(html).toContain("License &amp; Updates");
    expect(html).toContain('rel="icon"');
    expect(html).toContain("OpenAI");
    expect(html).toContain("Anthropic");
    expect(html).toContain("Google Gemini");
    expect(html).toContain("xAI");
    expect(html).toContain("inquiries@infinitesystems.org");
    expect(html.toLowerCase()).not.toContain("local ai");
    expect(UI_CLIENT_SCRIPT.toLowerCase()).not.toContain("local ai");
    expect(renderUiHtml("tok\"en")).toContain("tok&quot;en");
    const css = await fetch(`${originOf(handle)}/app.css`);
    expect(css.status).toBe(200);
    const js = await fetch(`${originOf(handle)}/app.js`);
    expect(await js.text()).toContain("/api/shutdown");
  });

  it("rejects non-loopback Host headers, missing CSRF, and cross-origin mutations", async () => {
    const handle = currentServer();
    const spoofed = await rawRequest(handle, { path: "/", headers: { host: `localhost:${String(handle.port)}`, "x-smr-token": handle.token } });
    expect(spoofed.status).toBe(403);
    const noCsrf = await post(handle, "/api/policy", { sessionCapCents: 10 }, { "x-csrf-token": "nope" });
    expect(noCsrf.status).toBe(403);
    const cross = await post(handle, "/api/policy", { sessionCapCents: 10 }, { origin: "http://evil.example" });
    expect(cross.status).toBe(403);
    const unauth = await fetch(`${originOf(handle)}/api/state`);
    expect(unauth.status).toBe(401);
    const method = await fetch(`${originOf(handle)}/api/state`, { method: "OPTIONS", headers: { "x-smr-token": handle.token } });
    expect(method.status).toBe(405);
  });

  it("masks stored API keys, updates policy, activates a license, and checks updates offline", async () => {
    const handle = currentServer();
    const saved = await post(handle, "/api/providers", { openai: "sk-test-secret-9999", anthropic: "", gemini: "", xai: "" });
    expect(saved.status).toBe(200);
    const savedBody = await saved.json() as { providers: { openai: { maskedKey: string } } };
    expect(savedBody.providers.openai.maskedKey).toBe("********9999");
    expect(JSON.stringify(savedBody)).not.toContain("sk-test-secret-9999");
    const disk = await readFile(path.join(dir, "ui.json"), "utf8");
    expect(disk).toContain("sk-test-secret-9999");
    const state = await (await get(handle, "/api/state")).json() as { providers: { openai: { maskedKey: string } }; ledger: { callCount: number } };
    expect(state.providers.openai.maskedKey).toBe("********9999");
    expect(JSON.stringify(state)).not.toContain("sk-test-secret-9999");
    const policy = await post(handle, "/api/policy", {
      sessionCapCents: 111,
      dailyCapCents: 222,
      tierBudgetsCents: [0, 10, 20, 30],
      failureThreshold: 4,
      cooldownMs: 1000,
    });
    expect(policy.status).toBe(200);
    const license = await post(handle, "/api/license", { licenseKey });
    expect(license.status).toBe(200);
    const licenseJson = await license.json() as { activated: boolean; phoneHome: boolean; tier: string };
    expect(licenseJson.activated).toBe(true);
    expect(licenseJson.phoneHome).toBe(false);
    expect(licenseJson.tier).toBe("complex");
    const status = await (await get(handle, "/api/license")).json() as { activated: boolean };
    expect(status.activated).toBe(true);
    const updates = await post(handle, "/api/updates/check", {});
    const updatesJson = await updates.json() as { phoneHome: boolean; updateAvailable: boolean };
    expect(updatesJson.phoneHome).toBe(false);
    expect(updatesJson.updateAvailable).toBe(true);
    const health = await (await get(handle, "/api/health")).json() as { bind: string };
    expect(health.bind).toBe("127.0.0.1");
  });

  it("shuts down through /api/shutdown and refuses a non-loopback bind host", async () => {
    const handle = currentServer();
    const stopped = handle.stopped;
    const res = await post(handle, "/api/shutdown", {});
    expect(res.status).toBe(200);
    await stopped;
    await expect(startRouterUiServer({ host: "0.0.0.0" })).rejects.toThrow(/127\.0\.0\.1/);
    await expect(startRouterUiServer({ host: "localhost" })).rejects.toThrow(/127\.0\.0\.1/);
  });
});

describe("UI helpers", () => {
  it("masks keys, escapes HTML, and enforces loopback helpers", () => {
    expect(maskApiKey(undefined)).toBe("");
    expect(maskApiKey("abcd")).toBe("********");
    expect(maskApiKey("sk-abcdef")).toBe("********cdef");
    expect(isUnchangedMaskedKey("", "sk-abcdef")).toBe(true);
    expect(isUnchangedMaskedKey("********cdef", "sk-abcdef")).toBe(true);
    expect(escapeHtml(`<a "x">`)).toBe("&lt;a &quot;x&quot;&gt;");
    expect(normalizeUiHost(undefined)).toBe("127.0.0.1");
    expect(normalizeUiHost("::1")).toBeNull();
    expect(loopbackOrigin(9)).toBe("http://127.0.0.1:9");
    expect(hostHeaderMatches("127.0.0.1:9", 9)).toBe(true);
    expect(hostHeaderMatches(undefined, 9)).toBe(false);
    expect(tokensMatch("abc", "abc")).toBe(true);
    expect(tokensMatch("abc", "abd")).toBe(false);
    expect(tokensMatch("abc", "ab")).toBe(false);
    expect(createUiToken()).toHaveLength(64);
    expect(parseJsonObject("")).toEqual({});
    expect(parseJsonObject("[]")).toBeNull();
    expect(sessionCookie("tok")).toContain("HttpOnly");
    const req = { headers: { origin: "http://127.0.0.1:9" } } as unknown as IncomingMessage;
    expect(isSameOriginRequest(req, "http://127.0.0.1:9")).toBe(true);
    const bad = { headers: { referer: "not a url" } } as unknown as IncomingMessage;
    expect(isSameOriginRequest(bad, "http://127.0.0.1:9")).toBe(false);
  });

  it("skips browser open in CI, headless, and --no-open, and can spawn otherwise", () => {
    expect(openBrowserUrl("http://127.0.0.1:9/", { noOpen: true })).toBe(false);
    expect(openBrowserUrl("http://127.0.0.1:9/", { env: { CI: "1" }, platform: "linux" })).toBe(false);
    expect(openBrowserUrl("http://127.0.0.1:9/", { env: {}, platform: "linux" })).toBe(false);
    expect(openBrowserUrl("http://127.0.0.1:9/", { env: { SOVEREIGN_NO_OPEN: "1", DISPLAY: ":0" }, platform: "linux" })).toBe(false);
    let spawned = "";
    const spawnFn = ((cmd: string) => {
      spawned = cmd;
      return { unref() { return undefined; } };
    }) as unknown as typeof spawn;
    expect(openBrowserUrl("http://127.0.0.1:9/", { env: { DISPLAY: ":0" }, platform: "linux", spawnFn })).toBe(true);
    expect(spawned).toBe("xdg-open");
    expect(openBrowserUrl("http://127.0.0.1:9/", { env: {}, platform: "darwin", spawnFn })).toBe(true);
    expect(spawned).toBe("open");
    expect(openBrowserUrl("http://127.0.0.1:9/", { env: {}, platform: "win32", spawnFn })).toBe(true);
    expect(spawned).toBe("cmd");
    const throwing = (() => { throw new Error("missing"); }) as unknown as typeof spawn;
    expect(openBrowserUrl("http://127.0.0.1:9/", { env: {}, platform: "darwin", spawnFn: throwing })).toBe(false);
  });

  it("loads, saves, and updates UI state without echoing keys", async () => {
    const file = path.join(dir, "state.json");
    expect(await loadUiState(file)).toEqual(emptyUiState());
    const next = applyProviderUpdate(emptyUiState(), { openai: "sk-live-aaaa1111" });
    expect(next.providers.openai?.apiKey).toBe("sk-live-aaaa1111");
    const kept = applyProviderUpdate(next, { openai: "********1111" });
    expect(kept.providers.openai?.apiKey).toBe("sk-live-aaaa1111");
    const policy = applyPolicyUpdate(kept, { sessionCapCents: 9, tierBudgetsCents: [1, 2, 3, 4] });
    expect(policy.policy.sessionCapCents).toBe(9);
    expect(await saveUiState(file, policy)).toBe(true);
    const loaded = await loadUiState(file);
    expect(loaded.policy.tierBudgetsCents).toEqual([1, 2, 3, 4]);
    expect(await saveUiState(path.join(dir, "vault", "ui.json"), policy)).toBe(false);
    await writeFile(file, "{", "utf8");
    expect(await loadUiState(file)).toEqual(emptyUiState());
  });
});
