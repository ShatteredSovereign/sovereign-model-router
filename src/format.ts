/**
 * Human-readable formatters for CLI output and interactive help.
 *
 * @packageDocumentation
 */
import * as path from "node:path";
import { PACKAGE_NAME, PACKAGE_VERSION, REPO_URL } from "./constants.js";
import type {
  CheckUpdateResult,
  ConfigValidationResult,
  RoutingDecision,
  ScoreBreakdown,
} from "./types.js";

const HELP_LINES: readonly string[] = [
  `${PACKAGE_NAME} v${PACKAGE_VERSION}  (-h/--help, -v/--version)`,
  "",
  "BYOK LLM model router for OpenAI, Anthropic, xAI, and Gemini, with deterministic scoring and verify-then-escalate execution.",
  "",
  "Usage:",
  "  sovereign-model-router score [flags] [--json]",
  "  sovereign-model-router plan [--config <router.json>] [flags] [--json]",
  "  sovereign-model-router verify <router.json> [--json]",
  "  sovereign-model-router check-update [--changelog <file>] [--manifest <file>] [--apply] [--dry-run] [--json]",
  "  sovereign-model-router update [--dry-run] [--json]",
  "  sovereign-model-router whats-new [--all] [--peek] [--dismiss] [--state <file>] [--json]",
  "  sovereign-model-router policy <inspect|check|register-seat|grant-override|revoke-override> [--state <file>] [--json]",
  "  sovereign-model-router license <status|activate|deactivate> [--key <SOV1...>] [--file <file>] [--license-file <file>] [--stdin] [--public-key-file <file>] [--state <file>] [--json]",
  "  sovereign-model-router ui [--port <n>] [--no-open] [--state <file>] [--public-key-file <file>]",
  "  sovereign-model-router feedback [--bug|--feature] [--title ...] [--summary ...] [--logs ...] [--json]",
  "",
  "Signal flags (for score / plan):",
  "  --input <signals.json>  Load TaskSignals from a JSON file",
  "  --tokens <n>            Estimated input token count",
  "  --output-tokens <n>     Estimated output token count",
  "  --chars <n>             Raw input character count",
  "  --pages <n>             Document page count",
  "  --vision                Require vision/multimodal capability",
  "  --schema                Require strict JSON schema capability",
  "  --math                  Require math/accounting invariants",
  "  --reasoning             Require multi-step reasoning",
  "  --deterministic         Task is eligible for Tier 0 deterministic bypass",
  "  --local-only            Privacy filter: allow only loopback/private endpoints",
  "  --max-cost <usd>        Hard maximum estimated cost in USD",
  "  --max-latency <ms>      Hard maximum estimated latency in ms",
  "  --min-tier <0|1|2|3>    Minimum allowed tier",
  "  --max-tier <0|1|2|3>    Maximum allowed tier",
  "  --json                  Output machine-readable JSON",
];

/** Formats CLI help text, adding non-intrusive Star + Feedback links only on interactive TTY. */
export function formatHelp(interactive: boolean): string {
  const lines = [...HELP_LINES];
  if (interactive) {
    lines.push("", `Star on GitHub: ${REPO_URL}`, "Send feedback:  sovereign-model-router feedback --feature");
  }
  return `${lines.join("\n")}\n`;
}

/** Formats a deterministic complexity score breakdown for terminal output. */
export function formatScore(score: ScoreBreakdown): string {
  const lines = [
    `Complexity Score: ${score.totalScore}/100 (recommended tier: ${score.recommendedTier})`,
    `  Volume:      ${score.volumeScore}`,
    `  Multimodal:  ${score.multimodalScore}`,
    `  Invariants:  ${score.invariantScore}`,
    `  Reasoning:   ${score.reasoningScore}`,
    "Reasons:",
    ...score.reasons.map((r) => `  - ${r}`),
  ];
  return lines.join("\n") + "\n";
}

/** Formats a deterministic routing decision for terminal output. */
export function formatPlan(decision: RoutingDecision): string {
  const lines = [
    `Selected Tier: ${decision.selectedTier} (complexity ${decision.score.totalScore}/100)`,
    `Deterministic Bypass: ${decision.deterministicBypass ? "yes" : "no"}`,
    `Candidates (${decision.candidates.length}):`,
  ];
  for (const c of decision.candidates) {
    lines.push(
      `  - ${c.model.id} [tier ${c.model.tier}, ${c.model.local ? "local" : "cloud"}, $${c.estimatedCostUsd.toFixed(6)}, ${c.model.estimatedLatencyMs}ms]`,
    );
  }
  if (decision.filteredOut.length > 0) {
    lines.push(`Filtered Out (${decision.filteredOut.length}):`);
    for (const f of decision.filteredOut) {
      lines.push(`  - ${f.modelId} [tier ${f.tier}]: ${f.reasons.join("; ")}`);
    }
  }
  return lines.join("\n") + "\n";
}

/** Formats a router config validation result for terminal output. */
export function formatValidation(result: ConfigValidationResult): string {
  const lines = [`Config valid: ${result.valid ? "yes" : "no"}`];
  for (const err of result.errors) {
    lines.push(`  ERROR: ${err}`);
  }
  for (const warn of result.warnings) {
    lines.push(`  WARN:  ${warn}`);
  }
  return lines.join("\n") + "\n";
}

/** Formats a manual update check result for terminal output. */
export function formatCheckUpdate(result: CheckUpdateResult): string {
  return `${result.message}\n`;
}

const SIBLING_HINTS = new Map<string, string>([
  [".pdf", "Hint: for deterministic PDF text/table extraction, see sovereign-pdf-extract (https://github.com/ShatteredSovereign/sovereign-pdf-extract)."],
  [".docx", "Hint: for deterministic OOXML (.docx/.xlsx/.pptx) text extraction, see sovereign-ooxml-text-extract (https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract)."],
  [".xlsx", "Hint: for deterministic OOXML (.docx/.xlsx/.pptx) text extraction, see sovereign-ooxml-text-extract (https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract)."],
  [".pptx", "Hint: for deterministic OOXML (.docx/.xlsx/.pptx) text extraction, see sovereign-ooxml-text-extract (https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract)."],
]);

/**
 * Returns a neutral stderr hint when a user passes an unsupported document file
 * instead of a JSON config or task signal file.
 */
export function getCrossHintForPath(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  return SIBLING_HINTS.get(ext) ?? null;
}
