/**
 * Bounded regular-file reads that refuse symlinks, directories, and oversized payloads.
 *
 * @packageDocumentation
 */
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import { assertSafeUserPath } from "./inputGuards.js";

function errorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/** True when an unknown thrown value is a Node.js ENOENT error. */
export function isNotFoundError(err: unknown): boolean {
  return errorCode(err) === "ENOENT";
}

async function assertNotSymlink(filePath: string): Promise<void> {
  const lst = await fs.lstat(filePath);
  if (lst.isSymbolicLink()) {
    throw new Error("Refusing to follow symlink");
  }
}

/**
 * Reads a regular file with a byte ceiling and without following symlinks (FM-031).
 */
export async function readBoundedRegularFile(filePath: string, maxBytes: number): Promise<string> {
  assertSafeUserPath(filePath);
  await assertNotSymlink(filePath);
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const fh = await fs.open(filePath, fsConstants.O_RDONLY | noFollow);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error("Not a regular file");
    if (st.size > maxBytes) throw new Error(`File exceeds ${maxBytes} byte limit`);
    return await fh.readFile("utf8");
  } finally {
    await fh.close();
  }
}

/** Throws when {@link filePath} exists and is a symlink. Missing paths are allowed. */
export async function assertWritableNotSymlink(filePath: string): Promise<void> {
  assertSafeUserPath(filePath);
  try {
    await assertNotSymlink(filePath);
  } catch (err) {
    if (isNotFoundError(err)) return;
    throw err;
  }
}
