/**
 * Parse GitHub Release objects into changelog records. Never fetches the network.
 *
 * @packageDocumentation
 */
import { normalizeVersion, parseChangelogMarkdown } from "./changelogParse.js";
import type { ChangelogRelease } from "./changelogParse.js";

/** Minimal GitHub Release object used by CLI update checks. */
export interface GitHubReleaseLike {
  readonly tag_name: string;
  readonly body: string | null;
  readonly published_at?: string | null;
}

const ISO_DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;

/**
 * Parse an array of GitHub Release objects through the same changelog mapper.
 * Invalid entries are skipped. Never throws.
 */
export function parseGitHubReleases(input: unknown): ChangelogRelease[] {
  if (!Array.isArray(input)) return [];
  const out: ChangelogRelease[] = [];
  const seen = new Set<string>();
  for (const item of input) appendGitHubRelease(out, seen, item);
  return out;
}

function appendGitHubRelease(out: ChangelogRelease[], seen: Set<string>, item: unknown): void {
  for (const release of releasesFromGitHubItem(item)) {
    if (seen.has(release.version)) continue;
    seen.add(release.version);
    out.push(release);
  }
}

function releasesFromGitHubItem(item: unknown): ChangelogRelease[] {
  const release = readGitHubRelease(item);
  if (release === null) return [];
  const body = typeof release.body === "string" ? release.body : "";
  const parsed = parseChangelogMarkdown(body);
  if (parsed.length > 0) return stampReleaseDates(parsed, release);
  return synthesizeReleaseFromBody(release, body);
}

function readGitHubRelease(item: unknown): GitHubReleaseLike | null {
  const record = asRecord(item);
  if (record === null) return null;
  const tag = stringField(record, "tag_name");
  if (tag === null || tag.trim() === "") return null;
  return buildGitHubRelease(tag, record);
}

function asRecord(item: unknown): Record<string, unknown> | null {
  if (typeof item !== "object" || item === null) return null;
  return item as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function buildGitHubRelease(tag: string, record: Record<string, unknown>): GitHubReleaseLike {
  const published = stringField(record, "published_at");
  return {
    tag_name: tag,
    body: stringField(record, "body"),
    ...(published !== null ? { published_at: published } : {}),
  };
}

function synthesizeReleaseFromBody(release: GitHubReleaseLike, body: string): ChangelogRelease[] {
  const version = normalizeVersion(release.tag_name);
  if (version === null) return [];
  const date = dateFromPublished(release.published_at) ?? "1970-01-01";
  return parseChangelogMarkdown(`## [${version}] - ${date}\n${body}`);
}

function stampReleaseDates(
  parsed: readonly ChangelogRelease[],
  release: GitHubReleaseLike,
): ChangelogRelease[] {
  const fallback = dateFromPublished(release.published_at);
  return parsed.map((entry) => (entry.date !== null || fallback === null ? entry : { ...entry, date: fallback }));
}

function dateFromPublished(publishedAt: string | null | undefined): string | null {
  if (typeof publishedAt !== "string") return null;
  return ISO_DATE_PREFIX.exec(publishedAt)?.[1] ?? null;
}
