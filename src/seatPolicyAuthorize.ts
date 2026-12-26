/**
 * Seat policy authorization and per-seat spend enforcement layered with
 * {@link BudgetGuard}. Runs before any model is selected or provider called.
 *
 * @packageDocumentation
 */
import type { BudgetGuard } from "./budgetGuard.js";
import {
  classifyRequestedModel,
  filterModelsForPolicy,
  resolveEffectiveCeiling,
  resolveOnExceed,
  tightenSignalsForCeiling,
} from "./policyDecision.js";
import type { PolicyScope } from "./policyOverrides.js";
import { isSafePolicyId } from "./policyTiers.js";
import type { PolicyTierName, SeatRole } from "./policyTiers.js";
import type { RoleTierPolicy, SeatRegistration } from "./policyConfig.js";
import { SeatBudgetExceededError } from "./seatSpend.js";
import type { SeatSpendCaps } from "./seatSpend.js";
import { TierPolicyDeniedError } from "./seatPolicyEngine.js";
import type { SeatPolicyDecision, SeatPolicyEngine, SeatPolicyRequest } from "./seatPolicyEngine.js";
import type { ModelProfile } from "./types.js";

interface ResolvedSeat {
  readonly seatId: string | null;
  readonly role: SeatRole;
}

function resolveSeat(engine: SeatPolicyEngine, request: SeatPolicyRequest): ResolvedSeat | string {
  if (request.seatId === undefined) return "seatId is required; a claimed role alone is not trusted";
  const seat = engine.lookupSeat(request.seatId);
  if (!seat) return "seatId is invalid or not a registered seat";
  if (request.role !== undefined && request.role !== seat.role) return "Claimed role does not match registered seat role";
  return { seatId: seat.seatId, role: seat.role };
}

function scopeProblem(request: SeatPolicyRequest): string | null {
  if (request.clientId !== undefined && !isSafePolicyId(request.clientId)) return "clientId is invalid";
  if (request.engagementId !== undefined && !isSafePolicyId(request.engagementId)) return "engagementId is invalid";
  if (request.requestedModel !== undefined && !isSafePolicyId(request.requestedModel)) return "requestedModel is invalid";
  return null;
}

function deniedSeatId(request: SeatPolicyRequest, seat: ResolvedSeat | null): string | null {
  if (seat) return seat.seatId;
  return isSafePolicyId(request.seatId) ? request.seatId : null;
}

function auditFields(
  request: SeatPolicyRequest,
  decision: SeatPolicyDecision,
): Parameters<SeatPolicyEngine["recordAudit"]>[1] {
  return {
    seatId: decision.seatId ?? "unidentified",
    effectiveCeiling: decision.effectiveCeiling,
    reason: decision.reason,
    ...(decision.role !== null ? { role: decision.role } : {}),
    ...(isSafePolicyId(request.workstation) ? { workstation: request.workstation } : {}),
    ...(typeof request.requestedModel === "string" ? { requestedModel: request.requestedModel.slice(0, 128) } : {}),
    ...(isSafePolicyId(request.clientId) ? { clientId: request.clientId } : {}),
    ...(isSafePolicyId(request.engagementId) ? { engagementId: request.engagementId } : {}),
    ...(decision.appliedOverrideId !== null ? { overrideId: decision.appliedOverrideId } : {}),
  };
}

interface DenyContext {
  readonly seat: ResolvedSeat | null;
  readonly ceiling?: PolicyTierName;
}

function deny(engine: SeatPolicyEngine, request: SeatPolicyRequest, ctx: DenyContext, reason: string): SeatPolicyDecision {
  const seat = ctx.seat;
  const ceiling = ctx.ceiling ?? "local_only";
  const decision: SeatPolicyDecision = {
    allowed: false,
    action: "deny",
    code: "TIER_POLICY_DENIED",
    seatId: deniedSeatId(request, seat),
    role: seat?.role ?? null,
    effectiveCeiling: ceiling,
    appliedOverrideId: null,
    reason,
    models: [],
    signals: { ...(request.signals ?? {}), maxTier: 1, localOnly: true },
  };
  engine.recordAudit("policy_denied", auditFields(request, decision));
  return decision;
}

interface Evaluated {
  readonly seat: ResolvedSeat;
  readonly policy: RoleTierPolicy;
  readonly ceiling: PolicyTierName;
  readonly overrideId: string | null;
  readonly permitted: readonly ModelProfile[];
}

function evaluate(engine: SeatPolicyEngine, request: SeatPolicyRequest, models: readonly ModelProfile[]): Evaluated | SeatPolicyDecision {
  const seat = resolveSeat(engine, request);
  if (typeof seat === "string") return deny(engine, request, { seat: null }, seat);
  const scopeIssue = scopeProblem(request);
  if (scopeIssue !== null) return deny(engine, request, { seat }, scopeIssue);
  const policy = engine.rolePolicy(seat.role);
  const overrides = seat.seatId === null ? [] : engine.overridesForSeat(seat.seatId);
  const scope: PolicyScope = {
    ...(request.clientId !== undefined ? { clientId: request.clientId } : {}),
    ...(request.engagementId !== undefined ? { engagementId: request.engagementId } : {}),
  };
  const effective = resolveEffectiveCeiling(policy.maxTier, overrides, scope, engine.nowMs());
  const permitted = filterModelsForPolicy(models, effective.ceiling, policy);
  return { seat, policy, ceiling: effective.ceiling, overrideId: effective.overrideId ?? null, permitted };
}

function isDecision(value: Evaluated | SeatPolicyDecision): value is SeatPolicyDecision {
  return "allowed" in value;
}

function finish(
  engine: SeatPolicyEngine,
  request: SeatPolicyRequest,
  evaluated: Evaluated,
): SeatPolicyDecision {
  const verdict = classifyRequestedModel(evaluated.permitted.length >= 0 ? [...evaluated.permitted] : [], request.requestedModel, evaluated.ceiling, evaluated.policy);
  const base = {
    seatId: evaluated.seat.seatId,
    role: evaluated.seat.role,
    effectiveCeiling: evaluated.ceiling,
    appliedOverrideId: evaluated.overrideId,
    models: evaluated.permitted,
    signals: tightenSignalsForCeiling(request.signals ?? {}, evaluated.ceiling),
  };
  if (evaluated.permitted.length === 0) {
    return deny(engine, request, { seat: evaluated.seat, ceiling: evaluated.ceiling }, "No configured model is permitted by the seat policy");
  }
  if (verdict !== "exceeds") {
    return { ...base, allowed: true, action: "allow", code: "TIER_POLICY_OK", reason: "Request is within the seat policy ceiling" };
  }
  const reason = `Requested model "${String(request.requestedModel)}" exceeds the ${evaluated.ceiling} ceiling for role ${evaluated.seat.role}`;
  if (resolveOnExceed(evaluated.policy, engine.defaultOnExceed()) === "downgrade") {
    const decision: SeatPolicyDecision = { ...base, allowed: true, action: "downgrade", code: "TIER_POLICY_DOWNGRADED", reason };
    engine.recordAudit("policy_downgraded", auditFields(request, decision));
    return decision;
  }
  return deny(engine, request, { seat: evaluated.seat, ceiling: evaluated.ceiling }, reason);
}

/**
 * Evaluates a routed request against seat/role tier policy without throwing.
 * Denials and downgrades are appended to the hash-chained policy audit log.
 */
export function authorizeSeatRequest(
  engine: SeatPolicyEngine,
  request: SeatPolicyRequest,
  models: readonly ModelProfile[],
): SeatPolicyDecision {
  const evaluated = evaluate(engine, request, models);
  if (isDecision(evaluated)) return evaluated;
  return finish(engine, request, evaluated);
}

/** Throws {@link TierPolicyDeniedError} when the decision denies the request. */
export function enforceSeatDecision(decision: SeatPolicyDecision): SeatPolicyDecision {
  if (!decision.allowed) throw new TierPolicyDeniedError(decision);
  return decision;
}

function seatCaps(engine: SeatPolicyEngine, seat: SeatRegistration): SeatSpendCaps {
  const role = engine.rolePolicy(seat.role);
  const daily = seat.dailyCapCents ?? role.dailyCapCents;
  const monthly = seat.monthlyCapCents ?? role.monthlyCapCents;
  return {
    ...(daily !== undefined ? { dailyCapCents: daily } : {}),
    ...(monthly !== undefined ? { monthlyCapCents: monthly } : {}),
  };
}

/**
 * Checks the global {@link BudgetGuard} caps and then the seat's daily/monthly
 * ceilings. Seat budget blocks are recorded in the policy audit log.
 */
export function checkSeatBudgets(
  engine: SeatPolicyEngine,
  seatId: string | null,
  budgetGuard: BudgetGuard | undefined,
  estimatedMicroCents = 0,
): void {
  budgetGuard?.checkBeforeCall(estimatedMicroCents);
  if (seatId === null) return;
  const seat = engine.lookupSeat(seatId);
  if (!seat) throw new RangeError("Cannot check budget for an unregistered seat");
  try {
    engine.spendLedger().checkBeforeCall(seatId, seatCaps(engine, seat), estimatedMicroCents);
  } catch (err) {
    if (err instanceof SeatBudgetExceededError) {
      engine.recordAudit("seat_budget_exceeded", {
        seatId,
        role: seat.role,
        effectiveCeiling: engine.rolePolicy(seat.role).maxTier,
        reason: err.message,
      });
    }
    throw err;
  }
}

/** Records actual spend against a seat's daily/monthly windows. */
export function recordSeatSpend(engine: SeatPolicyEngine, seatId: string | null, costMicroCents: number): void {
  if (seatId === null) return;
  const seat = engine.lookupSeat(seatId);
  if (!seat) return;
  engine.spendLedger().recordSpend(seatId, seatCaps(engine, seat), costMicroCents);
}
