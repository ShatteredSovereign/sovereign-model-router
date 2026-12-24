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
- **Bounded network I/O:** Every built-in adapter uses `AbortController` timeouts and a streaming byte ceiling (`maxResponseBytes`) to prevent stalled sockets or oversized response OOMs.
- **Local-only privacy filter:** When `signals.localOnly === true`, non-local profiles and non-loopback/non-private endpoints are excluded before any network call is attempted.
- **Redacted feedback URLs:** `sovereign-model-router feedback` redacts common API keys, bearer tokens, URL credentials, and local user home paths before printing a pre-filled issue URL and never sends network requests automatically.
