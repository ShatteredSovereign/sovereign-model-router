# Security Policy

## Supported Versions

Security fixes are provided for the latest `0.x` release on the `main` branch.

## Reporting a Vulnerability

Please report security vulnerabilities privately using GitHub Private Vulnerability Reporting:

https://github.com/ShatteredSovereign/sovereign-model-router/security/advisories/new

Do not open a public GitHub issue for security bugs.

## Security Guarantees and Scope

- **Zero runtime dependencies:** No third-party npm packages at runtime.
- **No implicit credential discovery:** Library functions never read `process.env`. API keys must be passed explicitly on `ModelProfile`.
- **BYOK key handling:** OpenAI, Anthropic, xAI, Gemini, and custom adapters fail closed when a required key is missing or rejected (HTTP 401/403). Gemini keys are sent as `x-goog-api-key` and never placed in the request URL.
- **API key redaction:** Bearer tokens, `x-api-key`, `x-goog-api-key`, `api_key` query parameters, and custom auth header values are redacted from thrown errors, serialized audit logs, CLI stderr, and feedback URLs.
- **Bounded network I/O:** Every built-in adapter uses `AbortController` timeouts and a streaming byte ceiling (`maxResponseBytes`) to prevent stalled sockets or oversized response OOMs. Redirects are not followed.
- **TLS and SSRF guard:** Adapter endpoints must use HTTPS unless `allowInsecureHttp: true` is set. Private, loopback, link-local, and metadata destinations are blocked unless `allowPrivateNetwork: true` is set for contracted self-hosted deployments. Non-HTTP(S) schemes are always rejected.
- **Privacy filter:** When `signals.localOnly === true`, non-local profiles and non-loopback/non-private endpoints are excluded before any network call is attempted.
- **Hostile input fail-closed:** Config, signal, and policy JSON with NUL bytes, malformed syntax, or nesting deeper than 32 levels is rejected. CLI paths refuse encoded traversal (`%2e%2e`, `%2f`, `%5c`) and mixed-separator `..` segments, while explicit user-provided relative paths such as `../router.json` remain valid. Oversized or NUL-bearing prompts fail before any provider call. Unknown provider kinds never fall back to another adapter.
- **Redacted feedback URLs:** `sovereign-model-router feedback` redacts common API keys, bearer tokens, URL credentials, and local user home paths before printing a pre-filled issue URL and never sends network requests automatically.
- **Offline license verification:** `license status` / `license activate` / `license deactivate` verify Ed25519 `SOV1` signatures locally against the embedded production public key, with optional `--public-key-file` or `SOVEREIGN_LICENSE_PUBLIC_KEY` overrides. The tool never phones home. Entitlements returned to callers omit account email, license id, and notes. Activation state is stored in a local PII-free `license-activation.json` file.
- **Loopback UI hardening:** `smr ui` binds strictly to `127.0.0.1`, issues a random per-session token, enforces CSRF and Origin/Referer on mutating endpoints, and exposes `/api/shutdown`. API keys are masked in UI responses and are not written to logs.
