/**
 * CLI handlers for `license status` and `license activate`.
 * Verification is 100% offline Ed25519. Nothing is sent over the network.
 *
 * @packageDocumentation
 */
import { PACKAGE_VERSION } from "./constants.js";
import { CLI_USAGE_EXIT } from "./cliHelp.js";
import { isVersionEntitled, perpetualFallbackActive, SCALE_LABELS } from "./support/licensing.js";
import type { LicenseEntitlement } from "./support/licensing.js";
import {
  activateLicenseKey,
  DEFAULT_LICENSE_STATE_FILE,
  loadLicenseStatus,
  readLicenseKeyFile,
} from "./support/license-store.js";
import { utcDayOf } from "./support/license-dates.js";
import { TOOL_RELEASE_DATE } from "./updateNotice.js";
import type { CliIo } from "./types.js";

type Flags = ReadonlyMap<string, string | boolean>;

const LICENSE_SUBS = new Set<string>(["status", "activate"]);

function str(flags: Flags, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

function statePath(flags: Flags): string {
  return str(flags, "--state") ?? DEFAULT_LICENSE_STATE_FILE;
}

async function resolvePublicKey(flags: Flags, io: CliIo): Promise<string | null> {
  const file = str(flags, "--public-key-file");
  if (file !== undefined) return readLicenseKeyFile(file);
  const fromEnv = io.env?.["SOVEREIGN_LICENSE_PUBLIC_KEY"];
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv.trim();
  return null;
}

function fail(io: CliIo, message: string, code = 1): number {
  io.stderr(`${message}\n`);
  return code;
}

function statusPayload(entitlement: LicenseEntitlement | null, activated: boolean, reason: string | null): unknown {
  if (!activated || entitlement === null) {
    return { activated: false, reason: reason ?? "not_activated", phoneHome: false };
  }
  const today = utcDayOf(new Date());
  return {
    activated: true,
    phoneHome: false,
    productSku: entitlement.productSku,
    tier: entitlement.tier,
    scale: SCALE_LABELS.get(entitlement.tier) ?? entitlement.tier,
    seats: entitlement.seats,
    licenseType: entitlement.license_type,
    entitledThrough: entitlement.entitled_through,
    updatesThrough: entitlement.updatesThrough ?? null,
    snapshotBranch: entitlement.snapshot_branch,
    versionEntitled: isVersionEntitled(TOOL_RELEASE_DATE, PACKAGE_VERSION, entitlement),
    perpetualFallback: perpetualFallbackActive(entitlement, today),
  };
}

function formatStatusText(payload: Record<string, unknown>): string {
  if (payload["activated"] !== true) {
    return `License: not activated (${String(payload["reason"])})\nOffline verification only; this tool never phones home.\n`;
  }
  const lines = [
    "License: activated (offline Ed25519)",
    `SKU: ${String(payload["productSku"])}`,
    `Scale: ${String(payload["scale"])} (${String(payload["tier"])}), seats ${String(payload["seats"])}`,
    `Type: ${String(payload["licenseType"])}`,
    `Entitled through: ${String(payload["entitledThrough"] ?? "unbounded")}`,
    `Updates through: ${String(payload["updatesThrough"] ?? "n/a")} (2-Year Early Adopter Update Guarantee)`,
    `Perpetual fallback: ${payload["perpetualFallback"] === true ? "active" : "not yet"}`,
    `Current version entitled: ${payload["versionEntitled"] === true ? "yes" : "no"}`,
  ];
  return `${lines.join("\n")}\n`;
}

async function handleStatus(flags: Flags, io: CliIo): Promise<number> {
  const publicKey = await resolvePublicKey(flags, io);
  if (publicKey === null) return fail(io, "Missing license public key. Pass --public-key-file or set SOVEREIGN_LICENSE_PUBLIC_KEY.");
  const status = await loadLicenseStatus(statePath(flags), publicKey);
  const payload = statusPayload(status.entitlement, status.activated, status.reason) as Record<string, unknown>;
  io.stdout(flags.get("--json") === true ? `${JSON.stringify(payload, null, 2)}\n` : formatStatusText(payload));
  return status.activated ? 0 : 1;
}

async function readActivateKey(positionals: readonly string[], flags: Flags): Promise<string | null> {
  const inline = str(flags, "--key") ?? positionals[2];
  if (inline !== undefined && inline.trim() !== "") return inline.trim();
  const file = str(flags, "--license-file");
  if (file === undefined) return null;
  return readLicenseKeyFile(file);
}

async function handleActivate(positionals: readonly string[], flags: Flags, io: CliIo): Promise<number> {
  const publicKey = await resolvePublicKey(flags, io);
  if (publicKey === null) return fail(io, "Missing license public key. Pass --public-key-file or set SOVEREIGN_LICENSE_PUBLIC_KEY.");
  const key = await readActivateKey(positionals, flags);
  if (key === null) return fail(io, "Usage: sovereign-model-router license activate --key <SOV1...> [--state <file>]", CLI_USAGE_EXIT);
  const result = await activateLicenseKey(statePath(flags), key, publicKey);
  if (!result.ok) return fail(io, `License activation failed: ${result.reason}`);
  const payload = statusPayload(result.entitlement, true, null) as Record<string, unknown>;
  io.stdout(flags.get("--json") === true ? `${JSON.stringify(payload, null, 2)}\n` : formatStatusText(payload));
  return 0;
}

/** Dispatches `license status|activate`. */
export async function runLicenseCli(
  positionals: readonly string[],
  flags: Flags,
  io: CliIo,
): Promise<number> {
  const sub = positionals[1];
  if (sub === undefined || !LICENSE_SUBS.has(sub)) {
    return fail(io, "Usage: sovereign-model-router license <status|activate>", CLI_USAGE_EXIT);
  }
  if (sub === "status") return handleStatus(flags, io);
  return handleActivate(positionals, flags, io);
}
