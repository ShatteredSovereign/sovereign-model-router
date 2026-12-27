/**
 * Load a local CHANGELOG.md or user-specified release manifest. Zero network calls.
 *
 * @packageDocumentation
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseJsonFailClosed } from "./jsonLoad.js";
import { readBoundedRegularFile } from "./safeRead.js";

const MAX_CHANGELOG_BYTES = 1_048_576;
const MAX_ROOT_WALK = 6;

/** Loaded changelog markdown or GitHub-style release array. */
export type ChangelogSource = string | readonly unknown[];

/**
 * Read CHANGELOG.md from the running package root, then the working directory.
 * Returns `null` when no readable changelog is found. Never throws.
 */
export function readLocalChangelogMarkdown(
  scriptPath: string | undefined,
  cwd: string,
): string | null {
  for (const root of candidateChangelogRoots(scriptPath, cwd)) {
    const text = readChangelogFile(path.join(root, "CHANGELOG.md"));
    if (text !== null) return text;
  }
  return null;
}

/** Load a user-specified changelog markdown file or JSON release manifest. */
export async function loadUserChangelogSource(filePath: string): Promise<ChangelogSource> {
  const raw = await readBoundedRegularFile(filePath, MAX_CHANGELOG_BYTES);
  if (looksLikeJson(filePath, raw)) return asReleaseArray(parseJsonFailClosed(raw, "Release manifest"));
  return raw;
}

function looksLikeJson(filePath: string, raw: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".json")) return true;
  const trimmed = raw.trim();
  return trimmed.startsWith("[") || trimmed.startsWith("{");
}

function asReleaseArray(parsed: unknown): readonly unknown[] {
  if (Array.isArray(parsed)) return parsed;
  const releases = releasesField(parsed);
  if (releases !== null) return releases;
  throw new Error("Release manifest must be a JSON array or an object with a releases array.");
}

function releasesField(parsed: unknown): readonly unknown[] | null {
  if (typeof parsed !== "object" || parsed === null) return null;
  const releases = (parsed as { releases?: unknown }).releases;
  return Array.isArray(releases) ? releases : null;
}

function candidateChangelogRoots(scriptPath: string | undefined, cwd: string): string[] {
  const roots: string[] = [];
  const packageRoot = findPackageRoot(scriptPath);
  if (packageRoot !== null) roots.push(packageRoot);
  if (cwd.trim() !== "" && !roots.includes(path.resolve(cwd))) roots.push(path.resolve(cwd));
  return roots;
}

function findPackageRoot(scriptPath: string | undefined): string | null {
  if (scriptPath === undefined || scriptPath.trim() === "") return null;
  let dir = path.dirname(path.resolve(scriptPath));
  for (let i = 0; i < MAX_ROOT_WALK; i += 1) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function readChangelogFile(changelogAbs: string): string | null {
  try {
    const stat = fs.statSync(changelogAbs);
    if (!stat.isFile() || stat.size > MAX_CHANGELOG_BYTES) return null;
    return fs.readFileSync(changelogAbs, "utf8");
  } catch {
    // intentional-fallback: a missing changelog simply omits release notes.
    return null;
  }
}
