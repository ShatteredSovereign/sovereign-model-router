#!/usr/bin/env node
/**
 * Executable CLI entry point for sovereign-model-router.
 *
 * @packageDocumentation
 */
import { runCli } from "./cli.js";
import { PACKAGE_NAME, PACKAGE_VERSION } from "./constants.js";
import { redactText } from "./secretRedact.js";
import { buildAgeHintLine, TOOL_RELEASE_DATE } from "./updateNotice.js";

const argv = process.argv.slice(2);
let code: number;
try {
  code = await runCli(argv, {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    isTty: Boolean(process.stdout.isTTY),
    isCi: Boolean(process.env["CI"]),
    ...(process.argv[1] !== undefined ? { scriptPath: process.argv[1] } : {}),
    env: process.env,
    cwd: process.cwd(),
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      return Buffer.concat(chunks).toString("utf8");
    },
  });
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`sovereign-model-router failed: ${redactText(msg)}\n`);
  code = 1;
}

const ageHint = buildAgeHintLine({
  toolName: PACKAGE_NAME,
  version: PACKAGE_VERSION,
  releaseDate: TOOL_RELEASE_DATE,
  now: new Date(),
  isStderrTty: Boolean(process.stderr.isTTY),
  argv,
  env: process.env,
});
if (ageHint !== null) process.stderr.write(ageHint + "\n");

process.exitCode = code;
