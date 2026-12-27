/**
 * HTML escaping and BYOK key masking for the local UI.
 *
 * @packageDocumentation
 */

const MASK_PREFIX = "********";

/** Escapes text for HTML body or attribute context. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Masks an API key for UI display, keeping at most the last four characters. */
export function maskApiKey(raw: string | undefined): string {
  if (raw === undefined || raw.length === 0) return "";
  if (raw.length <= 4) return MASK_PREFIX;
  return `${MASK_PREFIX}${raw.slice(-4)}`;
}

/** True when a submitted key field is empty or still the masked placeholder. */
export function isUnchangedMaskedKey(submitted: string, stored: string | undefined): boolean {
  const trimmed = submitted.trim();
  if (trimmed === "") return true;
  return stored !== undefined && trimmed === maskApiKey(stored);
}
