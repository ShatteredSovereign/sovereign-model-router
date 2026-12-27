import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import {
  compareAgainstChangelog,
  compareSemver,
  computeChangelogDelta,
  formatChangelogDelta,
  loadUserChangelogSource,
  markVersionSeen,
  parseChangelogMarkdown,
  parseGitHubReleases,
  readLastSeenVersion,
  readLocalChangelogMarkdown,
  resolveWhatsNewStatePath,
  shouldShowWhatsNew,
  whatsNewStatePathProblem,
} from "../src/index.js";
import type { CliIo } from "../src/index.js";

const SAMPLE = `# Changelog

## [Unreleased]

### Features
- Future work

## [0.3.2] - 2026-03-02

### Features
- Export helper

### Bug fixes
- Crash on empty input

## [0.3.0] - 2026-02-01

### Features
- Batch mode

### Tax-law updates
- 2026 standard deduction tables

## [0.2.0] - 2026-01-15

### Tax-law updates
- Updated filing deadline note

### Bug fixes
- Off-by-one in parser

## [0.1.0] - 2026-01-01

### Changed
- Initial public API
`;

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smr-whats-new-"));
  tmpDirs.push(dir);
  return dir;
}

function makeIo(extra: Partial<CliIo> = {}, injectSample = true): { io: CliIo; readonly stdout: string; readonly stderr: string } {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (t: string) => { out += t; },
      stderr: (t: string) => { err += t; },
      isTty: false,
      isCi: true,
      ...(injectSample ? { changelogMarkdown: SAMPLE } : {}),
      ...extra,
    },
    get stdout() { return out; },
    get stderr() { return err; },
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("changelog parser and semver delta", () => {
  it("parses Features, Bug fixes, and Tax-law updates into the standard groups", () => {
    const releases = parseChangelogMarkdown(SAMPLE);
    expect(releases.map((r) => r.version)).toEqual(["unreleased", "0.3.2", "0.3.0", "0.2.0", "0.1.0"]);
    expect(releases.find((r) => r.version === "0.3.0")?.features).toEqual(["Batch mode"]);
    expect(releases.find((r) => r.version === "0.3.0")?.taxLawUpdates).toEqual(["2026 standard deduction tables"]);
    expect(releases.find((r) => r.version === "0.2.0")?.bugFixes).toEqual(["Off-by-one in parser"]);
  });

  it("aggregates every skipped release strictly after fromVersion through toVersion", () => {
    const delta = computeChangelogDelta(SAMPLE, "0.1.0", "0.3.2");
    expect(delta.releases.map((r) => r.version)).toEqual(["0.3.2", "0.3.0", "0.2.0"]);
    expect(delta.features).toEqual(["Export helper", "Batch mode"]);
    expect(delta.bugFixes).toEqual(["Crash on empty input", "Off-by-one in parser"]);
    expect(delta.taxLawUpdates).toEqual(["2026 standard deduction tables", "Updated filing deadline note"]);
  });

  it("treats v prefixes as equivalent and sorts with semver, not string order", () => {
    const markdown = `## [0.10.0] - 2026-04-01\n### Features\n- Ten\n\n## [0.9.0] - 2026-03-01\n### Features\n- Nine\n\n## [0.2.0] - 2026-01-01\n### Features\n- Two\n`;
    const delta = computeChangelogDelta(markdown, "v0.2.0", "v0.10.0");
    expect(delta.releases.map((r) => r.version)).toEqual(["0.10.0", "0.9.0"]);
    expect(delta.features).toEqual(["Ten", "Nine"]);
  });

  it("classifies unsectioned bullets and accepts Added/Fixed aliases", () => {
    const markdown = "## [0.2.0] - 2026-01-01\n- Added search\n- Fixed crash\n- Tax-Law table refresh\n- Tightened defaults\n";
    const delta = computeChangelogDelta(markdown, "0.1.0", "0.2.0");
    expect(delta.features).toEqual(["Added search"]);
    expect(delta.bugFixes).toEqual(["Fixed crash"]);
    expect(delta.taxLawUpdates).toEqual(["Tax-Law table refresh"]);
    expect(delta.changed).toEqual(["Tightened defaults"]);
    const aliased = parseChangelogMarkdown("## [0.2.0] - 2026-01-01\n### Added\n- Alias feature\n### Fixed\n- Alias fix\n");
    expect(aliased[0]?.features).toEqual(["Alias feature"]);
    expect(aliased[0]?.bugFixes).toEqual(["Alias fix"]);
  });

  it.each(["", "   ", "not a changelog", "## nope\n- item", null, 12, { bad: true }])(
    "returns an empty fail-safe parse for malformed changelog %j",
    (input) => {
      expect(parseChangelogMarkdown(input)).toEqual([]);
      expect(computeChangelogDelta(input, "0.1.0", "0.2.0").releases).toEqual([]);
    },
  );

  it("returns an empty delta for malformed versions without throwing", () => {
    expect(computeChangelogDelta(SAMPLE, "nope", "0.3.2").features).toEqual([]);
    expect(computeChangelogDelta(SAMPLE, "0.1.0", "").releases).toEqual([]);
    expect(() => computeChangelogDelta(undefined, undefined, undefined)).not.toThrow();
  });
});

describe("GitHub Release body parsing", () => {
  it("parses release bodies and synthesizes versions from tags", () => {
    const releases = parseGitHubReleases([
      { tag_name: "v0.3.2", body: "## [0.3.2] - 2026-03-02\n\n### Bug fixes\n- Crash on empty input\n", published_at: "2026-03-02T12:00:00Z" },
    ]);
    expect(releases[0]?.bugFixes).toEqual(["Crash on empty input"]);
    const delta = computeChangelogDelta(
      [
        { tag_name: "v0.2.0", body: "### Features\n- From GitHub\n", published_at: "2026-01-15T00:00:00Z" },
        { tag_name: "v0.3.0", body: "### Tax-law updates\n- Bracket update\n", published_at: "2026-02-01T00:00:00Z" },
        { tag_name: "not-a-version", body: "### Features\n- Ignored\n" },
        { nope: true },
        null,
      ],
      "0.1.0",
      "0.3.0",
    );
    expect(delta.features).toEqual(["From GitHub"]);
    expect(delta.taxLawUpdates).toEqual(["Bracket update"]);
  });

  it("skips invalid GitHub payloads without throwing", () => {
    expect(parseGitHubReleases(null)).toEqual([]);
    expect(parseGitHubReleases({ tag_name: "v1.0.0" })).toEqual([]);
  });
});

describe("formatChangelogDelta", () => {
  const delta = computeChangelogDelta(SAMPLE, "0.1.0", "0.3.2");

  it("renders grouped Features, Bug fixes, and Tax-law updates", () => {
    const text = formatChangelogDelta(delta, { format: "text" });
    expect(text).toContain("What's New (v0.1.0 -> v0.3.2)");
    expect(text).toContain("Features");
    expect(text).toContain("Bug fixes");
    expect(text).toContain("Tax-law updates");
    expect(text).toContain("- Export helper");
    expect(formatChangelogDelta(delta, { format: "markdown" })).toContain("## What's New");
    expect(JSON.parse(formatChangelogDelta(delta, { format: "json" })).features).toContain("Batch mode");
    expect(formatChangelogDelta(null)).toContain("What's New");
  });
});

describe("first-launch What's New state", () => {
  it("shows notes on first launch, then hides them after markVersionSeen", async () => {
    const statePath = path.join(makeTmpDir(), "whats-new.json");
    expect(await readLastSeenVersion(statePath)).toBeNull();
    expect(await shouldShowWhatsNew(statePath, "0.3.2")).toBe(true);
    expect(await markVersionSeen(statePath, "v0.3.2")).toBe(true);
    expect(await readLastSeenVersion(statePath)).toBe("0.3.2");
    expect(await shouldShowWhatsNew(statePath, "0.3.2")).toBe(false);
    expect(await shouldShowWhatsNew(statePath, "0.4.0")).toBe(true);
  });

  it("treats malformed state as unseen and refuses vault and secret paths", async () => {
    const dir = makeTmpDir();
    const bad = path.join(dir, "whats-new.json");
    fs.writeFileSync(bad, "{not json");
    expect(await readLastSeenVersion(bad)).toBeNull();

    const vaultPath = path.join(dir, "vault", "whats-new.json");
    expect(await markVersionSeen(vaultPath, "0.3.2")).toBe(false);
    expect(fs.existsSync(vaultPath)).toBe(false);
    expect(await readLastSeenVersion(vaultPath)).toBeNull();

    const secretPath = path.join(dir, ".vault", "whats-new.json");
    expect(await markVersionSeen(secretPath, "0.3.2")).toBe(false);
    const secretsDir = path.join(dir, "secrets", "whats-new.json");
    expect(await markVersionSeen(secretsDir, "0.3.2")).toBe(false);
  });

  it("resolves the default state path from injected environment values", () => {
    expect(resolveWhatsNewStatePath({ SOVEREIGN_WHATS_NEW_STATE: "/tmp/custom-whats-new.json" }, "/home/u")).toBe(
      "/tmp/custom-whats-new.json",
    );
    expect(resolveWhatsNewStatePath({ XDG_CONFIG_HOME: "/xdg" }, "/home/u")).toBe(
      path.join("/xdg", "sovereign-model-router", "whats-new.json"),
    );
    expect(resolveWhatsNewStatePath({}, "/home/u")).toBe(
      path.join("/home/u", ".config", "sovereign-model-router", "whats-new.json"),
    );
  });
});

describe("CLI check-update changelog comparison and whats-new", () => {
  it("compares against a user-specified changelog without contacting npm", async () => {
    const dir = makeTmpDir();
    const changelogPath = path.join(dir, "CHANGELOG.md");
    // 0.3.2 carries a tax-law note so the delta from the installed 0.3.0 still lists that group.
    fs.writeFileSync(changelogPath, SAMPLE.replace("### Bug fixes\n- Crash on empty input\n", "### Bug fixes\n- Crash on empty input\n\n### Tax-law updates\n- 2026 bracket update\n"));
    let fetched = 0;
    const io = makeIo({
      fetchImpl: (async () => {
        fetched += 1;
        return new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 });
      }) as typeof fetch,
    }, false);
    expect(await runCli(["check-update", "--changelog", changelogPath], io.io)).toBe(0);
    expect(fetched).toBe(0);
    expect(io.stdout).toContain("Update available");
    expect(io.stdout).toContain("Features");
    expect(io.stdout).toContain("Tax-law updates");
  });

  it("compares against a JSON release manifest and supports --json", async () => {
    const dir = makeTmpDir();
    const manifestPath = path.join(dir, "releases.json");
    fs.writeFileSync(manifestPath, JSON.stringify([
      { tag_name: "v0.3.2", body: "### Features\n- Manifest note\n", published_at: "2026-03-02" },
    ]));
    const io = makeIo({}, false);
    expect(await runCli(["check-update", "--manifest", manifestPath, "--json"], io.io)).toBe(0);
    const parsed = JSON.parse(io.stdout) as { changelogDelta: { features: string[] }; updateAvailable: boolean };
    expect(parsed.updateAvailable).toBe(true);
    expect(parsed.changelogDelta.features).toEqual(["Manifest note"]);
  });

  it("prints the local changelog delta during a manual npm check-update", async () => {
    const io = makeIo({
      fetchImpl: (async () => new Response(JSON.stringify({ version: "0.3.2" }), { status: 200 })) as typeof fetch,
    });
    expect(await runCli(["check-update"], io.io)).toBe(0);
    expect(io.stdout).toContain("Update available");
    expect(io.stdout).toContain("What's New");
    expect(io.stdout).toContain("Export helper");
  });

  it("shows first-launch notes, dismisses them, and reopens the full changelog", async () => {
    const statePath = path.join(makeTmpDir(), "whats-new.json");
    const first = makeIo({ statePath });
    expect(await runCli(["whats-new"], first.io)).toBe(0);
    expect(first.stdout).toContain("What's New");
    expect(await readLastSeenVersion(statePath)).toBeNull();

    const dismiss = makeIo({ statePath });
    expect(await runCli(["whats-new", "--dismiss", "--state", statePath], dismiss.io)).toBe(0);
    expect(dismiss.stdout).toContain("dismissed");
    expect(await readLastSeenVersion(statePath)).toBe("0.3.0");

    const again = makeIo({ statePath });
    expect(await runCli(["whats-new"], again.io)).toBe(0);
    expect(again.stdout).toContain("No unseen release notes.");

    const all = makeIo({ statePath });
    expect(await runCli(["whats-new", "--all"], all.io)).toBe(0);
    expect(all.stdout).toContain("Export helper");
  });

  it("refuses vault state paths with a clear error and exit 2", async () => {
    const vaultPath = path.join(makeTmpDir(), "vault", "whats-new.json");
    const io = makeIo();
    expect(await runCli(["whats-new", "--dismiss", "--state", vaultPath], io.io)).toBe(2);
    expect(io.stderr).toContain("vault or secret");
    expect(fs.existsSync(vaultPath)).toBe(false);

    const peek = makeIo({ statePath: path.join(makeTmpDir(), "ok.json") });
    expect(await runCli(["whats-new", "--json", "--peek"], peek.io)).toBe(0);
    expect(JSON.parse(peek.stdout).show).toBe(true);

    const unknown = makeIo();
    expect(await runCli(["whats-new", "--force"], unknown.io)).toBe(2);
    expect(unknown.stderr).toContain("Unknown option for whats-new");
  });
});

describe("changelog loaders, local check-update errors, and state edge cases", () => {
  it("loads local CHANGELOG.md from cwd and package roots", () => {
    const dir = makeTmpDir();
    fs.writeFileSync(path.join(dir, "CHANGELOG.md"), SAMPLE);
    expect(readLocalChangelogMarkdown(undefined, dir)).toContain("Export helper");
    const nested = path.join(dir, "dist");
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    expect(readLocalChangelogMarkdown(path.join(nested, "bin.js"), "")).toContain("Batch mode");
    expect(readLocalChangelogMarkdown(undefined, path.join(dir, "missing-root"))).toBeNull();
  });

  it("loads JSON manifests as arrays or releases objects and rejects invalid manifests", async () => {
    const dir = makeTmpDir();
    const arrayPath = path.join(dir, "releases.json");
    const objectPath = path.join(dir, "manifest.txt");
    const badPath = path.join(dir, "bad.json");
    fs.writeFileSync(arrayPath, JSON.stringify([{ tag_name: "v0.3.2", body: "### Features\n- A\n" }]));
    fs.writeFileSync(objectPath, JSON.stringify({ releases: [{ tag_name: "v0.3.0", body: "### Features\n- B\n" }] }));
    fs.writeFileSync(badPath, JSON.stringify({ nope: true }));
    expect(await loadUserChangelogSource(arrayPath)).toHaveLength(1);
    expect(await loadUserChangelogSource(objectPath)).toHaveLength(1);
    await expect(loadUserChangelogSource(badPath)).rejects.toThrow("releases array");
    const mdPath = path.join(dir, "notes.md");
    fs.writeFileSync(mdPath, SAMPLE);
    expect(await loadUserChangelogSource(mdPath)).toContain("Export helper");
  });

  it("covers local check-update usage errors and empty manifests", async () => {
    const dir = makeTmpDir();
    const empty = path.join(dir, "empty.md");
    fs.writeFileSync(empty, "# Changelog\n");
    const missing = makeIo({}, false);
    expect(await runCli(["check-update", "--changelog", path.join(dir, "nope.md")], missing.io)).toBe(1);
    expect(missing.stderr).toContain("Could not read changelog");

    const emptyIo = makeIo({}, false);
    expect(await runCli(["check-update", "--changelog", empty], emptyIo.io)).toBe(1);
    expect(emptyIo.stderr).toContain("did not include a version");

    const emptyJson = makeIo({}, false);
    expect(await runCli(["check-update", "--changelog", empty, "--json"], emptyJson.io)).toBe(1);

    const both = makeIo();
    expect(await runCli(["check-update", "--changelog", empty, "--manifest", empty], both.io)).toBe(2);

    const updateLocal = makeIo();
    expect(await runCli(["update", "--changelog", empty], updateLocal.io)).toBe(2);

    const applyLocal = makeIo();
    expect(await runCli(["check-update", "--changelog", empty, "--apply"], applyLocal.io)).toBe(2);

    const missingValue = makeIo();
    expect(await runCli(["check-update", "--changelog"], missingValue.io)).toBe(2);

    const current = path.join(dir, "current.md");
    fs.writeFileSync(current, "## [0.2.0] - 2026-12-24\n### Features\n- Current\n");
    const upToDate = makeIo({}, false);
    expect(await runCli(["check-update", "--changelog", current], upToDate.io)).toBe(0);
    expect(upToDate.stdout).toContain("up to date");
  });

  it("covers What's New dismiss JSON, missing state values, and default state resolution", async () => {
    const missingState = makeIo();
    expect(await runCli(["whats-new", "--state"], missingState.io)).toBe(2);

    const statePath = path.join(makeTmpDir(), "whats-new.json");
    const dismissJson = makeIo({ statePath });
    expect(await runCli(["whats-new", "--dismiss", "--json"], dismissJson.io)).toBe(0);
    expect(JSON.parse(dismissJson.stdout).dismissed).toBe(true);

    const emptyNotes = makeIo({ changelogMarkdown: "## [0.2.0] - 2026-12-24\n", statePath: path.join(makeTmpDir(), "fresh.json") });
    expect(await runCli(["whats-new"], emptyNotes.io)).toBe(0);
    expect(emptyNotes.stdout).toContain("No documented changes");

    const dir = makeTmpDir();
    fs.writeFileSync(path.join(dir, "CHANGELOG.md"), SAMPLE);
    const fromDisk = makeIo({ cwd: dir, statePath: path.join(dir, "state.json"), homedir: dir, env: {} }, false);
    expect(await runCli(["whats-new", "--all"], fromDisk.io)).toBe(0);
    expect(fromDisk.stdout).toContain("Export helper");

    const defaults = makeIo({ homedir: dir, env: { XDG_CONFIG_HOME: dir } }, false);
    expect(await runCli(["whats-new", "--peek"], defaults.io)).toBe(0);

    const blocker = path.join(dir, "blocked");
    fs.writeFileSync(blocker, "x");
    const dismissFail = makeIo({ statePath: path.join(blocker, "whats-new.json") });
    expect(await runCli(["whats-new", "--dismiss"], dismissFail.io)).toBe(1);
    expect(dismissFail.stderr).toContain("Could not persist");
  });

  it("covers state path validation, invalid versions, and write failures", async () => {
    expect(whatsNewStatePathProblem("")).toContain("non-empty");
    expect(whatsNewStatePathProblem("bad\0path")).toContain("NUL");
    expect(await markVersionSeen(path.join(makeTmpDir(), "ok.json"), "nope")).toBe(false);
    expect(await shouldShowWhatsNew(path.join(makeTmpDir(), "ok.json"), "nope")).toBe(false);
    expect(await readLastSeenVersion(12)).toBeNull();

    const dir = makeTmpDir();
    const blocker = path.join(dir, "not-a-dir");
    fs.writeFileSync(blocker, "x");
    expect(await markVersionSeen(path.join(blocker, "whats-new.json"), "0.2.0")).toBe(false);

    const huge = path.join(dir, "huge.json");
    fs.writeFileSync(huge, "x".repeat(5000));
    expect(await readLastSeenVersion(huge)).toBeNull();
  });

  it("covers remaining parser, formatter, GitHub date, and semver branches", async () => {
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("weird", "0.2.0")).not.toBe(0);
    expect(compareAgainstChangelog("not a changelog").status).toBe("error");
    const injected = makeIo({
      changelogReleases: [{ tag_name: "v0.3.2", body: "### Features\n- Injected\n" }],
      fetchImpl: (async () => new Response(JSON.stringify({ version: "0.3.2" }), { status: 200 })) as typeof fetch,
    }, false);
    expect(await runCli(["check-update", "--json"], injected.io)).toBe(0);
    expect(JSON.parse(injected.stdout).changelogDelta.features).toEqual(["Injected"]);
    const stamped = parseGitHubReleases([
      { tag_name: "v0.4.0", body: "## [0.4.0]\n### Features\n- Dated later\n", published_at: "2026-04-01T00:00:00Z" },
    ]);
    expect(stamped[0]?.date).toBe("2026-04-01");
    const empty = computeChangelogDelta(SAMPLE, "0.3.2", "0.3.2");
    expect(formatChangelogDelta(empty, { format: "markdown" })).toContain("No documented changes");
    expect(formatChangelogDelta({ fromVersion: 1 })).toContain("No documented changes");
  });
});
