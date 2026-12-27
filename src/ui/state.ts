/**
 * Local UI configuration: BYOK provider keys, routing budgets, breaker, and ledger.
 * Keys are stored locally and never logged. Vault paths are refused.
 *
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { DEFAULT_BREAKER_COOLDOWN_MS, DEFAULT_BREAKER_FAILURE_THRESHOLD } from "../constants.js";
import { DEFAULT_DAILY_CAP_CENTS, DEFAULT_SESSION_CAP_CENTS } from "../budgetGuard.js";
import { parseJsonFailClosed } from "../jsonLoad.js";
import { assertWritableNotSymlink, isNotFoundError, readBoundedRegularFile } from "../safeRead.js";
import { whatsNewStatePathProblem } from "../whatsNewState.js";
import { isUnchangedMaskedKey, maskApiKey } from "./text.js";

/** Default UI state file in the current working directory. */
export const DEFAULT_UI_STATE_FILE = ".sovereign-model-router-ui.json";

/** BYOK providers shown in the local UI. */
export const UI_BYOK_PROVIDERS = ["openai", "anthropic", "gemini", "xai"] as const;
export type UiByokProvider = (typeof UI_BYOK_PROVIDERS)[number];

/** Per-provider stored key. */
export interface UiProviderRecord {
  readonly apiKey: string;
}

/** Routing policy and budget fields editable in the UI. */
export interface UiPolicyState {
  readonly sessionCapCents: number;
  readonly dailyCapCents: number;
  readonly tierBudgetsCents: readonly [number, number, number, number];
  readonly failureThreshold: number;
  readonly cooldownMs: number;
}

/** Cost ledger summary stored with the UI session. */
export interface UiLedgerSummary {
  readonly callCount: number;
  readonly totalCostCents: number;
  readonly byProvider: Readonly<Record<string, number>>;
}

/** Full local UI state. */
export interface UiStateFile {
  readonly schemaVersion: 1;
  readonly providers: Readonly<Partial<Record<UiByokProvider, UiProviderRecord>>>;
  readonly policy: UiPolicyState;
  readonly ledger: UiLedgerSummary;
}

const STATE_FILE_MODE = 0o600;
const MAX_STATE_BYTES = 65_536;
const MIN_API_KEY = 8;

const DEFAULT_TIER1_BUDGET_CENTS = 50;
const DEFAULT_TIER2_BUDGET_CENTS = 200;
const DEFAULT_TIER3_BUDGET_CENTS = 500;

const DEFAULT_POLICY: UiPolicyState = {
  sessionCapCents: DEFAULT_SESSION_CAP_CENTS,
  dailyCapCents: DEFAULT_DAILY_CAP_CENTS,
  tierBudgetsCents: [0, DEFAULT_TIER1_BUDGET_CENTS, DEFAULT_TIER2_BUDGET_CENTS, DEFAULT_TIER3_BUDGET_CENTS],
  failureThreshold: DEFAULT_BREAKER_FAILURE_THRESHOLD,
  cooldownMs: DEFAULT_BREAKER_COOLDOWN_MS,
};

const DEFAULT_LEDGER: UiLedgerSummary = { callCount: 0, totalCostCents: 0, byProvider: {} };

/** Empty UI state used when no file exists yet. */
export function emptyUiState(): UiStateFile {
  return { schemaVersion: 1, providers: {}, policy: DEFAULT_POLICY, ledger: DEFAULT_LEDGER };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonNegInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function readTierBudgets(raw: unknown): readonly [number, number, number, number] {
  if (!Array.isArray(raw) || raw.length !== 4) return DEFAULT_POLICY.tierBudgetsCents;
  return [
    asNonNegInt(raw[0], 0),
    asNonNegInt(raw[1], DEFAULT_TIER1_BUDGET_CENTS),
    asNonNegInt(raw[2], DEFAULT_TIER2_BUDGET_CENTS),
    asNonNegInt(raw[3], DEFAULT_TIER3_BUDGET_CENTS),
  ];
}

function readPolicy(raw: unknown): UiPolicyState {
  if (!isRecord(raw)) return DEFAULT_POLICY;
  return {
    sessionCapCents: asNonNegInt(raw["sessionCapCents"], DEFAULT_POLICY.sessionCapCents),
    dailyCapCents: asNonNegInt(raw["dailyCapCents"], DEFAULT_POLICY.dailyCapCents),
    tierBudgetsCents: readTierBudgets(raw["tierBudgetsCents"]),
    failureThreshold: Math.max(1, asNonNegInt(raw["failureThreshold"], DEFAULT_POLICY.failureThreshold)),
    cooldownMs: asNonNegInt(raw["cooldownMs"], DEFAULT_POLICY.cooldownMs),
  };
}

function readProviders(raw: unknown): Partial<Record<UiByokProvider, UiProviderRecord>> {
  const out: Partial<Record<UiByokProvider, UiProviderRecord>> = {};
  if (!isRecord(raw)) return out;
  for (const provider of UI_BYOK_PROVIDERS) {
    const entry = raw[provider];
    if (!isRecord(entry) || typeof entry["apiKey"] !== "string") continue;
    if (entry["apiKey"].length < MIN_API_KEY) continue;
    out[provider] = { apiKey: entry["apiKey"] };
  }
  return out;
}

function isSafeLedgerKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

function readProviderCosts(raw: unknown): Record<string, number> {
  const byProvider: Record<string, number> = {};
  if (!isRecord(raw)) return byProvider;
  for (const [k, v] of Object.entries(raw)) {
    if (!isSafeLedgerKey(k)) continue;
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) byProvider[k] = v;
  }
  return byProvider;
}

function readLedger(raw: unknown): UiLedgerSummary {
  if (!isRecord(raw)) return DEFAULT_LEDGER;
  return {
    callCount: asNonNegInt(raw["callCount"], 0),
    totalCostCents: asNonNegInt(raw["totalCostCents"], 0),
    byProvider: readProviderCosts(raw["byProvider"]),
  };
}

function parseUiState(raw: string): UiStateFile {
  const parsed = parseJsonFailClosed(raw, "UI state");
  if (!isRecord(parsed)) return emptyUiState();
  return {
    schemaVersion: 1,
    providers: readProviders(parsed["providers"]),
    policy: readPolicy(parsed["policy"]),
    ledger: readLedger(parsed["ledger"]),
  };
}

/** Loads UI state from disk, or empty defaults when missing. */
export async function loadUiState(filePath: string): Promise<UiStateFile> {
  if (whatsNewStatePathProblem(filePath) !== null) return emptyUiState();
  try {
    return parseUiState(await readBoundedRegularFile(filePath, MAX_STATE_BYTES));
  } catch {
    // intentional-fallback: missing or unreadable UI state starts from defaults.
    return emptyUiState();
  }
}

async function unlinkQuiet(tmp: string): Promise<void> {
  try {
    await fs.unlink(tmp);
  } catch (err) {
    if (!isNotFoundError(err)) return;
  }
}

/** Persists UI state atomically with mode 0600. */
export async function saveUiState(filePath: string, state: UiStateFile): Promise<boolean> {
  if (whatsNewStatePathProblem(filePath) !== null) return false;
  const resolved = path.resolve(filePath);
  const tmp = path.join(path.dirname(resolved), `.${path.basename(resolved)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await assertWritableNotSymlink(resolved);
    const handle = await fs.open(tmp, "wx", STATE_FILE_MODE);
    try {
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, resolved);
    return true;
  } catch {
    // intentional-fallback: a failed write leaves the previous UI state intact.
    await unlinkQuiet(tmp);
    return false;
  }
}

/** Public provider view with masked keys only. */
export function maskedProviders(state: UiStateFile): Record<string, { configured: boolean; maskedKey: string }> {
  const out: Record<string, { configured: boolean; maskedKey: string }> = {};
  for (const provider of UI_BYOK_PROVIDERS) {
    const key = state.providers[provider]?.apiKey;
    out[provider] = { configured: key !== undefined, maskedKey: maskApiKey(key) };
  }
  return out;
}

function nextProviderKey(submitted: unknown, stored: string | undefined): string | undefined {
  if (typeof submitted !== "string") return stored;
  if (isUnchangedMaskedKey(submitted, stored)) return stored;
  const trimmed = submitted.trim();
  if (trimmed.length < MIN_API_KEY) return stored;
  return trimmed;
}

/** JSON patch for BYOK provider keys. Values are untrusted until validated. */
export interface UiProviderPatch {
  readonly openai?: unknown;
  readonly anthropic?: unknown;
  readonly gemini?: unknown;
  readonly xai?: unknown;
}

/** JSON patch for routing policy and budget fields. */
export interface UiPolicyPatch {
  readonly sessionCapCents?: unknown;
  readonly dailyCapCents?: unknown;
  readonly tierBudgetsCents?: unknown;
  readonly failureThreshold?: unknown;
  readonly cooldownMs?: unknown;
}

/** Applies a provider update without echoing raw keys. */
export function applyProviderUpdate(state: UiStateFile, patch: UiProviderPatch): UiStateFile {
  const providers: Partial<Record<UiByokProvider, UiProviderRecord>> = {};
  for (const provider of UI_BYOK_PROVIDERS) {
    const next = nextProviderKey(patch[provider], state.providers[provider]?.apiKey);
    if (next !== undefined) providers[provider] = { apiKey: next };
  }
  return { ...state, providers };
}

function tupleBudgets(raw: unknown, fallback: UiPolicyState["tierBudgetsCents"]): UiPolicyState["tierBudgetsCents"] {
  return Array.isArray(raw) ? readTierBudgets(raw) : fallback;
}

/** Applies routing policy and budget edits. */
export function applyPolicyUpdate(state: UiStateFile, patch: UiPolicyPatch): UiStateFile {
  const policy = state.policy;
  return {
    ...state,
    policy: {
      sessionCapCents: asNonNegInt(patch.sessionCapCents, policy.sessionCapCents),
      dailyCapCents: asNonNegInt(patch.dailyCapCents, policy.dailyCapCents),
      tierBudgetsCents: tupleBudgets(patch.tierBudgetsCents, policy.tierBudgetsCents),
      failureThreshold: Math.max(1, asNonNegInt(patch.failureThreshold, policy.failureThreshold)),
      cooldownMs: asNonNegInt(patch.cooldownMs, policy.cooldownMs),
    },
  };
}
