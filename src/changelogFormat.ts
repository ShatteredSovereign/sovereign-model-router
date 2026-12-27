/**
 * Format a changelog delta as a concise What's New report.
 *
 * @packageDocumentation
 */
import type { ChangelogDelta } from "./changelogDelta.js";
import { changelogDeltaHasNotes } from "./changelogDelta.js";
import { normalizeVersion } from "./changelogParse.js";

/** Output formats supported by {@link formatChangelogDelta}. */
export type ChangelogDeltaFormat = "text" | "markdown" | "json";

/** Options for {@link formatChangelogDelta}. */
export interface FormatChangelogDeltaOptions {
  readonly format?: ChangelogDeltaFormat;
}

const GROUP_TITLES = [
  ["features", "Features"],
  ["bugFixes", "Bug fixes"],
  ["taxLawUpdates", "Tax-law updates"],
  ["changed", "Changed"],
] as const;

/**
 * Render a What's New report for `delta`. Unknown formats fall back to text.
 * Never throws.
 */
export function formatChangelogDelta(
  delta: unknown,
  options: FormatChangelogDeltaOptions = {},
): string {
  const safe = asDelta(delta);
  const format = options.format ?? "text";
  if (format === "json") return `${JSON.stringify(safe, null, 2)}\n`;
  if (format === "markdown") return renderMarkdown(safe);
  return renderText(safe);
}

function asDelta(delta: unknown): ChangelogDelta {
  if (typeof delta !== "object" || delta === null) return emptySafeDelta();
  const record = delta as Record<string, unknown>;
  return {
    fromVersion: typeof record.fromVersion === "string" ? record.fromVersion : "",
    toVersion: typeof record.toVersion === "string" ? record.toVersion : "",
    releases: Array.isArray(record.releases) ? (record.releases as ChangelogDelta["releases"]) : [],
    features: stringList(record.features),
    bugFixes: stringList(record.bugFixes),
    taxLawUpdates: stringList(record.taxLawUpdates),
    changed: stringList(record.changed),
  };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function emptySafeDelta(): ChangelogDelta {
  return {
    fromVersion: "",
    toVersion: "",
    releases: [],
    features: [],
    bugFixes: [],
    taxLawUpdates: [],
    changed: [],
  };
}

function renderText(delta: ChangelogDelta): string {
  const lines = [`What's New (${displayVersion(delta.fromVersion)} -> ${displayVersion(delta.toVersion)})`, ""];
  if (!changelogDeltaHasNotes(delta)) {
    lines.push("No documented changes in this range.");
    return `${lines.join("\n")}\n`;
  }
  appendTextGroups(lines, delta);
  return `${lines.join("\n")}\n`;
}

function renderMarkdown(delta: ChangelogDelta): string {
  const lines = [
    `## What's New (${displayVersion(delta.fromVersion)} -> ${displayVersion(delta.toVersion)})`,
    "",
  ];
  if (!changelogDeltaHasNotes(delta)) {
    lines.push("No documented changes in this range.");
    return `${lines.join("\n")}\n`;
  }
  appendMarkdownGroups(lines, delta);
  return `${lines.join("\n")}\n`;
}

function appendTextGroups(lines: string[], delta: ChangelogDelta): void {
  for (const [key, title] of GROUP_TITLES) {
    const items = delta[key];
    if (items.length === 0) continue;
    lines.push(title);
    for (const item of items) lines.push(`- ${item}`);
    lines.push("");
  }
  if (lines[lines.length - 1] === "") lines.pop();
}

function appendMarkdownGroups(lines: string[], delta: ChangelogDelta): void {
  for (const [key, title] of GROUP_TITLES) {
    const items = delta[key];
    if (items.length === 0) continue;
    lines.push(`### ${title}`);
    lines.push("");
    for (const item of items) lines.push(`- ${item}`);
    lines.push("");
  }
  if (lines[lines.length - 1] === "") lines.pop();
}

function displayVersion(raw: string): string {
  const normalized = normalizeVersion(raw);
  return normalized === null ? raw : `v${normalized}`;
}
