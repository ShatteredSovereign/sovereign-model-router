/**
 * Cross-platform browser open for `smr ui`. Safe no-op in CI, headless
 * sessions, or when `--no-open` is set.
 *
 * @packageDocumentation
 */
import { spawn } from "node:child_process";

const CI_VARS = ["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "TF_BUILD"] as const;

/** Options for {@link openBrowserUrl}. */
export interface OpenBrowserOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly spawnFn?: typeof spawn;
  readonly noOpen?: boolean;
}

function envFlagOn(env: Readonly<Record<string, string | undefined>>, key: string): boolean {
  const v = env[key];
  return v !== undefined && v !== "" && v.toLowerCase() !== "false" && v !== "0";
}

function isCi(env: Readonly<Record<string, string | undefined>>): boolean {
  return CI_VARS.some((k) => envFlagOn(env, k));
}

function missingDisplay(env: Readonly<Record<string, string | undefined>>): boolean {
  const display = env["DISPLAY"] ?? "";
  const wayland = env["WAYLAND_DISPLAY"] ?? "";
  return display.length === 0 && wayland.length === 0;
}

function isHeadless(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): boolean {
  if (env["SOVEREIGN_NO_OPEN"] === "1") return true;
  return platform === "linux" && missingDisplay(env);
}

function opener(platform: NodeJS.Platform): { cmd: string; args: (url: string) => string[] } {
  if (platform === "darwin") return { cmd: "open", args: (url) => [url] };
  if (platform === "win32") return { cmd: "cmd", args: (url) => ["/c", "start", "", url] };
  return { cmd: "xdg-open", args: (url) => [url] };
}

function shouldSkipOpen(options: OpenBrowserOptions, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): boolean {
  if (options.noOpen === true) return true;
  return isCi(env) || isHeadless(env, platform);
}

function launchOpener(launch: typeof spawn, platform: NodeJS.Platform, url: string): boolean {
  const spec = opener(platform);
  try {
    const child = launch(spec.cmd, spec.args(url), { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch (err) {
    // intentional-fallback: a missing opener must not stop the local UI.
    if (err instanceof Error) return false;
    return false;
  }
}

/** Opens a URL in the default browser, or no-ops when headless, CI, or `--no-open`. */
export function openBrowserUrl(url: string, options: OpenBrowserOptions = {}): boolean {
  const env = options.env ?? {};
  const platform = options.platform ?? "linux";
  if (shouldSkipOpen(options, env, platform)) return false;
  return launchOpener(options.spawnFn ?? spawn, platform, url);
}
