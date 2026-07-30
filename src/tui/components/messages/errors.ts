/** CC `services/api/errors.ts` port — the exact API error message
 *  strings the runtime emits, so the AssistantTextMessage switch can
 *  classify assistant text blocks into the right error UI. Also
 *  includes the rate-limit prefix matcher and the API error prefix
 *  checker that long-error UI branches on. */

export const PROMPT_TOO_LONG_ERROR_MESSAGE = "Prompt is too long";
export const CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE = "Credit balance is too low";
export const INVALID_API_KEY_ERROR_MESSAGE = "Not logged in · Please run /login";
export const INVALID_API_KEY_ERROR_MESSAGE_EXTERNAL = "Not logged in";
export const ORG_DISABLED_ERROR_MESSAGE_ENV_KEY =
  "This organization has been disabled.";
export const ORG_DISABLED_ERROR_MESSAGE_ENV_KEY_WITH_OAUTH =
  "This organization has been disabled. Please contact your administrator to enable access.";
export const TOKEN_REVOKED_ERROR_MESSAGE = "Authentication token has been revoked";
export const API_TIMEOUT_ERROR_MESSAGE = "Request timed out";
export const CUSTOM_OFF_SWITCH_MESSAGE = "We are experiencing high demand for Opus 4.";
export const ERROR_MESSAGE_USER_ABORT = "API Error: Request was aborted.";
export const API_ERROR_MESSAGE_PREFIX = "API Error";

/** CC `services/rateLimitMessages.isRateLimitErrorMessage` — rate-limit
 *  responses arrive with a 429 marker embedded in the text. */
export function isRateLimitErrorMessage(text: string): boolean {
  if (!text) return false;
  return /^\s*(?:429|rate[_ -]?limit|too many requests)/i.test(text);
}

export function startsWithApiErrorPrefix(text: string): boolean {
  return text.startsWith(API_ERROR_MESSAGE_PREFIX) || text.startsWith(`Please run /login · ${API_ERROR_MESSAGE_PREFIX}`);
}

export function isEmptyMessageText(text: string): boolean {
  if (!text) return true;
  return text.trim().length === 0;
}