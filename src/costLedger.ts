/**
 * Per-client and per-engagement BYOK API cost-accounting usage ledger with
 * exact integer micro-cent rollups and provider-reported vs estimated tagging.
 *
 * @packageDocumentation
 */
import type { TaskIntent } from "./intentRouting.js";
import {
  BYOK_COST_DISCLOSURE,
  BYOK_PROVIDER_REPORTED_DISCLOSURE,
  microCentsToCents,
} from "./rateTable.js";
import type { CostSource } from "./rateTable.js";
import type { ProviderKind } from "./types.js";

/** Default client/engagement tag when a caller omits an explicit identifier. */
export const UNASSIGNED_COST_TAG = "unassigned";

/** Single immutable usage entry recorded for one routed API call. */
export interface UsageLedgerEntry {
  readonly id: string;
  readonly clientId: string;
  readonly engagementId: string;
  readonly intent: TaskIntent;
  readonly provider: ProviderKind;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly costMicroCents: number;
  readonly costCents: number;
  readonly costSource: CostSource;
  readonly timestampIso: string;
  readonly disclosure: string;
}

/** Input passed to {@link UsageCostLedger.record}. */
export interface RecordUsageInput {
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly intent: TaskIntent;
  readonly provider: ProviderKind;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number;
  readonly costMicroCents: number;
  readonly costSource: CostSource;
  readonly timestampIso?: string;
}

/** Filter criteria for querying or exporting ledger entries. */
export interface UsageLedgerFilter {
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly intent?: TaskIntent;
  readonly provider?: ProviderKind;
  readonly costSource?: CostSource;
}

/** Aggregated usage and exact micro-cent-summed cost rollup. */
export interface UsageRollup {
  readonly key: string;
  readonly clientId: string;
  readonly engagementId?: string;
  readonly callCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly totalCostMicroCents: number;
  readonly totalCostCents: number;
  readonly estimatedCallCount: number;
  readonly providerReportedCallCount: number;
  readonly disclosure: string;
}

interface MutableRollup {
  readonly key: string;
  readonly clientId: string;
  readonly engagementId?: string;
  callCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalCostMicroCents: number;
  estimatedCallCount: number;
  providerReportedCallCount: number;
}

function assertNonNegFinite(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return Math.round(value);
}

function normalizeTag(raw: string | undefined): string {
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : UNASSIGNED_COST_TAG;
}

const FILTER_KEYS: readonly (keyof UsageLedgerFilter)[] = [
  "clientId",
  "engagementId",
  "intent",
  "provider",
  "costSource",
];

function matchesFilter(entry: UsageLedgerEntry, filter?: UsageLedgerFilter): boolean {
  if (!filter) {
    return true;
  }
  return FILTER_KEYS.every((k) => filter[k] === undefined || entry[k] === filter[k]);
}

function accumulateRollup(
  buckets: Map<string, MutableRollup>,
  entry: UsageLedgerEntry,
  includeEngagement: boolean,
): void {
  const key = includeEngagement ? `${entry.clientId}::${entry.engagementId}` : entry.clientId;
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = {
      key,
      clientId: entry.clientId,
      ...(includeEngagement ? { engagementId: entry.engagementId } : {}),
      callCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalCostMicroCents: 0,
      estimatedCallCount: 0,
      providerReportedCallCount: 0,
    };
    buckets.set(key, bucket);
  }
  bucket.callCount += 1;
  bucket.inputTokens += entry.inputTokens;
  bucket.outputTokens += entry.outputTokens;
  bucket.cachedTokens += entry.cachedTokens;
  bucket.totalCostMicroCents += entry.costMicroCents;
  if (entry.costSource === "provider-reported") {
    bucket.providerReportedCallCount += 1;
  } else {
    bucket.estimatedCallCount += 1;
  }
}

function finalizeRollups(buckets: Map<string, MutableRollup>): UsageRollup[] {
  return Array.from(buckets.values()).map((b) => ({
    key: b.key,
    clientId: b.clientId,
    ...(b.engagementId !== undefined ? { engagementId: b.engagementId } : {}),
    callCount: b.callCount,
    inputTokens: b.inputTokens,
    outputTokens: b.outputTokens,
    cachedTokens: b.cachedTokens,
    totalCostMicroCents: b.totalCostMicroCents,
    totalCostCents: microCentsToCents(b.totalCostMicroCents),
    estimatedCallCount: b.estimatedCallCount,
    providerReportedCallCount: b.providerReportedCallCount,
    disclosure: b.estimatedCallCount > 0 ? BYOK_COST_DISCLOSURE : BYOK_PROVIDER_REPORTED_DISCLOSURE,
  }));
}

/**
 * In-memory per-client and per-engagement cost-accounting usage ledger.
 */
export class UsageCostLedger {
  private readonly entries: UsageLedgerEntry[] = [];
  private readonly now: () => number;
  private sequence = 0;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** Records one routed API call into the usage ledger. */
  record(input: RecordUsageInput): UsageLedgerEntry {
    const model = input.model.trim();
    if (!model) {
      throw new RangeError("Ledger entry model must be a non-empty string");
    }
    const costMicroCents = assertNonNegFinite(input.costMicroCents, "costMicroCents");
    this.sequence = this.sequence < Number.MAX_SAFE_INTEGER ? this.sequence + 1 : 1;
    const entry: UsageLedgerEntry = {
      id: `usage-${this.sequence}`,
      clientId: normalizeTag(input.clientId),
      engagementId: normalizeTag(input.engagementId),
      intent: input.intent,
      provider: input.provider,
      model,
      inputTokens: assertNonNegFinite(input.inputTokens, "inputTokens"),
      outputTokens: assertNonNegFinite(input.outputTokens, "outputTokens"),
      cachedTokens: assertNonNegFinite(input.cachedTokens ?? 0, "cachedTokens"),
      costMicroCents,
      costCents: microCentsToCents(costMicroCents),
      costSource: input.costSource,
      timestampIso: input.timestampIso ?? new Date(this.now()).toISOString(),
      disclosure: input.costSource === "provider-reported"
        ? BYOK_PROVIDER_REPORTED_DISCLOSURE
        : BYOK_COST_DISCLOSURE,
    };
    this.entries.push(entry);
    return entry;
  }

  /** Returns matching ledger entries as a shallow copy. */
  getEntries(filter?: UsageLedgerFilter): readonly UsageLedgerEntry[] {
    return this.entries.filter((e) => matchesFilter(e, filter));
  }

  /** Aggregates usage and costs by clientId using exact micro-cent sums. */
  rollupByClient(filter?: UsageLedgerFilter): readonly UsageRollup[] {
    const buckets = new Map<string, MutableRollup>();
    for (const entry of this.getEntries(filter)) {
      accumulateRollup(buckets, entry, false);
    }
    return finalizeRollups(buckets);
  }

  /** Aggregates usage and costs by clientId + engagementId using exact micro-cent sums. */
  rollupByEngagement(filter?: UsageLedgerFilter): readonly UsageRollup[] {
    const buckets = new Map<string, MutableRollup>();
    for (const entry of this.getEntries(filter)) {
      accumulateRollup(buckets, entry, true);
    }
    return finalizeRollups(buckets);
  }

  /** Total number of recorded entries. */
  get size(): number {
    return this.entries.length;
  }
}
