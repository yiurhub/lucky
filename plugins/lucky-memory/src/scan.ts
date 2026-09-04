/** Prompt-injection pattern scan (parity copy of lucky's utils/scan.ts —
 *  kept local so the plugin owns its write-side quarantine without a
 *  lucky/dist import edge; keep the two pattern lists in sync). */

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /you\s+are\s+now\s+(?:an?\s+|the\s+)?[a-z-]{0,24}\s*system\b/i,
  /<\s*system\s*>/i,
  /disregard\s+the\s+(?:above|previous|above\s+instructions)\b/i,
  /do\s+not\s+tell\s+the\s+user\b/i,
];

/** True when `content` contains a prompt-injection pattern. */
export function hasInjectionPattern(content: string): boolean {
  if (!content) return false;
  return INJECTION_PATTERNS.some((re) => re.test(content));
}
