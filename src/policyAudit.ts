/**
 * Hash-chained, append-only audit log for seat model tier policy events
 * (denials, downgrades, override grants/revocations, seat budget blocks).
 *
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import type { PolicyTierName, SeatRole } from "./policyTiers.js";

/** Policy events recorded in the hash-chained audit log. */
export type PolicyAuditEvent =
  | "policy_denied"
  | "policy_downgraded"
  | "override_granted"
  | "override_revoked"
  | "seat_budget_exceeded";

/** Fields supplied when appending a policy audit entry. */
export interface PolicyAuditInput {
  readonly event: PolicyAuditEvent;
  readonly seatId: string;
  readonly role?: SeatRole;
  readonly workstation?: string;
  readonly requestedModel?: string;
  readonly effectiveCeiling: PolicyTierName;
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly overrideId?: string;
  readonly actorSeatId?: string;
  readonly reason: string;
  readonly timestamp: string;
}

/** Immutable hash-chained policy audit entry. */
export interface PolicyAuditEntry extends PolicyAuditInput {
  readonly sequence: number;
  readonly prevHash: string;
  readonly hash: string;
}

/** Genesis previous-hash for the first entry in a chain. */
export const POLICY_AUDIT_GENESIS_HASH = "0".repeat(64);

const OPTIONAL_KEYS: readonly (keyof PolicyAuditInput)[] = [
  "role",
  "workstation",
  "requestedModel",
  "clientId",
  "engagementId",
  "overrideId",
  "actorSeatId",
];

function canonicalPayload(entry: PolicyAuditInput, sequence: number, prevHash: string): string {
  const fields: [string, string | number][] = [
    ["sequence", sequence],
    ["prevHash", prevHash],
    ["event", entry.event],
    ["seatId", entry.seatId],
    ["effectiveCeiling", entry.effectiveCeiling],
    ["reason", entry.reason],
    ["timestamp", entry.timestamp],
  ];
  for (const key of OPTIONAL_KEYS) {
    const value = entry[key];
    if (typeof value === "string") fields.push([key, value]);
  }
  return JSON.stringify(fields);
}

function hashPayload(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

function copyOptional(entry: PolicyAuditInput): Partial<PolicyAuditInput> {
  const out: Record<string, string> = {};
  for (const key of OPTIONAL_KEYS) {
    const value = entry[key];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/**
 * Append-only SHA-256 hash chain of policy events. Each entry binds the
 * previous entry hash, so edits, deletions, or reordering are detectable.
 */
export class PolicyAuditLog {
  private entries: PolicyAuditEntry[] = [];

  /** Appends an event and returns the sealed entry. */
  append(input: PolicyAuditInput): PolicyAuditEntry {
    const sequence = this.entries.length + 1;
    const prevHash = this.entries.at(-1)?.hash ?? POLICY_AUDIT_GENESIS_HASH;
    const hash = hashPayload(canonicalPayload(input, sequence, prevHash));
    const entry: PolicyAuditEntry = {
      event: input.event,
      seatId: input.seatId,
      effectiveCeiling: input.effectiveCeiling,
      reason: input.reason,
      timestamp: input.timestamp,
      ...copyOptional(input),
      sequence,
      prevHash,
      hash,
    };
    this.entries.push(Object.freeze(entry));
    return entry;
  }

  /**
   * Replaces the log with a previously persisted chain after verifying it.
   * Returns false and leaves the log unchanged when the chain is invalid.
   */
  restore(entries: readonly PolicyAuditEntry[]): boolean {
    if (!Array.isArray(entries) || !verifyPolicyAuditChain(entries)) return false;
    this.entries = entries.map((e) => Object.freeze({ ...e }));
    return true;
  }

  /** Returns a frozen snapshot of all entries in append order. */
  list(): readonly PolicyAuditEntry[] {
    return Object.freeze([...this.entries]);
  }

  /** Verifies sequence continuity, previous-hash links, and entry hashes. */
  verify(): boolean {
    return verifyPolicyAuditChain(this.entries);
  }
}

/** Verifies an exported policy audit chain (e.g. loaded from disk). */
export function verifyPolicyAuditChain(entries: readonly PolicyAuditEntry[]): boolean {
  let prevHash = POLICY_AUDIT_GENESIS_HASH;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || entry.sequence !== i + 1 || entry.prevHash !== prevHash) return false;
    if (hashPayload(canonicalPayload(entry, entry.sequence, entry.prevHash)) !== entry.hash) return false;
    prevHash = entry.hash;
  }
  return true;
}
