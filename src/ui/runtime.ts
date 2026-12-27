/**
 * Mutable runtime for one loopback UI process.
 *
 * @packageDocumentation
 */
import type { LicenseEntitlement } from "../support/licensing.js";
import { createUiToken } from "./csrf.js";
import type { UiStateFile } from "./state.js";

/** Shared mutable UI process state. */
export interface UiRuntime {
  readonly sessionToken: string;
  readonly csrfToken: string;
  origin: string;
  port: number;
  uiStatePath: string;
  licenseStatePath: string;
  publicKey: string | null;
  uiState: UiStateFile;
  changelogMarkdown: string;
  requestShutdown: () => void;
}

/** Options used to construct a UI runtime. */
export interface UiRuntimeOptions {
  readonly uiStatePath: string;
  readonly licenseStatePath: string;
  readonly publicKey: string | null;
  readonly uiState: UiStateFile;
  readonly changelogMarkdown: string;
  readonly requestShutdown: () => void;
}

/** Creates a fresh per-session runtime with random auth and CSRF tokens. */
export function createUiRuntime(options: UiRuntimeOptions): UiRuntime {
  return {
    sessionToken: createUiToken(),
    csrfToken: createUiToken(),
    origin: "http://127.0.0.1",
    port: 0,
    uiStatePath: options.uiStatePath,
    licenseStatePath: options.licenseStatePath,
    publicKey: options.publicKey,
    uiState: options.uiState,
    changelogMarkdown: options.changelogMarkdown,
    requestShutdown: options.requestShutdown,
  };
}

/** JSON snapshot returned by GET /api/state. Never includes raw API keys. */
export function publicStatePayload(runtime: UiRuntime, masked: unknown): unknown {
  return {
    providers: masked,
    policy: runtime.uiState.policy,
    ledger: runtime.uiState.ledger,
    breaker: {
      failureThreshold: runtime.uiState.policy.failureThreshold,
      cooldownMs: runtime.uiState.policy.cooldownMs,
      status: "closed",
    },
  };
}

/** License JSON for the UI. */
export function licensePayload(
  activated: boolean,
  entitlement: LicenseEntitlement | null,
  reason: string | null,
): unknown {
  if (!activated || entitlement === null) return { activated: false, reason: reason ?? "not_activated", phoneHome: false };
  return {
    activated: true,
    phoneHome: false,
    productSku: entitlement.productSku,
    tier: entitlement.tier,
    seats: entitlement.seats,
    licenseType: entitlement.license_type,
    entitledThrough: entitlement.entitled_through,
    updatesThrough: entitlement.updatesThrough ?? null,
    snapshotBranch: entitlement.snapshot_branch,
  };
}
