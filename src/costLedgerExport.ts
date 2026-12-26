/**
 * Pass-through billing export helpers (JSON + CSV) for UsageCostLedger.
 * Includes mandatory BYOK estimate disclosures and FM-016 CSV formula-injection
 * neutralization so sovereign-time-billing and sovereign-accounting can ingest
 * client disbursements safely.
 *
 * @packageDocumentation
 */
import type { UsageCostLedger, UsageLedgerEntry, UsageLedgerFilter, UsageRollup } from "./costLedger.js";
import { BYOK_COST_DISCLOSURE, centsToUsd, microCentsToCents } from "./rateTable.js";

/** Schema version for structured pass-through disbursement JSON exports. */
export const PASSTHROUGH_EXPORT_SCHEMA_VERSION = "sovereign.api-cost-passthrough.v1";

/** Summary totals included in a pass-through JSON export. */
export interface PassThroughSummary {
  readonly entryCount: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCachedTokens: number;
  readonly totalCostMicroCents: number;
  readonly totalCostCents: number;
  readonly totalCostUsd: number;
  readonly estimatedCallCount: number;
  readonly providerReportedCallCount: number;
}

/** Structured JSON export ready for sovereign-time-billing and sovereign-accounting. */
export interface PassThroughExportPayload {
  readonly schemaVersion: typeof PASSTHROUGH_EXPORT_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly disclosure: string;
  readonly summary: PassThroughSummary;
  readonly byClient: readonly UsageRollup[];
  readonly byEngagement: readonly UsageRollup[];
  readonly entries: readonly UsageLedgerEntry[];
}

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula triggers (FM-016) and RFC-4180 quotes a CSV cell.
 */
export function formatSafeCsvCell(value: string | number): string {
  const raw = String(value);
  const neutralized = FORMULA_TRIGGER_RE.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function summarizeEntries(entries: readonly UsageLedgerEntry[]): PassThroughSummary {
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let totalCostMicroCents = 0;
  let estimatedCallCount = 0;
  let providerReportedCallCount = 0;

  for (const e of entries) {
    totalInputTokens += e.inputTokens;
    totalOutputTokens += e.outputTokens;
    totalCachedTokens += e.cachedTokens;
    totalCostMicroCents += e.costMicroCents;
    if (e.costSource === "provider-reported") {
      providerReportedCallCount += 1;
    } else {
      estimatedCallCount += 1;
    }
  }
  const totalCostCents = microCentsToCents(totalCostMicroCents);
  return {
    entryCount: entries.length,
    totalInputTokens,
    totalOutputTokens,
    totalCachedTokens,
    totalCostMicroCents,
    totalCostCents,
    totalCostUsd: centsToUsd(totalCostCents),
    estimatedCallCount,
    providerReportedCallCount,
  };
}

/**
 * Exports a structured pass-through disbursement JSON payload with mandatory disclosure.
 */
export function exportPassThroughJson(
  ledger: UsageCostLedger,
  filter?: UsageLedgerFilter,
  now: () => number = () => Date.now(),
): PassThroughExportPayload {
  const entries = ledger.getEntries(filter);
  return {
    schemaVersion: PASSTHROUGH_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date(now()).toISOString(),
    disclosure: BYOK_COST_DISCLOSURE,
    summary: summarizeEntries(entries),
    byClient: ledger.rollupByClient(filter),
    byEngagement: ledger.rollupByEngagement(filter),
    entries,
  };
}

const CSV_HEADERS: readonly string[] = [
  "id",
  "timestamp_iso",
  "client_id",
  "engagement_id",
  "intent",
  "provider",
  "model",
  "input_tokens",
  "output_tokens",
  "cached_tokens",
  "cost_cents",
  "cost_usd",
  "cost_source",
  "disclosure",
];

function entryToCsvRow(entry: UsageLedgerEntry): string {
  const cells: readonly (string | number)[] = [
    entry.id,
    entry.timestampIso,
    entry.clientId,
    entry.engagementId,
    entry.intent,
    entry.provider,
    entry.model,
    entry.inputTokens,
    entry.outputTokens,
    entry.cachedTokens,
    entry.costCents,
    centsToUsd(entry.costCents).toFixed(2),
    entry.costSource,
    entry.disclosure,
  ];
  return cells.map(formatSafeCsvCell).join(",");
}

/**
 * Exports client/engagement usage entries as RFC-4180 CSV with a mandatory
 * disclosure header line and FM-016 formula-injection protection.
 */
export function exportPassThroughCsv(
  ledger: UsageCostLedger,
  filter?: UsageLedgerFilter,
): string {
  const entries = ledger.getEntries(filter);
  const lines: string[] = [
    `# DISCLOSURE: ${BYOK_COST_DISCLOSURE}`,
    CSV_HEADERS.join(","),
    ...entries.map(entryToCsvRow),
  ];
  return `${lines.join("\n")}\n`;
}
