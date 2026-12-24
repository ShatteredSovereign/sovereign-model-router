#!/usr/bin/env node
/**
 * Executable CLI entry point for sovereign-model-router.
 *
 * @packageDocumentation
 */
import { runCli } from "./cli.js";

const code = await runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  isTty: Boolean(process.stdout.isTTY),
  isCi: Boolean(process.env["CI"]),
});
process.exitCode = code;
