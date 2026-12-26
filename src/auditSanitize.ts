/**
 * Strips BYOK credentials from routing decisions before they are written to
 * audit logs or other serializable telemetry.
 *
 * @packageDocumentation
 */
import { isSensitiveHeaderName } from "./secretRedact.js";
import type { CandidateModel, ModelProfile, RoutingDecision } from "./types.js";

function redactHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(headers)) {
    out[name] = isSensitiveHeaderName(name) ? "[REDACTED]" : value;
  }
  return out;
}

/** Returns a model profile copy with API keys and sensitive headers removed. */
export function sanitizeModelForAudit(model: ModelProfile): ModelProfile {
  const { apiKey: _apiKey, headers, ...rest } = model;
  void _apiKey;
  if (!headers) return rest;
  return { ...rest, headers: redactHeaders(headers) };
}

function sanitizeCandidate(candidate: CandidateModel): CandidateModel {
  return { ...candidate, model: sanitizeModelForAudit(candidate.model) };
}

/** Returns a routing decision safe to persist in an audit log. */
export function sanitizeDecisionForAudit(decision: RoutingDecision): RoutingDecision {
  return {
    ...decision,
    candidates: decision.candidates.map(sanitizeCandidate),
  };
}
