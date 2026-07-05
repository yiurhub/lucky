/**
 * Gateway session hygiene — fixed, non-configurable safety net. The
 * agent-internal 50% trigger is the user's knob; these caps are the
 * last line of defence and intentionally immutable.
 */

import logger from "@/utils/logger.js";

/** Token-ratio trigger: live prompt size as a fraction of the context window. */
export const GATEWAY_TOKEN_THRESHOLD = 0.85;

/** Cold-session guard: skip the LLM summariser cost on fresh or near-empty sessions. */
export const GATEWAY_MIN_MESSAGES = 4;
