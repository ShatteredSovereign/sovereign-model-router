/**
 * Pre-filled GitHub issue URL builder with secret and local-path redaction.
 *
 * @packageDocumentation
 */
import * as os from "node:os";
import { PACKAGE_VERSION, REPO_URL } from "./constants.js";
import { redactText } from "./secretRedact.js";
import type { FeedbackOptions } from "./types.js";

/** GitHub new-issue URL for sovereign-model-router. */
export const NEW_ISSUE_URL = `${REPO_URL}/issues/new`;

export { redactText } from "./secretRedact.js";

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
