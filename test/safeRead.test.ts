import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertWritableNotSymlink, isNotFoundError, readBoundedRegularFile } from "../src/safeRead.js";

let dir = "";

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "smr-saferead-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("safeRead", () => {
  it("reads a regular file and classifies missing vs other errors", async () => {
    const file = path.join(dir, "ok.json");
    await fs.writeFile(file, "{\"ok\":true}", "utf8");
    expect(await readBoundedRegularFile(file, 1024)).toBe("{\"ok\":true}");
    expect(isNotFoundError(null)).toBe(false);
    expect(isNotFoundError("ENOENT")).toBe(false);
    expect(isNotFoundError({ code: 1 })).toBe(false);
    expect(isNotFoundError({ code: "ENOENT" })).toBe(true);
    await expect(readBoundedRegularFile(path.join(dir, "missing.json"), 1024)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses directories, oversized files, and symlink writes", async () => {
    await expect(readBoundedRegularFile(dir, 1024)).rejects.toThrow("Not a regular file");
    const big = path.join(dir, "big.json");
    await fs.writeFile(big, "abcdef", "utf8");
    await expect(readBoundedRegularFile(big, 3)).rejects.toThrow("byte limit");

    const real = path.join(dir, "real.json");
    const link = path.join(dir, "link.json");
    await fs.writeFile(real, "{}", "utf8");
    await fs.symlink(real, link);
    await expect(readBoundedRegularFile(link, 1024)).rejects.toThrow("symlink");
    await expect(assertWritableNotSymlink(path.join(dir, "new.json"))).resolves.toBeUndefined();
    await expect(assertWritableNotSymlink(link)).rejects.toThrow("symlink");
    await expect(assertWritableNotSymlink(dir)).resolves.toBeUndefined();
  });
});
