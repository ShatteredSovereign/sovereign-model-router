# Contributing

Thank you for your interest in contributing to `sovereign-model-router`.

## Development Setup

```bash
npm ci
npm run verify
npm run smoke
npm run benchmark
```

## Pull Request Standards

All pull requests (including maintainer PRs) must pass the required CI matrix and the Sovereign Deterministic PR Gate with zero bypass actors:

- `npm run typecheck` (strict TypeScript with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`)
- `npm run lint` (zero warnings, function cyclomatic complexity <= 8, nesting depth <= 3)
- `npm run test:coverage` (>= 95% lines/statements/functions, >= 90% branches)
- `npm run build` and `npm run smoke`
- `sovereign-repo-guardrails` and `sovereign-repo-standard --strict`

Please include unit and regression tests for every behavior change or bug fix.
