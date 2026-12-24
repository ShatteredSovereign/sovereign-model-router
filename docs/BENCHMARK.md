# Benchmark Report

Reproducible seeded benchmark for `sovereign-model-router` (seed `20261224`, Node `v24.24.0`).

Run locally:

```bash
npm run build && npm run benchmark
```

## 1. Deterministic Routing Throughput

| Metric | Result |
| --- | --- |
| `planRoute` iterations | 10,000 |
| Total elapsed time | 49.41 ms |
| Throughput | 202,392 routes/sec |
| Peak process RSS | 62.7 MB |

## 2. Verify-Then-Escalate Cost Simulation (1,000 Accounting Tasks)

Synthetic workload: 30% Tier 0 deterministic-eligible documents, 42% standard Tier 1 local extractions, 18% Tier 2 escalations on failed debit=credit verification, 10% Tier 3 frontier escalations on ambiguous multi-step cases.

| Metric | Result |
| --- | --- |
| Always-Frontier baseline cost | $22.2919 |
| Routed verify-then-escalate cost | $3.4930 |
| Estimated cost reduction | **84.3%** |
| Tasks escalated after verification failure | 293 |
| Simulation runtime | 29.74 ms |

### Winning Tier Distribution

| Tier | Tasks Completed |
| --- | --- |
| Tier 0 (Deterministic / No-LLM) | 311 |
| Tier 1 (Local GPU / Fast) | 396 |
| Tier 2 (Balanced Cloud) | 179 |
| Tier 3 (Frontier Reasoning) | 114 |
