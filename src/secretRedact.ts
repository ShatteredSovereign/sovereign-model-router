/**
 * Secret redaction for API keys, bearer tokens, custom auth headers, and
 * credential-bearing URLs. Used by HTTP errors, audit logs, CLI failures, and
 * feedback URLs so BYOK material never appears in diagnostics.
 *
 * @packageDocumentation
 */

const REDACTION_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|refresh[_-]?token|token)\s*([=:])\s*([^\s'"`&;]+)/gi, "$1$2[REDACTED]"],
  [/\b(AWS_SECRET_ACCESS_KEY|AWS_ACCESS_KEY_ID|AWS_SESSION_TOKEN|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|XAI_API_KEY)\s*=\s*([^\s'"`&;]+)/gi, "$1=[REDACTED]"],
  [/(--(?:token|password|passwd|secret|api-key|auth|key))\s+([^\s'"`]+)/gi, "$1 [REDACTED]"],
  [/(--(?:token|password|passwd|secret|api-key|auth|key))=([^\s'"`]+)/gi, "$1=[REDACTED]"],
  [/([a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^\s/@]+)@/gi, "$1[REDACTED]:[REDACTED]@"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  [/\b((?:x-api-key|x-goog-api-key|api-key|authorization)\s*[:=]\s*)([^\s'"`&;]+)/gi, "$1[REDACTED]"],
  [/([?&](?:api[_-]?key|key|token|access_token|auth|password)=)([^&\s]+)/gi, "$1[REDACTED]"],
  [/\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[REDACTED_GH_TOKEN]"],
  [/\b(npm_[A-Za-z0-9]{20,})/g, "[REDACTED_NPM_TOKEN]"],
  [/\b(sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})/g, "[REDACTED_TOKEN]"],
  [/\/home\/[^/\s:'"`]+/g, "/home/[USER]"],
  [/\/Users\/[^/\s:'"`]+/g, "/Users/[USER]"],
  [/[A-Za-z]:\\Users\\[^\\\s:'"`]+/gi, "C:\\Users\\[USER]"],
];

const SENSITIVE_HEADER_NAMES: ReadonlySet<string> = new Set<string>([
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "api-key",
  "api_key",
  "proxy-authorization",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redactKnownSecrets(input: string, secrets: readonly string[]): string {
  let out = input;
  for (const secret of secrets) {
    if (secret.length < 8) continue;
    out = out.replace(new RegExp(escapeRegExp(secret), "g"), "[REDACTED]");
  }
  return out;
}

/**
 * Redacts API keys, credentials, URL passwords, and local user home paths from diagnostic text.
 * Optional `secrets` values are stripped even when they appear without a label.
 */
export function redactText(input: string, secrets: readonly string[] = []): string {
  let out = input;
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return redactKnownSecrets(out, secrets);
}

/** Collects header values that must never appear in errors or logs. */
export function collectHeaderSecrets(headers: Readonly<Record<string, string>>): string[] {
  const secrets: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (!SENSITIVE_HEADER_NAMES.has(name.toLowerCase())) continue;
    const trimmed = value.replace(/^(Bearer|Basic)\s+/i, "").trim();
    if (trimmed.length >= 8) secrets.push(trimmed);
    if (value.length >= 8) secrets.push(value);
  }
  return secrets;
}

/** True when a header name is treated as credential-bearing. */
export function isSensitiveHeaderName(name: string): boolean {
  const lower = name.toLowerCase();
  if (SENSITIVE_HEADER_NAMES.has(lower)) return true;
  return /(?:api[-_]?key|auth|token|secret|password)/i.test(lower);
}
