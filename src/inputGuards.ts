/**
 * Fail-closed guards for NUL bytes, encoded path traversal, JSON depth,
 * and oversized execution payloads.
 *
 * @packageDocumentation
 */
import { MAX_IMAGE_BASE64_CHARS, MAX_JSON_DEPTH, MAX_PROMPT_CHARS } from "./constants.js";
import type { ExecutionRequest, ImageAttachment } from "./types.js";

const ENCODED_TRAVERSAL = /%(?:2e|2f|5c|00)/i;

/** True when a string contains a NUL byte. */
export function containsNul(value: string): boolean {
  return value.includes("\0");
}

/** Returns a user-facing error when a CLI or filesystem path is hostile. */
export function userPathProblem(filePath: string): string | null {
  if (filePath.length === 0) return "Path must be a non-empty string.";
  if (containsNul(filePath)) return "Path must not contain NUL bytes.";
  if (ENCODED_TRAVERSAL.test(filePath)) return "Path must not contain encoded traversal sequences.";
  if (filePath.includes("..") && filePath.includes("/") && filePath.includes("\\")) {
    return "Path must not mix separators with parent-directory segments.";
  }
  return null;
}

/** Throws when {@link filePath} is empty, contains NUL, or uses encoded traversal. */
export function assertSafeUserPath(filePath: string): void {
  const problem = userPathProblem(filePath);
  if (problem) throw new Error(problem);
}

interface DepthFrame {
  readonly value: unknown;
  readonly depth: number;
}

function enqueueChildren(value: object, depth: number, stack: DepthFrame[]): void {
  if (Array.isArray(value)) {
    for (const item of value) stack.push({ value: item, depth });
    return;
  }
  for (const item of Object.values(value)) stack.push({ value: item, depth });
}

/** True when nested arrays/objects exceed {@link maxDepth}. */
export function jsonExceedsDepth(value: unknown, maxDepth: number = MAX_JSON_DEPTH): boolean {
  const stack: DepthFrame[] = [{ value, depth: 1 }];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.depth > maxDepth) return true;
    if (typeof frame.value === "object" && frame.value !== null) {
      enqueueChildren(frame.value, frame.depth + 1, stack);
    }
  }
  return false;
}

function promptProblem(label: string, value: string): string | null {
  if (containsNul(value)) return `${label} must not contain NUL bytes.`;
  if (value.length > MAX_PROMPT_CHARS) return `${label} exceeds ${MAX_PROMPT_CHARS} character limit.`;
  return null;
}

function imageProblem(image: ImageAttachment, index: number): string | null {
  if (containsNul(image.mimeType) || containsNul(image.base64Data)) {
    return `images[${index}] must not contain NUL bytes.`;
  }
  if (image.base64Data.length > MAX_IMAGE_BASE64_CHARS) {
    return `images[${index}] exceeds ${MAX_IMAGE_BASE64_CHARS} character limit.`;
  }
  return null;
}

function systemPromptProblem(systemPrompt: string | undefined): string | null {
  if (systemPrompt === undefined) return null;
  if (typeof systemPrompt !== "string") return "systemPrompt must be a string.";
  return promptProblem("systemPrompt", systemPrompt);
}

function imagesProblem(images: readonly ImageAttachment[] | undefined): string | null {
  const list = images ?? [];
  for (let i = 0; i < list.length; i += 1) {
    const image = list[i];
    if (!image) return `images[${i}] is missing.`;
    const issue = imageProblem(image, i);
    if (issue) return issue;
  }
  return null;
}

/** Returns a fail-closed error for hostile prompts, system prompts, or images. */
export function executionRequestProblem(request: ExecutionRequest): string | null {
  if (typeof request.prompt !== "string") return "prompt must be a string.";
  return promptProblem("prompt", request.prompt)
    ?? systemPromptProblem(request.systemPrompt)
    ?? imagesProblem(request.images);
}
