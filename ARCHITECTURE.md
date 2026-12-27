# Architecture

`sovereign-model-router` is organized as a strict acyclic module graph with zero runtime dependencies and zero implicit `process.env` reads in library code.

## Module Dependency Graph

```text
src/types.ts          (pure TypeScript contracts)
  <- src/constants.ts (named thresholds, hard bounds, endpoint maps)
    <- src/endpointLocal.ts   (loopback / RFC1918 endpoint checks)
    <- src/ipClassify.ts      (private / loopback / link-local / metadata IP ranges)
    <- src/secretRedact.ts    (API key and credential redaction)
    <- src/breakerValidation.ts (circuit-breaker config bounds)
    <- src/endpointValidation.ts (endpoint, TLS, and SSRF flag schema)
    <- src/validation.ts      (config schema, prototype-key guard, local-host check)
    <- src/signalValidation.ts (fail-closed TaskSignals JSON schema)
    <- src/inputGuards.ts     (NUL, encoded traversal, JSON depth, prompt bounds)
    <- src/jsonLoad.ts        (fail-closed JSON parse with depth limits)
    <- src/safeRead.ts        (bounded regular-file reads that refuse symlinks)
      <- src/scorer.ts        (deterministic complexity scorer & candidate planner)
      <- src/circuitBreaker.ts (in-memory per-model failure/cooldown Map)
      <- src/httpClient.ts    (bounded native fetch with AbortController & byte cap)
        <- src/ssrfGuard.ts    (fail-closed SSRF + TLS checks with DNS resolution)
        <- src/providerAuth.ts (BYOK key checks and auth headers)
        <- src/providerEndpoint.ts (URL, timeout, and SSRF resolution)
        <- src/openaiInvoke.ts / anthropicInvoke.ts / geminiInvoke.ts
          <- src/providers.ts    (Map-dispatched provider adapters)
            <- src/executor.ts  (verify-then-escalate harness & RoutingAuditLog)
              <- src/index.ts   (public library barrel)
              <- src/cliFiles.ts (bounded CLI config/signal file loading)
              <- src/cliHelp.ts (help/version trailing-arg checks, usage exit 2)
              <- src/changelogParse.ts / changelogDelta.ts / changelogFormat.ts (local What's New delta)
              <- src/whatsNewState.ts / whatsNewCli.ts (dismissible What's New state; vault paths refused)
              <- src/releaseCli.ts (check-update / update / whats-new dispatch)
              <- src/cli.ts     (subcommand dispatcher)
                <- src/bin.ts   (CLI executable entry point)
              <- src/support/licensing.ts / license-public-key.ts / entitlement-rules.ts (offline Ed25519 license verification)
              <- src/licenseCli.ts (license status / activate / deactivate)
              <- src/ui/* / uiCli.ts (loopback local UI bound to 127.0.0.1)
```

## Key Design Decisions

1. **Zero plain-object dynamic dispatch:** All adapter lookups, command handlers, sibling hints, and circuit breaker states use `Map` or `Set`, and `validation.ts` rejects prototype keys (`__proto__`, `constructor`, `prototype`, `toString`, `valueOf`, `hasOwnProperty`) in model ids and headers.
2. **BYOK first:** OpenAI, Anthropic, xAI, and Gemini adapters require an explicit `apiKey`. Custom OpenAI-compatible endpoints use `customBaseUrl`, optional headers, and per-model timeouts. Callers supply keys for every remote provider.
3. **Fail-closed SSRF and TLS:** Outbound adapter URLs must be `https:` unless `allowInsecureHttp` is explicitly set. Private, loopback, link-local, and metadata destinations are rejected unless `allowPrivateNetwork` is explicitly set for contracted self-hosted deployments. DNS resolution failures fail closed. Redirects are not followed.
4. **Secret redaction:** BYOK keys, bearer tokens, `x-api-key`, `x-goog-api-key`, and credential query parameters are scrubbed from `ProviderHttpError`, audit logs, and CLI diagnostics.
5. **Hard upper bounds against DoS and runaway escalation:** `maxAttempts` (hard ceiling 12), `maxRetriesPerModel` (hard ceiling 3), `maxResponseBytes` (streaming reader abort), `defaultTimeoutMs` (`AbortController`), and `MAX_CONFIG_MODELS` (256) are enforced deterministically.
6. **Pure library, explicit I/O at edges:** Library modules never touch `process.env` or standard streams; `src/bin.ts` injects `CliIo` into `runCli`.
7. **Offline licensing:** License keys are verified locally with Ed25519. The production public key is embedded; `--public-key-file` and `SOVEREIGN_LICENSE_PUBLIC_KEY` remain optional overrides. Activation persists a PII-free `license-activation.json` record. No background phone-home occurs.
8. **Loopback UI:** `smr ui` binds only to `127.0.0.1`, requires a per-session token, and enforces CSRF/Origin on mutating routes. API keys are stored locally and shown masked.
