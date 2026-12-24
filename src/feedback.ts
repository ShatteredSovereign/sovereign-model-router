/**
 * Pre-filled GitHub issue URL builder with secret and local-path redaction.
 *
 * @packageDocumentation
 */
import * as os from "node:os";
import { PACKAGE_VERSION, REPO_URL } from "./constants.js";
import type { FeedbackOptions } from "./types.js";

/** GitHub new-issue URL for sovereign-model-router. */
export const NEW_ISSUE_URL = `${REPO_URL}/issues/new`;

const REDACTION_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|refresh[_-]?token|token)\s*([=:])\s*([^\s'"`&;]+)/gi, "$1$2[REDACTED]"],
  [/\b(AWS_SECRET_ACCESS_KEY|AWS_ACCESS_KEY_ID|AWS_SESSION_TOKEN|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|XAI_API_KEY)\s*=\s*([^\s'"`&;]+)/gi, "$1=[REDACTED]"],
  [/(--(?:token|password|passwd|secret|api-key|auth|key))\s+([^\s'"`]+)/gi, "$1 [REDACTED]"],
  [/(--(?:token|password|passwd|secret|api-key|auth|key))=([^\s'"`]+)/gi, "$1=[REDACTED]"],
  [/([a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^\s/@]+)@/gi, "$1[REDACTED]:[REDACTED]@"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  [/\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[REDACTED_GH_TOKEN]"],
  [/\b(npm_[A-Za-z0-9]{20,})/g, "[REDACTED_NPM_TOKEN]"],
  [/\b(sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})/g, "[REDACTED_TOKEN]"],
  [/\/home\/[^/\s:'"`]+/g, "/home/[USER]"],
  [/\/Users\/[^/\s:'"`]+/g, "/Users/[USER]"],
  [/[A-Za-z]:\\Users\\[^\\\s:'"`]+/gi, "C:\\Users\\[USER]"],
];

/**
 * Redacts API keys, credentials, URL passwords, and local user home paths from diagnostic text.
 */
export function redactText(input: string): string {
  let out = input;
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function setRedacted(params: URLSearchParams, key: string, value: string | undefined): void {
  if (value) {
    params.set(key, redactText(value));
  }
}

/**
 * Builds a pre-filled GitHub issue URL matching .github/ISSUE_TEMPLATE/*.yml.
 */
export function buildFeedbackUrl(options: FeedbackOptions): string {
  const params = new URLSearchParams();
  const version = options.packageVersion ?? PACKAGE_VERSION;
  const isBug = options.type === "bug";

  params.set("template", isBug ? "bug_report.yml" : "feature_request.yml");
  setRedacted(params, "title", options.title);
  setRedacted(params, isBug ? "what-happened" : "proposal", options.summary);
  if (isBug) {
    setRedacted(params, "logs", options.logs);
    params.set("version", version);
    params.set("node", options.nodeVersion ?? process.version);
    params.set("os", options.platform ?? `${os.platform()} ${os.arch()}`);
  } else {
    params.set("version", version);
  }

  return `${NEW_ISSUE_URL}?${params.toString()}`;
}
