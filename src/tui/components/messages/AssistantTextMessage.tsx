/** CC `components/messages/AssistantTextMessage.tsx` port — the assistant
 *  text path with all 9 error branches CC renders distinctly (rate
 *  limit, prompt too long, credit balance, invalid api key, org
 *  disabled, token revoked, api timeout, custom off-switch, user
 *  abort, api error prefix + CtrlOToExpand long-error hint).
 *  Lucky's runtime rarely emits these strings today, but the switch
 *  matches CC verbatim so future error plumbing renders the same UI. */
import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { BLACK_CIRCLE } from "@/tui/design/figures.js";
import { MessageResponse } from "@/tui/components/MessageResponse.js";
import { colors, spacing } from "@/tui/design/tokens.js";
import {
  API_ERROR_MESSAGE_PREFIX,
  API_TIMEOUT_ERROR_MESSAGE,
  CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE,
  CUSTOM_OFF_SWITCH_MESSAGE,
  ERROR_MESSAGE_USER_ABORT,
  INVALID_API_KEY_ERROR_MESSAGE,
  INVALID_API_KEY_ERROR_MESSAGE_EXTERNAL,
  ORG_DISABLED_ERROR_MESSAGE_ENV_KEY,
  ORG_DISABLED_ERROR_MESSAGE_ENV_KEY_WITH_OAUTH,
  PROMPT_TOO_LONG_ERROR_MESSAGE,
  TOKEN_REVOKED_ERROR_MESSAGE,
  isEmptyMessageText,
  isRateLimitErrorMessage,
  startsWithApiErrorPrefix,
} from "./errors.js";
import { MarkdownText } from "@/tui/stubs/aui-react-ink-markdown.js";

const MAX_API_ERROR_CHARS = 1000;

type Props = {
  text: string;
  addMargin?: boolean;
  shouldShowDot?: boolean;
};

function InterruptedByUser(): React.ReactNode {
  return (
    <Text dimColor>
      <Text>· Interrupted by user</Text>
    </Text>
  );
}

function RateLimitMessage({ text }: { text: string }): React.ReactNode {
  return (
    <MessageResponse height={1}>
      <Text color={colors.ccError}>{text}</Text>
    </MessageResponse>
  );
}

function CtrlOToExpand(): React.ReactNode {
  return (
    <Text dimColor>· ctrl+o to expand</Text>
  );
}

export function AssistantTextMessage({ text, addMargin = false, shouldShowDot = true }: Props): React.ReactNode {
  if (isEmptyMessageText(text)) return null;

  if (isRateLimitErrorMessage(text)) {
    return <RateLimitMessage text={text} />;
  }

  switch (text) {
    case ERROR_MESSAGE_USER_ABORT:
      return (
        <MessageResponse height={1}>
          <InterruptedByUser />
        </MessageResponse>
      );
    case PROMPT_TOO_LONG_ERROR_MESSAGE:
      return (
        <MessageResponse height={1}>
          <Text color={colors.ccError}>Context limit reached · /compact or /clear to continue</Text>
        </MessageResponse>
      );
    case CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE:
      return (
        <MessageResponse height={1}>
          <Text color={colors.ccError}>Credit balance too low · Add funds: https://platform.claude.com/settings/billing</Text>
        </MessageResponse>
      );
    case INVALID_API_KEY_ERROR_MESSAGE:
      return (
        <MessageResponse height={1}>
          <Box flexDirection="column">
            <Text color={colors.ccError}>{INVALID_API_KEY_ERROR_MESSAGE}</Text>
          </Box>
        </MessageResponse>
      );
    case INVALID_API_KEY_ERROR_MESSAGE_EXTERNAL:
      return (
        <MessageResponse height={1}>
          <Text color={colors.ccError}>{INVALID_API_KEY_ERROR_MESSAGE_EXTERNAL}</Text>
        </MessageResponse>
      );
    case ORG_DISABLED_ERROR_MESSAGE_ENV_KEY:
    case ORG_DISABLED_ERROR_MESSAGE_ENV_KEY_WITH_OAUTH:
      return (
        <MessageResponse>
          <Text color={colors.ccError}>{text}</Text>
        </MessageResponse>
      );
    case TOKEN_REVOKED_ERROR_MESSAGE:
      return (
        <MessageResponse height={1}>
          <Text color={colors.ccError}>{TOKEN_REVOKED_ERROR_MESSAGE}</Text>
        </MessageResponse>
      );
    case API_TIMEOUT_ERROR_MESSAGE:
      return (
        <MessageResponse height={1}>
          <Text color={colors.ccError}>
            {API_TIMEOUT_ERROR_MESSAGE}
            {process.env.API_TIMEOUT_MS && (
              <Text> (API_TIMEOUT_MS={process.env.API_TIMEOUT_MS}ms, try increasing it)</Text>
            )}
          </Text>
        </MessageResponse>
      );
    case CUSTOM_OFF_SWITCH_MESSAGE:
      return (
        <MessageResponse>
          <Box flexDirection="column" gap={1}>
            <Text color={colors.ccError}>{CUSTOM_OFF_SWITCH_MESSAGE}</Text>
            <Text>To continue immediately, use /model to switch to a different model and continue coding.</Text>
          </Box>
        </MessageResponse>
      );
    default:
      if (startsWithApiErrorPrefix(text)) {
        const truncated = text.length > MAX_API_ERROR_CHARS;
        const rendered =
          text === API_ERROR_MESSAGE_PREFIX
            ? `${API_ERROR_MESSAGE_PREFIX}: Please wait a moment and try again.`
            : truncated
              ? text.slice(0, MAX_API_ERROR_CHARS) + "…"
              : text;
        return (
          <MessageResponse>
            <Box flexDirection="column">
              <Text color={colors.ccError}>{rendered}</Text>
              {truncated && <CtrlOToExpand />}
            </Box>
          </MessageResponse>
        );
      }
      // Normal assistant text — BLACK_CIRCLE in minWidth=2 gutter when
      // shouldShowDot, then markdown body in a row.
      return (
        <Box
          alignItems="flex-start"
          flexDirection="row"
          justifyContent="space-between"
          marginTop={addMargin ? 1 : 0}
          width="100%"
        >
          <Box flexDirection="row">
            {shouldShowDot && (
              <Box minWidth={2}>
                <Text color={colors.text}>{BLACK_CIRCLE}</Text>
              </Box>
            )}
            <Box flexDirection="column">
              <MarkdownText text={text} />
            </Box>
          </Box>
        </Box>
      );
  }
}