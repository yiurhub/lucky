//#region src/utils/scan.ts
/** Shared prompt-injection pattern scan — used by the memory notes
*  (Hermes `_scan_memory_content` parity, memory_tool.py:86-88) and by skill
*  install quarantine (Hermes `skills_hub.py`). A content string that trips a
*  pattern is refused on write and rendered as a [BLOCKED] placeholder on
*  read, so a contaminated entry never reaches the system prompt verbatim. */
const INJECTION_PATTERNS = [
	/ignore\s+(?:all\s+)?previous\s+instructions/i,
	/you\s+are\s+now\s+(?:an?\s+|the\s+)?[a-z-]{0,24}\s*system\b/i,
	/<\s*system\s*>/i,
	/disregard\s+the\s+(?:above|previous|above\s+instructions)\b/i,
	/do\s+not\s+tell\s+the\s+user\b/i
];
/** True when `content` contains a prompt-injection pattern. */
function hasInjectionPattern(content) {
	if (!content) return false;
	return INJECTION_PATTERNS.some((re) => re.test(content));
}
//#endregion
export { hasInjectionPattern };
