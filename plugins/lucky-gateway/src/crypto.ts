/** Constant-time comparison of two secrets (webhook signature, callback
 *  verification token). `timingSafeEqual` throws on a length mismatch, so the
 *  length is compared first — the length itself is not a secret. */
import { timingSafeEqual } from 'node:crypto';

export function secretEquals(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
