/** Gateway Session Hygiene — Hermes's defensive safety net.
 *
 *  This is a FIXED, non-configurable policy: per Hermes §"85% 阈值能
 *  配置吗?", the agent-internal 50% trigger is the user's knob; the
 *  Gateway 85% + 400-msg hard cap is the last line of defence and is
 *  intentionally immutable. Stamping the numbers here (instead of
 *  burying them in `maybeGatewayCompress`) makes the policy visible
 *  + greppable for anyone debugging a "why did my session compress
 *  out of nowhere" incident. */

import logger from "@/utils/logger.js";

/** Token-ratio trigger: the session's live prompt size as a fraction
 *  of the model's context window. */
export const GATEWAY_TOKEN_THRESHOLD = 0.85;

/** Hard message-count cap: when the conversation passes 400 messages
 *  we compress unconditionally — pure safeguard against a runaway
 *  tool loop or test-fixture bulk-load. */
export const GATEWAY_MSG_LIMIT = 400;

/** Cold-session guard: don't bother running the cost of an LLM
 *  summariser on a fresh or near-empty session. */
export const GATEWAY_MIN_MESSAGES = 4;