import { describe, expect, it } from "vitest";
import {
  BYOK_COST_DISCLOSURE,
  BYOK_PROVIDER_REPORTED_DISCLOSURE,
  exportPassThroughCsv,
  exportPassThroughJson,
  formatSafeCsvCell,
  PASSTHROUGH_EXPORT_SCHEMA_VERSION,
  UNASSIGNED_COST_TAG,
  UsageCostLedger,
} from "../src/index.js";

describe("UsageCostLedger and pass-through exports", () => {
  it("sums exact micro-cents across rollups without rounding drift and tracks costSource", () => {
    const fixedNow = (): number => Date.parse("2026-12-25T18:00:00.000Z");
    const ledger = new UsageCostLedger(fixedNow);

    // Three sub-cent calls of 400,000 micro-cents (0.4c each) => 1,200,000 micro-cents => 1c rollup
    for (let i = 0; i < 3; i += 1) {
      const e = ledger.record({
        clientId: "client-acme",
        engagementId: "2025-1040",
        intent: "bulk-classify",
        provider: "openai",
        model: "gpt-4.1-mini",
        inputTokens: 1000,
        outputTokens: 500,
        cachedTokens: 200,
        costMicroCents: 400_000,
        costSource: "estimated",
      });
      expect(e.costCents).toBe(0);
      expect(e.disclosure).toBe(BYOK_COST_DISCLOSURE);
    }

    // One provider-reported OpenRouter call for another engagement on same client
    const exactEntry = ledger.record({
      clientId: "client-acme",
      engagementId: "2025-audit",
      intent: "extract-document",
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4-5",
      inputTokens: 5000,
      outputTokens: 1000,
      costMicroCents: 2_500_000,
      costSource: "provider-reported",
    });
    expect(exactEntry.costCents).toBe(3);
    expect(exactEntry.disclosure).toBe(BYOK_PROVIDER_REPORTED_DISCLOSURE);

    // Unassigned default tags when omitted
    const unassigned = ledger.record({
      intent: "support-chat",
      provider: "ollama",
      model: "qwen2.5:7b",
      inputTokens: 500,
      outputTokens: 200,
      costMicroCents: 0,
      costSource: "estimated",
    });
    expect(unassigned.clientId).toBe(UNASSIGNED_COST_TAG);
    expect(unassigned.engagementId).toBe(UNASSIGNED_COST_TAG);
    expect(ledger.size).toBe(5);

    const byClient = ledger.rollupByClient();
    const acme = byClient.find((r) => r.clientId === "client-acme");
    expect(acme?.callCount).toBe(4);
    expect(acme?.totalCostMicroCents).toBe(3_700_000);
    expect(acme?.totalCostCents).toBe(4);
    expect(acme?.estimatedCallCount).toBe(3);
    expect(acme?.providerReportedCallCount).toBe(1);
    expect(acme?.disclosure).toBe(BYOK_COST_DISCLOSURE);

    const byEng = ledger.rollupByEngagement({ clientId: "client-acme" });
    expect(byEng).toHaveLength(2);
    const auditEng = byEng.find((r) => r.engagementId === "2025-audit");
    expect(auditEng?.disclosure).toBe(BYOK_PROVIDER_REPORTED_DISCLOSURE);
    expect(ledger.getEntries({ provider: "openrouter", costSource: "provider-reported" })).toHaveLength(1);
  });

  it("exports pass-through JSON and FM-016 formula-safe CSV with mandatory disclosure", () => {
    const fixedNow = (): number => Date.parse("2026-12-25T18:30:00.000Z");
    const ledger = new UsageCostLedger(fixedNow);
    ledger.record({
      clientId: "=SUM(A1:A5)",
      engagementId: "  +cmd|' /C calc'!A0",
      intent: "extract-document",
      provider: "openai",
      model: 'gpt-4.1,"special"',
      inputTokens: 2000,
      outputTokens: 1000,
      costMicroCents: 5_000_000,
      costSource: "estimated",
    });

    const json = exportPassThroughJson(ledger, undefined, fixedNow);
    expect(json.schemaVersion).toBe(PASSTHROUGH_EXPORT_SCHEMA_VERSION);
    expect(json.disclosure).toBe(BYOK_COST_DISCLOSURE);
    expect(json.summary.totalCostCents).toBe(5);
    expect(json.summary.totalCostUsd).toBe(0.05);
    expect(json.entries).toHaveLength(1);

    const csv = exportPassThroughCsv(ledger);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toContain("# DISCLOSURE:");
    expect(lines[0]).toContain(BYOK_COST_DISCLOSURE);
    expect(lines[1]).toContain("client_id,engagement_id,intent,provider,model");
    expect(lines[2]).toContain("'=SUM(A1:A5)");
    expect(lines[2]).toContain("'+cmd");
    expect(lines[2]).toContain('"gpt-4.1,""special"""');

    expect(formatSafeCsvCell("  +cmd")).toBe("'  +cmd");
    expect(formatSafeCsvCell("-1+1")).toBe("'-1+1");
    expect(formatSafeCsvCell("@IMPORTXML")).toBe("'@IMPORTXML");
    expect(formatSafeCsvCell("\t=1")).toBe("'\t=1");
  });

  it("rejects empty model names and non-finite/negative numeric values", () => {
    const ledger = new UsageCostLedger();
    expect(() =>
      ledger.record({
        intent: "support-chat",
        provider: "openai",
        model: "   ",
        inputTokens: 10,
        outputTokens: 10,
        costMicroCents: 0,
        costSource: "estimated",
      }),
    ).toThrow(RangeError);
    expect(() =>
      ledger.record({
        intent: "support-chat",
        provider: "openai",
        model: "gpt-4.1-mini",
        inputTokens: -1,
        outputTokens: 10,
        costMicroCents: 0,
        costSource: "estimated",
      }),
    ).toThrow(RangeError);
  });
});
