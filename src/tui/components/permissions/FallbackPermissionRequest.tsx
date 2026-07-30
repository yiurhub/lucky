/** CC `components/permissions/FallbackPermissionRequest.tsx` verbatim port.
 *  Generic "Yes / Yes-don't-ask-again / No" prompt with optional
 *  accept/reject feedback input. Stripped: React Compiler `_c(n)`/`$[i]`.
 *  Lucky adaptation: framework shims are no-ops. */
import React, { useCallback, useMemo } from "react";
import { Box, Text, useTheme } from "@/tui/components/design-system/ink.js";
import {
  env,
  getOriginalCwd,
  logUnaryEvent,
  sanitizeToolNameForAnalytics,
  shouldShowAlwaysAllowOptions,
  truncateToLines,
  type UnaryEvent,
  usePermissionRequestLogging,
} from "./framework.js";
import type { PermissionRequestProps } from "./PermissionRequest.js";
import { PermissionDialog } from "./PermissionDialog.js";
import {
  PermissionPrompt,
  type PermissionPromptOption,
} from "./PermissionPrompt.js";
import { PermissionRuleExplanation } from "./PermissionRuleExplanation.js";

type ToolAnalyticsContext = { toolName: string; isMcp: boolean };

type FallbackOptionValue = "yes" | "yes-dont-ask-again" | "no";

export function FallbackPermissionRequest({
  toolUseConfirm,
  onDone,
  onReject,
  workerBadge,
}: PermissionRequestProps): React.ReactElement {
  const [theme] = useTheme();
  const originalUserFacingName = toolUseConfirm.tool.userFacingName(
    toolUseConfirm.input as never,
  );
  const userFacingName = originalUserFacingName.endsWith(" (MCP)")
    ? originalUserFacingName.slice(0, -6)
    : originalUserFacingName;

  const unaryEvent: UnaryEvent = useMemo(
    () => ({
      completion_type: "tool_use_single",
      language_name: "none",
    }),
    [],
  );
  usePermissionRequestLogging(toolUseConfirm, unaryEvent);

  const handleSelect = useCallback(
    (value: FallbackOptionValue, feedback?: string) => {
      switch (value) {
        case "yes":
          logUnaryEvent({
            completion_type: "tool_use_single",
            event: "accept",
            metadata: {
              language_name: "none",
              message_id: toolUseConfirm.assistantMessage.message.id,
              platform: env.platform,
            },
          });
          toolUseConfirm.onAllow(toolUseConfirm.input, [], feedback);
          onDone();
          break;
        case "yes-dont-ask-again":
          logUnaryEvent({
            completion_type: "tool_use_single",
            event: "accept",
            metadata: {
              language_name: "none",
              message_id: toolUseConfirm.assistantMessage.message.id,
              platform: env.platform,
            },
          });
          toolUseConfirm.onAllow(toolUseConfirm.input, [
            {
              type: "addRules",
              rules: [{ toolName: toolUseConfirm.tool.name }],
              behavior: "allow",
              destination: "localSettings",
            },
          ]);
          onDone();
          break;
        case "no":
          logUnaryEvent({
            completion_type: "tool_use_single",
            event: "reject",
            metadata: {
              language_name: "none",
              message_id: toolUseConfirm.assistantMessage.message.id,
              platform: env.platform,
            },
          });
          toolUseConfirm.onReject(feedback);
          onReject();
          onDone();
          break;
      }
    },
    [toolUseConfirm, onDone, onReject],
  );

  const handleCancel = useCallback(() => {
    logUnaryEvent({
      completion_type: "tool_use_single",
      event: "reject",
      metadata: {
        language_name: "none",
        message_id: toolUseConfirm.assistantMessage.message.id,
        platform: env.platform,
      },
    });
    toolUseConfirm.onReject();
    onReject();
    onDone();
  }, [toolUseConfirm, onDone, onReject]);

  const originalCwd = getOriginalCwd();
  const showAlwaysAllowOptions = shouldShowAlwaysAllowOptions();

  const options: PermissionPromptOption<FallbackOptionValue>[] = useMemo(() => {
    const result: PermissionPromptOption<FallbackOptionValue>[] = [
      {
        label: "Yes",
        value: "yes",
        feedbackConfig: { type: "accept" },
      },
    ];
    if (showAlwaysAllowOptions) {
      result.push({
        label: (
          <Text>
            Yes, and don't ask again for <Text bold>{userFacingName}</Text>{" "}
            commands in <Text bold>{originalCwd}</Text>
          </Text>
        ),
        value: "yes-dont-ask-again",
      });
    }
    result.push({
      label: "No",
      value: "no",
      feedbackConfig: { type: "reject" },
    });
    return result;
  }, [userFacingName, originalCwd, showAlwaysAllowOptions]);

  const toolAnalyticsContext: ToolAnalyticsContext = useMemo(
    () => ({
      toolName: sanitizeToolNameForAnalytics(toolUseConfirm.tool.name),
      isMcp: toolUseConfirm.tool.isMcp ?? false,
    }),
    [toolUseConfirm.tool.name, toolUseConfirm.tool.isMcp],
  );

  const renderedToolUse = toolUseConfirm.tool.renderToolUseMessage(
    toolUseConfirm.input as never,
    { theme, verbose: true },
  );
  const mcpSuffix = originalUserFacingName.endsWith(" (MCP)") ? (
    <Text dimColor> (MCP)</Text>
  ) : (
    ""
  );

  return (
    <PermissionDialog title="Tool use" workerBadge={workerBadge}>
      <Box flexDirection="column" paddingX={2} paddingY={1}>
        <Text>
          {userFacingName}({renderedToolUse}){mcpSuffix}
        </Text>
        <Text dimColor>{truncateToLines(toolUseConfirm.description, 3)}</Text>
      </Box>
      <Box flexDirection="column">
        <PermissionRuleExplanation
          permissionResult={toolUseConfirm.permissionResult}
          toolType="tool"
        />
        <PermissionPrompt
          options={options}
          onSelect={handleSelect}
          onCancel={handleCancel}
          toolAnalyticsContext={toolAnalyticsContext}
        />
      </Box>
    </PermissionDialog>
  );
}