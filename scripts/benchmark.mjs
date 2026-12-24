import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  DEFAULT_REFERENCE_MODELS,
  estimateRequestCostUsd,
  planRoute,
  routeAndExecute,
} from "../dist/index.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(20261224);

// 1. Throughput benchmark: 10,000 deterministic planRoute calls
const planIterations = 10_000;
const planStart = performance.now();
for (let i = 0; i < planIterations; i += 1) {
  planRoute(DEFAULT_REFERENCE_MODELS, {
    estimatedInputTokens: Math.floor(rng() * 60_000),
    pageCount: Math.floor(rng() * 30),
    requiresVision: rng() < 0.25,
    requiresStrictSchema: rng() < 0.6,
    requiresMathInvariants: rng() < 0.4,
    localOnly: rng() < 0.2,
    deterministicEligible: rng() < 0.3,
  });
}
const planElapsedMs = performance.now() - planStart;
const plansPerSec = Math.round((planIterations / planElapsedMs) * 1000);

// 2. Verify-then-escalate cost-savings simulation (1,000 synthetic accounting/extraction tasks)
const simTasks = 1_000;
const frontierModel = DEFAULT_REFERENCE_MODELS[4];
let alwaysFrontierUsd = 0;
let routedUsd = 0;
let tier0Count = 0;
let tier1Count = 0;
let tier2Count = 0;
let tier3Count = 0;
let escalatedCount = 0;

const simAdapters = new Map([
  [
    "ollama",
    {
      kind: "ollama",
      async invoke(model, req) {
        const fail = req.prompt.includes("hard-case") || req.prompt.includes("ambiguous");
        return {
          content: fail ? '{"balanced":false}' : '{"balanced":true}',
          modelId: model.id,
          provider: model.provider,
          inputTokens: req.signals.estimatedInputTokens ?? 1000,
          outputTokens: 300,
          latencyMs: 12,
        };
      },
    },
  ],
  [
    "openai-compatible",
    {
      kind: "openai-compatible",
      async invoke(model, req) {
        const fail = req.prompt.includes("ambiguous") || (model.tier === 1 && req.prompt.includes("hard-case"));
        return {
          content: fail ? '{"balanced":false}' : '{"balanced":true}',
          modelId: model.id,
          provider: model.provider,
          inputTokens: req.signals.estimatedInputTokens ?? 1000,
          outputTokens: 300,
          latencyMs: 25,
        };
      },
    },
  ],
  [
    "xai",
    {
      kind: "xai",
      async invoke(model, req) {
        return {
          content: '{"balanced":true}',
          modelId: model.id,
          provider: model.provider,
          inputTokens: req.signals.estimatedInputTokens ?? 1000,
          outputTokens: 300,
          latencyMs: 45,
        };
      },
    },
  ],
]);

const simStart = performance.now();
for (let i = 0; i < simTasks; i += 1) {
  const r = rng();
  const inputTokens = 1_500 + Math.floor(rng() * 8_500);
  const deterministicEligible = r < 0.30;
  const hardCase = r >= 0.72 && r < 0.90;
  const ambiguous = r >= 0.90;
  const signals = {
    estimatedInputTokens: inputTokens,
    estimatedOutputTokens: 300,
    deterministicEligible,
    requiresStrictSchema: true,
    ...(ambiguous ? { requiresMultiStepReasoning: true } : {}),
  };
  alwaysFrontierUsd += estimateRequestCostUsd(frontierModel, signals);

  const res = await routeAndExecute(
    { models: DEFAULT_REFERENCE_MODELS, adapters: simAdapters, maxRetriesPerModel: 0 },
    {
      prompt: ambiguous ? "ambiguous-ledger" : hardCase ? "hard-case-ledger" : "standard-ledger",
      signals,
    },
    {
      deterministicHandler: () => '{"balanced":true}',
      verifier(resp) {
        const parsed = JSON.parse(resp.content);
        return parsed.balanced === true ? { ok: true } : { ok: false, reason: "debit != credit" };
      },
    },
  );
  routedUsd += res.auditLog.totalEstimatedCostUsd;
  if (res.auditLog.attempts.length > 1) escalatedCount += 1;
  const winner = res.auditLog.attempts.find((a) => a.outcome === "success");
  if (winner?.tier === 0) tier0Count += 1;
  else if (winner?.tier === 1) tier1Count += 1;
  else if (winner?.tier === 2) tier2Count += 1;
  else if (winner?.tier === 3) tier3Count += 1;
}
const simElapsedMs = performance.now() - simStart;
const savingsPct = Number((((alwaysFrontierUsd - routedUsd) / alwaysFrontierUsd) * 100).toFixed(1));
const peakRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));

const summary = {
  seed: 20261224,
  nodeVersion: process.version,
  planIterations,
  planElapsedMs: Number(planElapsedMs.toFixed(2)),
  plansPerSec,
  simTasks,
  simElapsedMs: Number(simElapsedMs.toFixed(2)),
  alwaysFrontierUsd: Number(alwaysFrontierUsd.toFixed(4)),
  routedUsd: Number(routedUsd.toFixed(4)),
  savingsPct,
  escalatedCount,
  tierDistribution: { tier0: tier0Count, tier1: tier1Count, tier2: tier2Count, tier3: tier3Count },
  peakRssMb,
};

console.log(JSON.stringify(summary, null, 2));

if (process.argv.includes("--write")) {
  const md = [
    "# Benchmark Report",
    "",
    "Reproducible seeded benchmark for `sovereign-model-router` (seed `" + summary.seed + "`, Node `" + summary.nodeVersion + "`).",
    "",
    "Run locally:",
    "",
    "```bash",
    "npm run build && npm run benchmark",
    "```",
    "",
    "## 1. Deterministic Routing Throughput",
    "",
    "| Metric | Result |",
    "| --- | --- |",
    "| `planRoute` iterations | " + summary.planIterations.toLocaleString() + " |",
    "| Total elapsed time | " + summary.planElapsedMs + " ms |",
    "| Throughput | " + summary.plansPerSec.toLocaleString() + " routes/sec |",
    "| Peak process RSS | " + summary.peakRssMb + " MB |",
    "",
    "## 2. Verify-Then-Escalate Cost Simulation (" + summary.simTasks.toLocaleString() + " Accounting Tasks)",
    "",
    "Synthetic workload: 30% Tier 0 deterministic-eligible documents, 42% standard Tier 1 local extractions, 18% Tier 2 escalations on failed debit=credit verification, 10% Tier 3 frontier escalations on ambiguous multi-step cases.",
    "",
    "| Metric | Result |",
    "| --- | --- |",
    "| Always-Frontier baseline cost | $" + summary.alwaysFrontierUsd.toFixed(4) + " |",
    "| Routed verify-then-escalate cost | $" + summary.routedUsd.toFixed(4) + " |",
    "| Estimated cost reduction | **" + summary.savingsPct + "%** |",
    "| Tasks escalated after verification failure | " + summary.escalatedCount + " |",
    "| Simulation runtime | " + summary.simElapsedMs + " ms |",
    "",
    "### Winning Tier Distribution",
    "",
    "| Tier | Tasks Completed |",
    "| --- | --- |",
    "| Tier 0 (Deterministic / No-LLM) | " + summary.tierDistribution.tier0 + " |",
    "| Tier 1 (Local GPU / Fast) | " + summary.tierDistribution.tier1 + " |",
    "| Tier 2 (Balanced Cloud) | " + summary.tierDistribution.tier2 + " |",
    "| Tier 3 (Frontier Reasoning) | " + summary.tierDistribution.tier3 + " |",
    "",
  ].join("\n");
  await fs.writeFile(path.resolve("docs/BENCHMARK.md"), md, "utf8");
}
