import { describe, expect, it } from "vitest";
import { DEFAULT_REFERENCE_MODELS } from "../src/defaultCatalog.js";
import { BudgetGuard, BudgetExceededError } from "../src/budgetGuard.js";
import { createByokSession } from "../src/byokSession.js";
import {
  authorizeSeatRequest,
  checkSeatBudgets,
  recordSeatSpend,
} from "../src/seatPolicyAuthorize.js";
import { SeatPolicyEngine, TierPolicyDeniedError } from "../src/seatPolicyEngine.js";
import { SeatBudgetExceededError } from "../src/seatSpend.js";
import { parseStrictIsoTimestamp, isSafePolicyId } from "../src/policyTiers.js";
import { verifyPolicyAuditChain } from "../src/policyAudit.js";
import type { ProviderAdapter } from "../src/types.js";

const T0 = Date.parse("2026-12-26T06:00:00.000Z");
const HOUR = 3_600_000;

function clock(start = T0): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

function firm(now: () => number = () => T0): SeatPolicyEngine {
  return new SeatPolicyEngine({
    now,
    seats: [
      { seatId: "intern-1", role: "intern" },
      { seatId: "book-1", role: "bookkeeper" },
      { seatId: "staff-1", role: "staff_accountant" },
      { seatId: "senior-1", role: "senior_accountant" },
      { seatId: "mgr-1", role: "manager" },
      { seatId: "partner-a", role: "partner" },
      { seatId: "owner-1", role: "owner" },
    ],
  });
}

const models = DEFAULT_REFERENCE_MODELS;

describe("role tier ceilings", () => {
  it("applies built-in firm defaults", () => {
    const e = firm();
    const tierOf = (seatId: string): string => authorizeSeatRequest(e, { seatId }, models).effectiveCeiling;
    expect(tierOf("intern-1")).toBe("fast");
    expect(tierOf("book-1")).toBe("fast");
    expect(tierOf("staff-1")).toBe("standard");
    expect(tierOf("senior-1")).toBe("standard");
    expect(tierOf("mgr-1")).toBe("frontier_reasoning");
    expect(tierOf("partner-a")).toBe("frontier_reasoning");
    expect(tierOf("owner-1")).toBe("frontier_reasoning");
  });

  it("filters frontier models out of a bookkeeper catalog and tightens maxTier", () => {
    const d = authorizeSeatRequest(firm(), { seatId: "book-1", signals: { maxTier: 3 } }, models);
    expect(d.allowed).toBe(true);
    expect(d.models.map((m) => m.id)).not.toContain("tier3-frontier-reasoning");
    expect(d.models.map((m) => m.id)).not.toContain("tier2-balanced-cloud");
    expect(d.signals.maxTier).toBe(1);
  });

  it("honors owner-configured role ceilings, local_only, and allow/deny lists", () => {
    const e = firm();
    e.setRolePolicy("bookkeeper", { maxTier: "local_only" });
    const local = authorizeSeatRequest(e, { seatId: "book-1" }, models);
    expect(local.signals.localOnly).toBe(true);
    e.setRolePolicy("staff_accountant", { maxTier: "frontier_reasoning", deniedModelIds: ["grok-3"], deniedProviders: ["xai"] });
    const staff = authorizeSeatRequest(e, { seatId: "staff-1" }, models);
    expect(staff.models.some((m) => m.provider === "xai")).toBe(false);
    e.setRolePolicy("manager", { maxTier: "frontier_reasoning", allowedProviders: ["ollama"] });
    const mgr = authorizeSeatRequest(e, { seatId: "mgr-1" }, models);
    expect(mgr.models.every((m) => m.provider === "ollama")).toBe(true);
  });
});

describe("adversarial enforcement", () => {
  it("denies a spoofed frontier model request from a bookkeeper seat and audits it", () => {
    const e = firm();
    const d = authorizeSeatRequest(e, { seatId: "book-1", requestedModel: "tier3-frontier-reasoning", workstation: "PC-07" }, models);
    expect(d.allowed).toBe(false);
    expect(d.code).toBe("TIER_POLICY_DENIED");
    const log = e.getAuditLog();
    expect(log).toHaveLength(1);
    expect(log[0]?.event).toBe("policy_denied");
    expect(log[0]?.seatId).toBe("book-1");
    expect(log[0]?.workstation).toBe("PC-07");
    expect(log[0]?.requestedModel).toBe("tier3-frontier-reasoning");
    expect(log[0]?.effectiveCeiling).toBe("fast");
    expect(e.verifyAuditLog()).toBe(true);
  });

  it("denies spoofing via the upstream model id too", () => {
    const d = authorizeSeatRequest(firm(), { seatId: "book-1", requestedModel: "grok-3" }, models);
    expect(d.allowed).toBe(false);
  });

  it("downgrades only when policy explicitly sets onExceed downgrade", () => {
    const e = firm();
    e.setRolePolicy("bookkeeper", { maxTier: "fast", onExceed: "downgrade" });
    const d = authorizeSeatRequest(e, { seatId: "book-1", requestedModel: "tier3-frontier-reasoning" }, models);
    expect(d.allowed).toBe(true);
    expect(d.action).toBe("downgrade");
    expect(d.code).toBe("TIER_POLICY_DOWNGRADED");
    expect(d.models.some((m) => m.tier === 3)).toBe(false);
    expect(e.getAuditLog()[0]?.event).toBe("policy_downgraded");
  });

  it("denies unknown requested models (fail closed)", () => {
    const d = authorizeSeatRequest(firm(), { seatId: "owner-1", requestedModel: "ghost-model" }, models);
    expect(d.allowed).toBe(false);
  });

  it("denies role spoofing where claimed role differs from registered role", () => {
    const d = authorizeSeatRequest(firm(), { seatId: "book-1", role: "owner" }, models);
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("does not match");
  });

  it("denies unknown seats, missing identity, and prototype or invisible ids", () => {
    const e = firm();
    expect(authorizeSeatRequest(e, { seatId: "nobody" }, models).allowed).toBe(false);
    expect(authorizeSeatRequest(e, {}, models).allowed).toBe(false);
    expect(authorizeSeatRequest(e, { seatId: "__proto__" }, models).allowed).toBe(false);
    expect(authorizeSeatRequest(e, { seatId: "book-1", clientId: "constructor" }, models).allowed).toBe(false);
    expect(authorizeSeatRequest(e, { seatId: "book-1\u200b" }, models).allowed).toBe(false);
    expect(authorizeSeatRequest(e, { role: "ceo" as never }, models).allowed).toBe(false);
  });

  it("denies role-only requests so a bookkeeper cannot claim the owner role", () => {
    const d = authorizeSeatRequest(firm(), { role: "owner", requestedModel: "grok-3" }, models);
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("seatId is required");
  });
});

describe("temporary overrides", () => {
  const grant = {
    seatId: "book-1",
    maxTier: "frontier_reasoning" as const,
    expiresAt: new Date(T0 + HOUR).toISOString(),
    grantedBySeatId: "partner-a",
    reason: "Oil and gas review crunch",
  };

  it("elevates within scope and expires fail-closed", () => {
    const c = clock();
    const e = firm(c.now);
    const o = e.grantOverride({ ...grant, clientId: "client-a" });
    expect(o.overrideId).toBe("ovr-1");
    const inScope = authorizeSeatRequest(e, { seatId: "book-1", clientId: "client-a", requestedModel: "tier3-frontier-reasoning" }, models);
    expect(inScope.allowed).toBe(true);
    expect(inScope.effectiveCeiling).toBe("frontier_reasoning");
    expect(inScope.appliedOverrideId).toBe("ovr-1");
    c.advance(HOUR);
    const expired = authorizeSeatRequest(e, { seatId: "book-1", clientId: "client-a", requestedModel: "tier3-frontier-reasoning" }, models);
    expect(expired.allowed).toBe(false);
    expect(expired.effectiveCeiling).toBe("fast");
  });

  it("does not leak a Client A override to Client B or to unscoped requests", () => {
    const e = firm();
    e.grantOverride({ ...grant, clientId: "client-a" });
    expect(authorizeSeatRequest(e, { seatId: "book-1", clientId: "client-b", requestedModel: "grok-3" }, models).allowed).toBe(false);
    expect(authorizeSeatRequest(e, { seatId: "book-1", requestedModel: "grok-3" }, models).allowed).toBe(false);
    expect(authorizeSeatRequest(e, { seatId: "intern-1", clientId: "client-a", requestedModel: "grok-3" }, models).allowed).toBe(false);
  });

  it("scopes engagement overrides to the matching engagement", () => {
    const e = firm();
    e.grantOverride({ ...grant, engagementId: "eng-1" });
    expect(authorizeSeatRequest(e, { seatId: "book-1", engagementId: "eng-1" }, models).effectiveCeiling).toBe("frontier_reasoning");
    expect(authorizeSeatRequest(e, { seatId: "book-1", engagementId: "eng-2" }, models).effectiveCeiling).toBe("fast");
  });

  it("revoked overrides fail closed", () => {
    const e = firm();
    const o = e.grantOverride(grant);
    e.revokeOverride(o.overrideId, "owner-1");
    e.revokeOverride(o.overrideId, "owner-1");
    expect(authorizeSeatRequest(e, { seatId: "book-1" }, models).effectiveCeiling).toBe("fast");
    const events = e.getAuditLog().map((a) => a.event);
    expect(events).toEqual(["override_granted", "override_revoked"]);
  });

  it("rejects malformed expiry timestamps, past expiry, and unauthorized grantors", () => {
    const e = firm();
    for (const bad of ["tomorrow", "2026-12-27T00:00:00", "2026-02-31T00:00:00Z", "2026-12-27", "", "2026-13-01T00:00:00Z", "2026-12-27T25:00:00Z"]) {
      expect(() => e.grantOverride({ ...grant, expiresAt: bad })).toThrow(RangeError);
    }
    expect(() => e.grantOverride({ ...grant, expiresAt: new Date(T0 - 1).toISOString() })).toThrow(/future/);
    expect(() => e.grantOverride({ ...grant, grantedBySeatId: "staff-1" })).toThrow(/partner or owner/);
    expect(() => e.grantOverride({ ...grant, grantedBySeatId: "ghost" })).toThrow(/partner or owner/);
    expect(() => e.grantOverride({ ...grant, seatId: "ghost" })).toThrow(/Unknown seat/);
    expect(() => e.grantOverride({ ...grant, reason: "  " })).toThrow(/reason/);
    expect(() => e.grantOverride({ ...grant, maxTier: "ultra" as never })).toThrow(/maxTier/);
    expect(() => e.revokeOverride("ovr-404", "owner-1")).toThrow(/Unknown override/);
    expect(() => e.revokeOverride("ovr-1", "book-1")).toThrow(/partner or owner/);
  });

  it("treats a tampered stored expiry as expired", () => {
    const e = firm();
    const o = e.grantOverride(grant);
    e.restoreOverrides([{ ...o, expiresAt: "not-a-date" }]);
    expect(authorizeSeatRequest(e, { seatId: "book-1" }, models).effectiveCeiling).toBe("fast");
  });

  it("validates strict ISO timestamps", () => {
    expect(parseStrictIsoTimestamp("2026-12-26T06:00:00Z")).toBe(T0);
    expect(parseStrictIsoTimestamp("2026-12-26T00:00:00-06:00")).toBe(T0);
    expect(parseStrictIsoTimestamp("2026-12-26T06:00:00.5Z")).toBe(T0 + 500);
    expect(parseStrictIsoTimestamp(42)).toBeNull();
    expect(parseStrictIsoTimestamp("2026-12-26T06:00:00")).toBeNull();
    expect(isSafePolicyId(" seat")).toBe(false);
    expect(isSafePolicyId("")).toBe(false);
  });
});

describe("seat spend ceilings layered with BudgetGuard", () => {
  it("blocks when seat daily cap is hit even if global budget remains", () => {
    const e = new SeatPolicyEngine({ now: () => T0, seats: [{ seatId: "book-1", role: "bookkeeper", dailyCapCents: 10 }] });
    const guard = new BudgetGuard({ sessionCapCents: 10_000, dailyCapCents: 10_000 });
    recordSeatSpend(e, "book-1", 100_000_000);
    expect(() => checkSeatBudgets(e, "book-1", guard, 1)).toThrow(SeatBudgetExceededError);
    expect(e.getAuditLog().at(-1)?.event).toBe("seat_budget_exceeded");
  });

  it("blocks when global BudgetGuard is exhausted even if seat cap remains", () => {
    const e = new SeatPolicyEngine({ now: () => T0, seats: [{ seatId: "owner-1", role: "owner", monthlyCapCents: 100_000 }] });
    const guard = new BudgetGuard({ sessionCapCents: 1, dailyCapCents: 1 });
    guard.recordSpend(20_000_000);
    expect(() => checkSeatBudgets(e, "owner-1", guard, 0)).toThrow(BudgetExceededError);
  });

  it("enforces role monthly caps and resets windows by clock", () => {
    const c = clock();
    const e = new SeatPolicyEngine({
      now: c.now,
      seats: [{ seatId: "staff-1", role: "staff_accountant" }],
      rolePolicies: new Map([["staff_accountant", { maxTier: "standard", monthlyCapCents: 5 }]]),
    });
    recordSeatSpend(e, "staff-1", 50_000_000);
    expect(() => checkSeatBudgets(e, "staff-1", undefined, 0)).toThrow(/seat-monthly/);
    c.advance(40 * 24 * HOUR);
    expect(() => checkSeatBudgets(e, "staff-1", undefined, 0)).not.toThrow();
    checkSeatBudgets(e, null, undefined, 0);
    recordSeatSpend(e, null, 1);
    recordSeatSpend(e, "ghost", 1);
  });

  it("rejects invalid caps and spend values", () => {
    expect(() => new SeatPolicyEngine({ seats: [{ seatId: "a", role: "intern", dailyCapCents: Number.NaN }] })).toThrow(RangeError);
    expect(() => new SeatPolicyEngine({ seats: [{ seatId: "a", role: "intern", monthlyCapCents: -1 }] })).toThrow(RangeError);
    const e = firm();
    expect(() => recordSeatSpend(e, "book-1", Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => checkSeatBudgets(e, "ghost", undefined, 0)).toThrow(/unregistered/);
    expect(() => checkSeatBudgets(e, "book-1", undefined, -5)).toThrow(RangeError);
  });
});

describe("audit chain integrity", () => {
  it("detects tampering and restores valid chains only", () => {
    const e = firm();
    authorizeSeatRequest(e, { seatId: "book-1", requestedModel: "grok-3" }, models);
    authorizeSeatRequest(e, { seatId: "intern-1", requestedModel: "grok-3" }, models);
    const log = e.getAuditLog();
    expect(verifyPolicyAuditChain(log)).toBe(true);
    const tampered = log.map((entry, i) => (i === 0 ? { ...entry, seatId: "owner-1" } : entry));
    expect(verifyPolicyAuditChain(tampered)).toBe(false);
    expect(verifyPolicyAuditChain(log.slice(1))).toBe(false);
    const fresh = firm();
    expect(fresh.restoreAuditLog(tampered)).toBe(false);
    expect(fresh.restoreAuditLog(log)).toBe(true);
    expect(fresh.getAuditLog()).toHaveLength(2);
  });
});

describe("BYOK session integration", () => {
  function adapter(calls: string[]): ProviderAdapter {
    return {
      kind: "custom",
      invoke: async (model) => {
        calls.push(model.id);
        return { content: "ok", modelId: model.id, provider: model.provider, inputTokens: 10, outputTokens: 10, latencyMs: 1 };
      },
    };
  }

  it("denies spoofed frontier requests before any provider is called", async () => {
    const calls: string[] = [];
    const custom = adapter(calls);
    const adapters = new Map(models.map((m) => [m.provider, custom] as const));
    const engine = firm();
    const session = createByokSession({ routerConfig: { models, adapters }, seatPolicy: engine, now: () => T0 });
    await expect(
      session.execute({ intent: "complex-reconcile", prompt: "reconcile", seatId: "book-1", requestedModel: "tier3-frontier-reasoning" }),
    ).rejects.toBeInstanceOf(TierPolicyDeniedError);
    expect(calls).toEqual([]);
  });

  it("routes a bookkeeper within fast tier and records seat spend", async () => {
    const calls: string[] = [];
    const custom = adapter(calls);
    const adapters = new Map(models.map((m) => [m.provider, custom] as const));
    const engine = firm();
    const session = createByokSession({ routerConfig: { models, adapters }, seatPolicy: engine, now: () => T0 });
    const result = await session.execute({ intent: "bulk-classify", prompt: "classify", seatId: "book-1", clientId: "client-a" });
    expect(result.executeResult.ok).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((id) => models.find((m) => m.id === id)?.tier !== 3)).toBe(true);
    expect(result.seatPolicy?.effectiveCeiling).toBe("fast");
    expect(result.ledgerEntry?.clientId).toBe("client-a");
  });

  it("keeps legacy behavior when no seat identity is supplied", async () => {
    const calls: string[] = [];
    const custom = adapter(calls);
    const adapters = new Map(models.map((m) => [m.provider, custom] as const));
    const session = createByokSession({ routerConfig: { models, adapters }, seatPolicy: firm(), now: () => T0 });
    const result = await session.execute({ intent: "support-chat", prompt: "hello", clientId: "client-a" });
    expect(result.seatPolicy).toBeNull();
  });
});

describe("role policy validation and engine configuration", () => {
  it("rejects malformed role policies and engine options", () => {
    const e = firm();
    expect(() => e.setRolePolicy("bookkeeper", { maxTier: "warp" as never })).toThrow(/maxTier/);
    expect(() => e.setRolePolicy("bookkeeper", null as never)).toThrow(/maxTier/);
    expect(() => e.setRolePolicy("ceo" as never, { maxTier: "fast" })).toThrow(/Unknown seat role/);
    expect(() => e.setRolePolicy("bookkeeper", { maxTier: "fast", onExceed: "maybe" as never })).toThrow(/onExceed/);
    expect(() => e.setRolePolicy("bookkeeper", { maxTier: "fast", allowedModelIds: "x" as never })).toThrow(/array/);
    expect(() => e.setRolePolicy("bookkeeper", { maxTier: "fast", deniedModelIds: ["__proto__"] })).toThrow(/invalid identifier/);
    expect(() => e.setRolePolicy("bookkeeper", { maxTier: "fast", allowedProviders: ["fax" as never] })).toThrow(/unknown provider/);
    expect(() => e.setRolePolicy("bookkeeper", { maxTier: "fast", deniedProviders: "x" as never })).toThrow(/array/);
    expect(() => new SeatPolicyEngine({ onExceed: "maybe" as never })).toThrow(/onExceed/);
    expect(() => new SeatPolicyEngine({ rolePolicies: new Map([["ceo" as never, { maxTier: "fast" }]]) })).toThrow(/Unknown seat role/);
    expect(() => e.registerSeat({ seatId: "z", role: "ceo" as never })).toThrow(/Unknown seat role/);
    expect(() => e.grantOverride(null as never)).toThrow(/object/);
    expect(() => e.grantOverride({ seatId: "book-1", maxTier: "fast", expiresAt: new Date(T0 + HOUR).toISOString(), grantedBySeatId: "owner-1", reason: "r", clientId: "__proto__" })).toThrow(/scope/);
  });

  it("applies model allowlists, provider denylists, and engine-wide downgrade", () => {
    const e = new SeatPolicyEngine({ onExceed: "downgrade", seats: [{ seatId: "book-1", role: "bookkeeper" }] });
    e.setRolePolicy("bookkeeper", { maxTier: "fast", allowedModelIds: ["tier1-local-ollama", "qwen2.5:14b"] });
    const d = authorizeSeatRequest(e, { seatId: "book-1" }, models);
    expect(d.models.every((m) => m.id === "tier1-local-ollama")).toBe(true);
    const down = authorizeSeatRequest(e, { seatId: "book-1", requestedModel: "tier0-deterministic" }, models);
    expect(down.action).toBe("downgrade");
    e.setRolePolicy("bookkeeper", { maxTier: "fast", allowedModelIds: ["no-such-model"] });
    expect(authorizeSeatRequest(e, { seatId: "book-1" }, models).reason).toContain("No configured model");
    e.setRolePolicy("bookkeeper", { maxTier: "fast", onExceed: "deny" });
    expect(authorizeSeatRequest(e, { seatId: "book-1", requestedModel: "grok-3" }, models).allowed).toBe(false);
  });

  it("uses the default clock and ignores lower-tier overrides", () => {
    const e = new SeatPolicyEngine({ seats: [{ seatId: "o", role: "owner" }, { seatId: "p", role: "partner" }] });
    const later = new Date(Date.now() + HOUR).toISOString();
    e.grantOverride({ seatId: "o", maxTier: "fast", expiresAt: later, grantedBySeatId: "p", reason: "lower", workstation: "PC-1" });
    expect(authorizeSeatRequest(e, { seatId: "o" }, models).effectiveCeiling).toBe("frontier_reasoning");
    e.restoreOverrides([{ overrideId: "__proto__" } as never, null as never]);
    expect(e.listOverrides()).toHaveLength(1);
  });
});

describe("policy stress", () => {
  it("evaluates 20,000 mixed policy checks deterministically with a valid audit chain", () => {
    const e = firm();
    e.grantOverride({
      seatId: "book-1",
      maxTier: "frontier_reasoning",
      clientId: "client-a",
      expiresAt: new Date(T0 + HOUR).toISOString(),
      grantedBySeatId: "owner-1",
      reason: "stress",
    });
    const seats = ["book-1", "staff-1", "owner-1", "ghost"];
    const clients = ["client-a", "client-b", undefined];
    let denied = 0;
    const before = process.memoryUsage().heapUsed;
    const start = performance.now();
    for (let i = 0; i < 20_000; i += 1) {
      const seatId = seats[i % seats.length] ?? "ghost";
      const clientId = clients[i % clients.length];
      const d = authorizeSeatRequest(e, { seatId, requestedModel: "grok-3", ...(clientId ? { clientId } : {}) }, models);
      if (!d.allowed) denied += 1;
    }
    const elapsed = performance.now() - start;
    const growthMb = (process.memoryUsage().heapUsed - before) / (1024 * 1024);
    console.log(`policy stress: 20000 checks in ${elapsed.toFixed(1)}ms, heap growth ${growthMb.toFixed(1)} MB, denied ${denied}`);
    expect(denied).toBeGreaterThan(0);
    expect(denied).toBeLessThan(20_000);
    expect(elapsed).toBeLessThan(10_000);
    expect(e.verifyAuditLog()).toBe(true);
  });
});
