/**
 * Owner-controlled role and seat model tier policy engine: seat registry,
 * role ceilings, temporary overrides, per-seat spend ceilings, and a
 * hash-chained policy audit log.
 *
 * @packageDocumentation
 */
import { buildRolePolicies, normalizeRolePolicy } from "./policyConfig.js";
import type { RoleTierPolicy, SeatRegistration } from "./policyConfig.js";
import { PolicyAuditLog } from "./policyAudit.js";
import type { PolicyAuditEntry, PolicyAuditEvent, PolicyAuditInput } from "./policyAudit.js";
import { validateOverrideGrant } from "./policyOverrides.js";
import type { PolicyScope, TierOverride, TierOverrideGrant } from "./policyOverrides.js";
import { isSafePolicyId, isSeatRole, OVERRIDE_GRANTOR_ROLES } from "./policyTiers.js";
import type { OnExceedAction, PolicyTierName, SeatRole } from "./policyTiers.js";
import { SeatSpendLedger } from "./seatSpend.js";
import type { ModelProfile, TaskSignals } from "./types.js";

/** Configuration for {@link SeatPolicyEngine}. */
export interface SeatPolicyEngineConfig {
  /** Owner overrides of the built-in role ceilings and lists. */
  readonly rolePolicies?: ReadonlyMap<SeatRole, RoleTierPolicy>;
  /** Initial seat registrations. */
  readonly seats?: readonly SeatRegistration[];
  /** Default exceed behavior when a role policy does not set one (default "deny"). */
  readonly onExceed?: OnExceedAction;
  /** Injectable clock returning epoch milliseconds. */
  readonly now?: () => number;
}

/** Routed request identity evaluated by the policy engine. */
export interface SeatPolicyRequest extends PolicyScope {
  readonly seatId?: string;
  readonly role?: SeatRole;
  readonly workstation?: string;
  readonly requestedModel?: string;
  readonly signals?: TaskSignals;
}

/** Structured decision returned by {@link SeatPolicyEngine.authorize}. */
export interface SeatPolicyDecision {
  readonly allowed: boolean;
  readonly action: "allow" | "downgrade" | "deny";
  readonly code: "TIER_POLICY_OK" | "TIER_POLICY_DOWNGRADED" | "TIER_POLICY_DENIED";
  readonly seatId: string | null;
  readonly role: SeatRole | null;
  readonly effectiveCeiling: PolicyTierName;
  readonly appliedOverrideId: string | null;
  readonly reason: string;
  /** Catalog restricted to policy-permitted models (empty when denied). */
  readonly models: readonly ModelProfile[];
  /** Signals tightened to the effective ceiling. */
  readonly signals: TaskSignals;
}

/** Structured error thrown when a seat policy denies a routed request. */
export class TierPolicyDeniedError extends Error {
  readonly code = "TIER_POLICY_DENIED" as const;
  readonly decision: SeatPolicyDecision;

  constructor(decision: SeatPolicyDecision) {
    super(`TIER_POLICY_DENIED: ${decision.reason}`);
    this.name = "TierPolicyDeniedError";
    this.decision = decision;
  }
}


/** Owner-managed seat policy engine. */
export class SeatPolicyEngine {
  private readonly roles: Map<SeatRole, RoleTierPolicy>;
  private readonly seats = new Map<string, SeatRegistration>();
  private readonly overrides = new Map<string, TierOverride>();
  private readonly audit = new PolicyAuditLog();
  private readonly spend: SeatSpendLedger;
  private readonly onExceed: OnExceedAction | undefined;
  private readonly now: () => number;
  private overrideSeq = 0;

  constructor(config: SeatPolicyEngineConfig = {}) {
    this.roles = buildRolePolicies(config.rolePolicies);
    this.onExceed = config.onExceed;
    if (this.onExceed !== undefined && this.onExceed !== "deny" && this.onExceed !== "downgrade") {
      throw new RangeError('onExceed must be "deny" or "downgrade"');
    }
    this.now = config.now ?? (() => Date.now());
    this.spend = new SeatSpendLedger(this.now);
    for (const seat of config.seats ?? []) this.registerSeat(seat);
  }

  private timestamp(): string {
    return new Date(this.now()).toISOString();
  }

  /** Registers or replaces a seat and its role. */
  registerSeat(seat: SeatRegistration): void {
    if (!seat || !isSafePolicyId(seat.seatId)) throw new RangeError("Seat seatId is invalid");
    if (!isSeatRole(seat.role)) throw new RangeError(`Unknown seat role "${String(seat.role)}"`);
    const daily = seat.dailyCapCents;
    const monthly = seat.monthlyCapCents;
    const caps = normalizeRolePolicy({ maxTier: "fast", ...(daily !== undefined ? { dailyCapCents: daily } : {}), ...(monthly !== undefined ? { monthlyCapCents: monthly } : {}) });
    const stored: SeatRegistration = {
      seatId: seat.seatId,
      role: seat.role,
      ...(caps.dailyCapCents !== undefined ? { dailyCapCents: caps.dailyCapCents } : {}),
      ...(caps.monthlyCapCents !== undefined ? { monthlyCapCents: caps.monthlyCapCents } : {}),
    };
    this.seats.set(seat.seatId, Object.freeze(stored));
  }

  /** Owner updates the policy for a role. */
  setRolePolicy(role: SeatRole, policy: RoleTierPolicy): void {
    if (!isSeatRole(role)) throw new RangeError(`Unknown seat role "${String(role)}"`);
    this.roles.set(role, normalizeRolePolicy(policy));
  }

  /** Returns the current policy table. */
  getRolePolicies(): ReadonlyMap<SeatRole, RoleTierPolicy> {
    return new Map(this.roles);
  }

  /** Returns registered seats. */
  listSeats(): readonly SeatRegistration[] {
    return [...this.seats.values()];
  }

  private requireGrantor(actorSeatId: string): SeatRegistration {
    const actor = isSafePolicyId(actorSeatId) ? this.seats.get(actorSeatId) : undefined;
    if (!actor || !OVERRIDE_GRANTOR_ROLES.has(actor.role)) {
      throw new RangeError("Only a registered partner or owner seat may grant or revoke overrides");
    }
    return actor;
  }

  private auditEvent(event: PolicyAuditEvent, fields: Omit<PolicyAuditInput, "event" | "timestamp">): void {
    this.audit.append({ ...fields, event, timestamp: this.timestamp() });
  }

  private buildOverride(grant: TierOverrideGrant): TierOverride {
    this.overrideSeq += 1;
    const out: { -readonly [K in keyof TierOverride]: TierOverride[K] } = {
      overrideId: `ovr-${this.overrideSeq}`,
      seatId: grant.seatId,
      maxTier: grant.maxTier,
      expiresAt: grant.expiresAt,
      grantedBySeatId: grant.grantedBySeatId,
      reason: grant.reason,
      grantedAt: this.timestamp(),
    };
    if (grant.clientId !== undefined) out.clientId = grant.clientId;
    if (grant.engagementId !== undefined) out.engagementId = grant.engagementId;
    return Object.freeze(out);
  }

  /** Grants a temporary tier elevation; throws RangeError on malformed or unauthorized grants. */
  grantOverride(grant: TierOverrideGrant): TierOverride {
    const problem = validateOverrideGrant(grant, this.now());
    if (problem !== null) throw new RangeError(problem);
    this.requireGrantor(grant.grantedBySeatId);
    if (!this.seats.has(grant.seatId)) throw new RangeError(`Unknown seat "${grant.seatId}"`);
    const stored = this.buildOverride(grant);
    this.overrides.set(stored.overrideId, stored);
    this.auditEvent("override_granted", this.overrideAuditFields(stored, grant.grantedBySeatId, grant.workstation));
    return stored;
  }

  private overrideAuditFields(
    override: TierOverride,
    actorSeatId: string,
    workstation: string | undefined,
  ): Omit<PolicyAuditInput, "event" | "timestamp"> {
    return {
      seatId: override.seatId,
      effectiveCeiling: override.maxTier,
      overrideId: override.overrideId,
      actorSeatId,
      reason: override.reason,
      ...(override.clientId !== undefined ? { clientId: override.clientId } : {}),
      ...(override.engagementId !== undefined ? { engagementId: override.engagementId } : {}),
      ...(workstation !== undefined && isSafePolicyId(workstation) ? { workstation } : {}),
    };
  }

  /** Revokes an override; unknown ids throw, already-revoked ids are returned unchanged. */
  revokeOverride(overrideId: string, revokedBySeatId: string, workstation?: string): TierOverride {
    this.requireGrantor(revokedBySeatId);
    const existing = isSafePolicyId(overrideId) ? this.overrides.get(overrideId) : undefined;
    if (!existing) throw new RangeError(`Unknown override "${String(overrideId)}"`);
    if (existing.revokedAt !== undefined) return existing;
    const revoked: TierOverride = Object.freeze({ ...existing, revokedAt: this.timestamp(), revokedBySeatId });
    this.overrides.set(overrideId, revoked);
    this.auditEvent("override_revoked", this.overrideAuditFields(revoked, revokedBySeatId, workstation));
    return revoked;
  }

  /** Returns all overrides, including expired and revoked ones. */
  listOverrides(): readonly TierOverride[] {
    return [...this.overrides.values()];
  }

  /** Restores a persisted audit chain; returns false (unchanged) if it fails verification. */
  restoreAuditLog(entries: readonly PolicyAuditEntry[]): boolean {
    return this.audit.restore(entries);
  }

  /** Restores persisted overrides (used by the CLI state file). Malformed entries are dropped. */
  restoreOverrides(overrides: readonly TierOverride[]): void {
    for (const o of overrides) {
      if (!o || typeof o !== "object" || !isSafePolicyId(o.overrideId)) continue;
      this.overrides.set(o.overrideId, Object.freeze({ ...o }));
      const n = Number(o.overrideId.replace(/^ovr-/u, ""));
      if (Number.isSafeInteger(n) && n > this.overrideSeq) this.overrideSeq = n;
    }
  }

  /** Returns the hash-chained policy audit log. */
  getAuditLog(): readonly PolicyAuditEntry[] {
    return this.audit.list();
  }

  /** Verifies the policy audit hash chain. */
  verifyAuditLog(): boolean {
    return this.audit.verify();
  }

  /** @internal Returns a registered seat, if any. */
  lookupSeat(seatId: string): SeatRegistration | undefined {
    return isSafePolicyId(seatId) ? this.seats.get(seatId) : undefined;
  }

  /** @internal Returns the policy for a role (firm default when unset). */
  rolePolicy(role: SeatRole): RoleTierPolicy {
    return this.roles.get(role) ?? { maxTier: "local_only" };
  }

  /** @internal Returns overrides granted to a seat. */
  overridesForSeat(seatId: string): readonly TierOverride[] {
    return [...this.overrides.values()].filter((o) => o.seatId === seatId);
  }

  /** @internal Engine clock in epoch milliseconds. */
  nowMs(): number {
    return this.now();
  }

  /** @internal Engine-wide default exceed behavior. */
  defaultOnExceed(): OnExceedAction | undefined {
    return this.onExceed;
  }

  /** @internal Appends a policy audit event with the engine timestamp. */
  recordAudit(event: PolicyAuditEvent, fields: Omit<PolicyAuditInput, "event" | "timestamp">): void {
    this.auditEvent(event, fields);
  }

  /** @internal Per-seat spend ledger. */
  spendLedger(): SeatSpendLedger {
    return this.spend;
  }
}
