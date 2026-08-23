import { encode } from "gpt-tokenizer";
//#region src/utils/token/count.ts
/** Exact token count for a single string. BPE-encoded so the estimate
*  matches the provider's within a couple of percent, no network round-trip. */
function countTokens(text) {
	if (!text) return 0;
	return encode(text).length;
}
//#endregion
export { countTokens };
