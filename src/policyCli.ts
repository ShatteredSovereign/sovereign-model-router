/**
 * CLI subcommands for owner seat model tier policies:
 * policy inspect | check | register-seat | grant-override | revoke-override.
 *
 * @packageDocumentation
 */
import * as os from "node:os";
import { isPolicyTierName, isSeatRole } from "./policyTiers.js";
import type { PolicyTierName, SeatRole } from "./policyTiers.js";
import { DEFAULT_POLICY_STATE_FILE, loadPolicyState, savePolicyState } from "./policyState.js";
import { authorizeSeatRequest } from "./seatPolicyAuthorize.js";
import type { SeatPolicyEngine, SeatPolicyRequest } from "./seatPolicyEngine.js";
import { DEFAULT_REFERENCE_MODELS } from "./defaultCatalog.js";
import { redactText } from "./secretRedact.js";
import type { CliIo } from "./types.js";

type Flags = ReadonlyMap<string, string | boolean>;

function str(flags: Flags, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

function statePath(flags: Flags): string {
  return str(flags, "--state") ?? DEFAULT_POLICY_STATE_FILE;
}

function workstation(flags: Flags): string {
  return str(flags, "--workstation") ?? os.hostname();
}

function fail(io: CliIo, message: string): number {
  io.stderr(`${message}\n`);
  return 1;
}

function emit(io: CliIo, payload: unknown): void {
  io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
}

function inspectPayload(engine: SeatPolicyEngine, seatId: string | undefined): unknown {
  const nowMs = Date.now();
  const overrides = engine.listOverrides().map((o) => ({
    ...o,
    active: o.revokedAt === undefined && Date.parse(o.expiresAt) > nowMs,
  }));
  return {
    rolePolicies: Object.fromEntries(engine.getRolePolicies()),
    seats: seatId === undefined ? engine.listSeats() : engine.listSeats().filter((s) => s.seatId === seatId),
    overrides: seatId === undefined ? overrides : overrides.filter((o) => o.seatId === seatId),
    auditEntries: engine.getAuditLog().length,
    auditChainValid: engine.verifyAuditLog(),
  };
}

async function handleInspect(flags: Flags, io: CliIo): Promise<number> {
  const engine = await loadPolicyState(statePath(flags));
  emit(io, inspectPayload(engine, str(flags, "--seat")));
  return 0;
}

function checkRequest(flags: Flags): SeatPolicyRequest {
  const out: { -readonly [K in keyof SeatPolicyRequest]: SeatPolicyRequest[K] } = {};
  const seat = str(flags, "--seat");
  const role = str(flags, "--role");
  const client = str(flags, "--client");
  const engagement = str(flags, "--engagement");
  const model = str(flags, "--model");
  if (seat !== undefined) out.seatId = seat;
  if (role !== undefined) out.role = role as SeatRole;
  if (client !== undefined) out.clientId = client;
  if (engagement !== undefined) out.engagementId = engagement;
  if (model !== undefined) out.requestedModel = model;
  out.workstation = workstation(flags);
  return out;
}

async function handleCheck(flags: Flags, io: CliIo): Promise<number> {
  const file = statePath(flags);
  const engine = await loadPolicyState(file);
  const decision = authorizeSeatRequest(engine, checkRequest(flags), DEFAULT_REFERENCE_MODELS);
  await savePolicyState(file, engine);
  const { models, signals, ...summary } = decision;
  emit(io, { ...summary, permittedModelIds: models.map((m) => m.id), effectiveSignals: signals });
  return decision.allowed ? 0 : 3;
}

async function handleRegisterSeat(flags: Flags, io: CliIo): Promise<number> {
  const seatId = str(flags, "--seat");
  const role = str(flags, "--role");
  if (seatId === undefined || !isSeatRole(role)) return fail(io, "Usage: policy register-seat --seat <id> --role <role>");
  const file = statePath(flags);
  const engine = await loadPolicyState(file);
  engine.registerSeat({ seatId, role });
  await savePolicyState(file, engine);
  emit(io, { registered: { seatId, role } });
  return 0;
}

async function handleGrant(flags: Flags, io: CliIo): Promise<number> {
  const seatId = str(flags, "--seat");
  const tier = str(flags, "--tier");
  const expiresAt = str(flags, "--expires");
  const grantedBy = str(flags, "--granted-by");
  const reason = str(flags, "--reason");
  if (seatId === undefined || !isPolicyTierName(tier) || expiresAt === undefined || grantedBy === undefined || reason === undefined) {
    return fail(io, "Usage: policy grant-override --seat <id> --tier <tier> --expires <ISO-8601> --granted-by <seat> --reason <text> [--client <id>] [--engagement <id>]");
  }
  const file = statePath(flags);
  const engine = await loadPolicyState(file);
  const client = str(flags, "--client");
  const engagement = str(flags, "--engagement");
  const granted = engine.grantOverride({
    seatId,
    maxTier: tier as PolicyTierName,
    expiresAt,
    grantedBySeatId: grantedBy,
    reason,
    workstation: workstation(flags),
    ...(client !== undefined ? { clientId: client } : {}),
    ...(engagement !== undefined ? { engagementId: engagement } : {}),
  });
  await savePolicyState(file, engine);
  emit(io, { granted });
  return 0;
}

async function handleRevoke(flags: Flags, io: CliIo): Promise<number> {
  const overrideId = str(flags, "--override");
  const revokedBy = str(flags, "--revoked-by") ?? str(flags, "--granted-by");
  if (overrideId === undefined || revokedBy === undefined) {
    return fail(io, "Usage: policy revoke-override --override <id> --revoked-by <seat>");
  }
  const file = statePath(flags);
  const engine = await loadPolicyState(file);
  const revoked = engine.revokeOverride(overrideId, revokedBy, workstation(flags));
  await savePolicyState(file, engine);
  emit(io, { revoked });
  return 0;
}

type PolicyHandler = (flags: Flags, io: CliIo) => Promise<number>;

const POLICY_COMMANDS = new Map<string, PolicyHandler>([
  ["inspect", handleInspect],
  ["check", handleCheck],
  ["register-seat", handleRegisterSeat],
  ["grant-override", handleGrant],
  ["revoke-override", handleRevoke],
]);

/** Dispatches `policy <subcommand>` CLI invocations. */
export async function runPolicyCli(positionals: readonly string[], flags: Flags, io: CliIo): Promise<number> {
  const sub = positionals[1] ?? "inspect";
  const handler = POLICY_COMMANDS.get(sub);
  if (!handler) {
    io.stderr(`Unknown policy subcommand "${sub}". Use inspect, check, register-seat, grant-override, or revoke-override.\n`);
    return 2;
  }
  try {
    return await handler(flags, io);
  } catch (err) {
    return fail(io, `Policy command failed: ${redactText(err instanceof Error ? err.message : String(err))}`);
  }
}
