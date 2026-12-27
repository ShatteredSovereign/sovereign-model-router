/**
 * CLI handlers for `license status`, `license activate`, and `license deactivate`.
 * Verification is 100% offline Ed25519. Nothing is sent over the network.
 *
 * @packageDocumentation
 */
import { existsSync } from "node:fs";
import * as path from "node:path";
import { PACKAGE_VERSION } from "./constants.js";
import { CLI_USAGE_EXIT } from "./cliHelp.js";
import { isVersionEntitled, SCALE_LABELS } from "./support/licensing.js";
import { resolveLicensePublicKey } from "./support/license-public-key.js";
import {
  activateLicenseKey,
  deactivateLicenseKey,
  DEFAULT_LICENSE_STATE_FILE,
  loadLicenseStatus,
  readLicenseKeyFile,
  type LicenseStatus,
} from "./support/license-store.js";
import { TOOL_RELEASE_DATE } from "./updateNotice.js";
import type { CliIo } from "./types.js";

type Flags = ReadonlyMap<string, string | boolean>;

const LICENSE_SUBS = new Set<string>(["status", "activate", "deactivate"]);
const ACTIVATE_USAGE =
  "Usage: sovereign-model-router license activate <key-or-file> [--key <SOV1...>] [--file <path>] [--license-file <path>] [--stdin]";

function str(flags: Flags, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

function statePath(flags: Flags, io: CliIo): string {
  const explicit = str(flags, "--state");
  if (explicit !== undefined) return explicit;
  const cwd = io.cwd ?? "";
  return cwd === "" ? DEFAULT_LICENSE_STATE_FILE : path.join(cwd, DEFAULT_LICENSE_STATE_FILE);
}

async function resolvePublicKey(flags: Flags, io: CliIo): Promise<string | null> {
  return resolveLicensePublicKey(str(flags, "--public-key-file"), io.env?.["SOVEREIGN_LICENSE_PUBLIC_KEY"]);
}

function fail(io: CliIo, message: string, code = 1): number {
  io.stderr(`${message}\n`);
  return code;
}

function statusPayload(status: LicenseStatus): Record<string, unknown> {
  const entitlement = status.entitlement;
  if (!status.activated || entitlement === null) {
    return {
      activated: false,
      status: status.status,
      reason: status.reason ?? "not_activated",
      phoneHome: false,
      notice: status.notice,
    };
  }
  return {
    activated: true,
    status: status.status,
    phoneHome: false,
    productSku: entitlement.productSku,
    tier: entitlement.tier,
    scale: SCALE_LABELS.get(entitlement.tier) ?? entitlement.tier,
    seats: entitlement.seats,
    modules: status.modules,
    licenseType: entitlement.license_type,
    entitledThrough: entitlement.entitled_through,
    updatesUntil: status.updatesUntil,
    updatesThrough: status.updatesUntil,
    issuedAt: status.issuedAt,
    activatedAt: status.activatedAt,
    snapshotBranch: entitlement.snapshot_branch,
    keyFingerprint: status.keyFingerprint,
    versionEntitled: isVersionEntitled(TOOL_RELEASE_DATE, PACKAGE_VERSION, entitlement),
    perpetualFallback: status.status === "perpetual-fallback",
    notice: status.notice,
  };
}

function formatStatusText(payload: Record<string, unknown>): string {
  if (payload["activated"] !== true) {
    const label = payload["status"] === "tampered" ? "tampered activation record" : "Community / Free";
    return `License: ${label} (${String(payload["reason"])})\nOffline verification only; this tool never phones home.\n`;
  }
  const lines = [
    "License: activated (offline Ed25519)",
    `SKU: ${String(payload["productSku"])}`,
    `Scale: ${String(payload["scale"])} (${String(payload["tier"])}), seats ${String(payload["seats"])}`,
    `Type: ${String(payload["licenseType"])}`,
    `Entitled through: ${String(payload["entitledThrough"] ?? "unbounded")}`,
    `Updates until: ${String(payload["updatesUntil"] ?? "n/a")} (2-Year Early Adopter Update Guarantee)`,
    `Perpetual fallback: ${payload["perpetualFallback"] === true ? "active" : "not yet"}`,
    `Current version entitled: ${payload["versionEntitled"] === true ? "yes" : "no"}`,
    String(payload["notice"] ?? ""),
  ];
  return `${lines.join("\n")}\n`;
}

function writeStatus(flags: Flags, io: CliIo, status: LicenseStatus): void {
  const payload = statusPayload(status);
  io.stdout(flags.get("--json") === true ? `${JSON.stringify(payload, null, 2)}\n` : formatStatusText(payload));
}

async function handleStatus(flags: Flags, io: CliIo): Promise<number> {
  const publicKey = await resolvePublicKey(flags, io);
  if (publicKey === null) return fail(io, "Could not read --public-key-file.");
  const status = await loadLicenseStatus(statePath(flags, io), publicKey);
  writeStatus(flags, io, status);
  return status.status === "tampered" ? 1 : 0;
}

function looksLikeKeyPath(value: string): boolean {
  return !value.startsWith("SOV1.") && existsSync(value);
}

async function keyFromPositional(positionals: readonly string[]): Promise<string | null> {
  const positional = positionals[2]?.trim() ?? "";
  if (positional === "") return null;
  if (!looksLikeKeyPath(positional)) return positional;
  return readLicenseKeyFile(positional);
}

async function keyFromFileFlag(flags: Flags): Promise<string | null> {
  const file = str(flags, "--file") ?? str(flags, "--license-file");
  if (file === undefined) return null;
  return readLicenseKeyFile(file);
}

async function keyFromStdin(flags: Flags, io: CliIo): Promise<string | null> {
  if (flags.get("--stdin") !== true) return null;
  if (io.readStdin === undefined) return null;
  const text = (await io.readStdin()).trim();
  return text === "" ? null : text;
}

async function readActivateKey(positionals: readonly string[], flags: Flags, io: CliIo): Promise<string | null> {
  const inline = str(flags, "--key")?.trim();
  if (inline !== undefined && inline !== "") return inline;
  return (await keyFromPositional(positionals)) ?? (await keyFromFileFlag(flags)) ?? (await keyFromStdin(flags, io));
}

async function handleActivate(positionals: readonly string[], flags: Flags, io: CliIo): Promise<number> {
  const publicKey = await resolvePublicKey(flags, io);
  if (publicKey === null) return fail(io, "Could not read --public-key-file.");
  const key = await readActivateKey(positionals, flags, io);
  if (key === null) return fail(io, ACTIVATE_USAGE, CLI_USAGE_EXIT);
  const result = await activateLicenseKey(statePath(flags, io), key, publicKey);
  if (!result.ok) return fail(io, `License activation failed: ${result.reason}`);
  writeStatus(flags, io, await loadLicenseStatus(statePath(flags, io), publicKey));
  return 0;
}

async function handleDeactivate(flags: Flags, io: CliIo): Promise<number> {
  const cleared = await deactivateLicenseKey(statePath(flags, io));
  if (!cleared) return fail(io, "Could not clear the local license activation record.");
  const publicKey = (await resolvePublicKey(flags, io)) ?? "";
  writeStatus(flags, io, await loadLicenseStatus(statePath(flags, io), publicKey));
  return 0;
}

/** Dispatches `license status|activate|deactivate`. */
export async function runLicenseCli(
  positionals: readonly string[],
  flags: Flags,
  io: CliIo,
): Promise<number> {
  const sub = positionals[1];
  if (sub === undefined || !LICENSE_SUBS.has(sub)) {
    return fail(io, "Usage: sovereign-model-router license <status|activate|deactivate>", CLI_USAGE_EXIT);
  }
  if (sub === "status") return handleStatus(flags, io);
  if (sub === "deactivate") return handleDeactivate(flags, io);
  return handleActivate(positionals, flags, io);
}
