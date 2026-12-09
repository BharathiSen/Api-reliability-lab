import { timingSafeEqual } from "crypto";

/**
 * True when the Authorization header is `Bearer <secret>`. Constant-time compare.
 * Both sides are trimmed: a pasted secret often carries a stray space or newline.
 * Always false when no secret is configured.
 */
export function isCronAuthorized(
  header: string | null,
  secret: string | undefined,
): boolean {
  const s = secret?.trim();
  if (!s) return false;
  const expected = Buffer.from(`Bearer ${s}`);
  const actual = Buffer.from((header ?? "").trim());
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
