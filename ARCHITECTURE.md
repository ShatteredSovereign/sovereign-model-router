# Architecture

`sovereign-model-router` is organized as a strict acyclic module graph with zero runtime dependencies and zero implicit `process.env` reads in library code.

## Module Dependency Graph

```text
src/types.ts          (pure TypeScript contracts)
  <- src/constants.ts (named thresholds, hard bounds, endpoint maps)
    <- src/endpointLocal.ts   (loopback / RFC1918 endpoint checks)
    <- src/breakerValidation.ts (circuit-breaker config bounds)
    <- src/validation.ts      (config schema, prototype-key guard, local-host check)
    <- src/signalValidation.ts (fail-closed TaskSignals JSON schema)
    <- src/safeRead.ts        (bounded regular-file reads that refuse symlinks)
      <- src/scorer.ts        (deterministic complexity scorer & candidate planner)
      <- src/circuitBreaker.ts (in-memory per-model failure/cooldown Map)
      <- src/httpClient.ts    (bounded native fetch with AbortController & byte cap)
        <- src/providers.ts    (Map-dispatched provider adapters)
          <- src/executor.ts  (verify-then-escalate harness & RoutingAuditLog)
            <- src/index.ts   (public library barrel)
            <- src/cliFiles.ts (bounded CLI config/signal file loading)
            <- src/cli.ts     (subcommand dispatcher)
              <- src/bin.ts   (CLI executable entry point)
```

## Key Design Decisions

1. **Zero plain-object dynamic dispatch:** All adapter lookups, command handlers, sibling hints, and circuit breaker states use `Map` or `Set`, and `validation.ts` rejects prototype keys (`__proto__`, `constructor`, `prototype`, `toString`, `valueOf`, `hasOwnProperty`) in model ids and headers.
2. **Defense-in-depth for `localOnly`:** A profile marked `local: true` is still filtered out under `localOnly: true` if its explicit or default endpoint is not a loopback (`localhost`, `127.0.0.1`, `::1`) or RFC1918 private IPv4 URL.
3. **Hard upper bounds against DoS and runaway escalation:** `maxAttempts` (hard ceiling 12), `maxRetriesPerModel` (hard ceiling 3), `maxResponseBytes` (streaming reader abort), `defaultTimeoutMs` (`AbortController`), and `MAX_CONFIG_MODELS` (256) are enforced deterministically.
4. **Pure library, explicit I/O at edges:** Library modules never touch `process.env` or standard streams; `src/bin.ts` injects `CliIo` into `runCli`.
