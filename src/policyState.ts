/**
 * JSON persistence for the seat policy CLI: seats, role policies, overrides,
 * and the hash-chained audit log, written atomically (temp file + rename).
 *
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parseJsonFailClosed } from "./jsonLoad.js";
import { assertWritableNotSymlink, isNotFoundError, readBoundedRegularFile } from "./safeRead.js";
import type { RoleTierPolicy, SeatRegistration } from "./policyConfig.js";
import type { PolicyAuditEntry } from "./policyAudit.js";
import type { TierOverride } from "./policyOverrides.js";
import { isSeatRole } from "./policyTiers.js";
import type { SeatRole } from "./policyTiers.js";
import { SeatPolicyEngine } from "./seatPolicyEngine.js";

/** Default policy state file name in the current working directory. */
export const DEFAULT_POLICY_STATE_FILE = ".sovereign-model-router-policy.json";

const MAX_STATE_BYTES = 16 * 1024 * 1024;

interface PolicyStateFile {
  readonly schemaVersion: 1;
  readonly seats: readonly SeatRegistration[];
  readonly rolePolicies: Readonly<Record<string, RoleTierPolicy>>;
  readonly overrides: readonly TierOverride[];
  readonly audit: readonly PolicyAuditEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rolePolicyMap(raw: unknown): Map<SeatRole, RoleTierPolicy> {
  const map = new Map<SeatRole, RoleTierPolicy>();
  if (!isRecord(raw)) return map;
  for (const [role, policy] of Object.entries(raw)) {
    if (isSeatRole(role) && isRecord(policy)) map.set(role, { ...policy, maxTier: policy["maxTier"] as RoleTierPolicy["maxTier"] });
  }
  return map;
}

function asArray<T>(value: unknown): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [];
}

/** Loads a policy engine from a state file; a missing file yields firm defaults. */
export async function loadPolicyState(filePath: string): Promise<SeatPolicyEngine> {
  let text: string;
  try {
    text = await readBoundedRegularFile(filePath, MAX_STATE_BYTES);
  } catch (err) {
    if (isNotFoundError(err)) return new SeatPolicyEngine();
    throw err;
  }
  const parsed: unknown = parseJsonFailClosed(text, "Policy state file");
  if (!isRecord(parsed)) throw new RangeError("Policy state file must contain a JSON object");
  const engine = new SeatPolicyEngine({ rolePolicies: rolePolicyMap(parsed["rolePolicies"]) });
  for (const seat of asArray<SeatRegistration>(parsed["seats"])) engine.registerSeat(seat);
  engine.restoreOverrides(asArray<TierOverride>(parsed["overrides"]));
  const audit = asArray<PolicyAuditEntry>(parsed["audit"]);
  if (!engine.restoreAuditLog(audit)) throw new RangeError("Policy audit log hash chain verification failed");
  return engine;
}

function serializeState(engine: SeatPolicyEngine): string {
  const rolePolicies: Record<string, RoleTierPolicy> = {};
  for (const [role, policy] of engine.getRolePolicies()) {
    Object.defineProperty(rolePolicies, role, { value: policy, enumerable: true, writable: true, configurable: true });
  }
  const state: PolicyStateFile = {
    schemaVersion: 1,
    seats: engine.listSeats(),
    rolePolicies,
    overrides: engine.listOverrides(),
    audit: engine.getAuditLog(),
  };
  return `${JSON.stringify(state, null, 2)}\n`;
}

/** Atomically writes the policy state (temp file in the same directory, then rename). */
export async function savePolicyState(filePath: string, engine: SeatPolicyEngine): Promise<void> {
  await assertWritableNotSymlink(filePath);
  const dir = path.dirname(path.resolve(filePath));
  const tmp = path.join(dir, `.${path.basename(filePath)}.${randomBytes(6).toString("hex")}.tmp`);
  const handle = await fs.open(tmp, "wx", 0o600);
  try {
    await handle.writeFile(serializeState(engine), "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, filePath);
}
