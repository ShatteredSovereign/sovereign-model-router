import { execFile } from "node:child_process";
import * as path from "node:path";
import { promisify } from "node:util";
import {
  DEFAULT_REFERENCE_MODELS,
  planRoute,
  redactText,
  scoreTaskComplexity,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const binPath = path.resolve("dist/bin.js");

const { stdout: scoreOut } = await execFileAsync(process.execPath, [
  binPath,
  "score",
  "--tokens",
  "12000",
  "--schema",
  "--math",
  "--json",
]);
const score = JSON.parse(scoreOut);
if (score.recommendedTier !== 2) {
  throw new Error(`Unexpected CLI score tier: ${scoreOut}`);
}

const { stdout: planOut } = await execFileAsync(process.execPath, [
  binPath,
  "plan",
  "--tokens",
  "1500",
  "--local-only",
  "--json",
]);
const plan = JSON.parse(planOut);
if (!plan.candidates.every((c) => c.model.local === true)) {
  throw new Error(`localOnly leaked non-local candidate: ${planOut}`);
}

const direct = planRoute(DEFAULT_REFERENCE_MODELS, { inputChars: 200, deterministicEligible: true });
if (!direct.deterministicBypass || direct.selectedTier !== 0) {
  throw new Error(`Expected Tier 0 deterministic bypass: ${JSON.stringify(direct)}`);
}

const directScore = scoreTaskComplexity({ requiresVision: true, requiresMultiStepReasoning: true, estimatedInputTokens: 20000 });
if (directScore.recommendedTier !== 3) {
  throw new Error(`Expected Tier 3 recommendation: ${JSON.stringify(directScore)}`);
}

const redacted = redactText("OPENAI_API_KEY=sk-1234567890abcdef1234 /home/alice/secrets.json");
if (redacted.includes("sk-1234567890") || redacted.includes("alice")) {
  throw new Error(`Redaction failed: ${redacted}`);
}

console.log("smoke: ok");
