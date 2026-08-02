/** CC `components/permissions/PermissionPrompt.tsx` verbatim port.
 *  Shared "do you want to proceed?" prompt with optional feedback input.
 *  Stripped: react/compiler-runtime cache arrays (`_c(n)` + `$[i]`).
 *  Lucky adaptation: `useSetAppState` is a no-op (no zustand app state);
 *  `useKeybindings` is a no-op (no keybinding registry); `logEvent` is a
 *  no-op (no analytics). */
import React, { type ReactNode, useCallback, useMemo, useState } from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  type KeybindingAction,
  logEvent,
  useKeybindings,
  useSetAppState,
} from "./framework.js";
import { type OptionWithDescription, Select } from "./CustomSelect/index.js";

export type FeedbackType = "accept" | "reject";

export type ToolAnalyticsContext = {
  toolName: string;
  isMcp: boolean;
};

export type PermissionPromptOption<T extends string> = {
  value: T;
  label: ReactNode;
  feedbackConfig?: {
    type: FeedbackType;
    placeholder?: string;
  };
  keybinding?: KeybindingAction;
};

export type PermissionPromptProps<T extends string> = {
  options: PermissionPromptOption<T>[];
  onSelect: (value: T, feedback?: string) => void;
  onCancel?: () => void;
  question?: string | ReactNode;
  toolAnalyticsContext?: ToolAnalyticsContext;
};

const DEFAULT_PLACEHOLDERS: Record<FeedbackType, string> = {
  accept: "tell Claude what to do next",
  reject: "tell Claude what to do differently",
};

export function PermissionPrompt<T extends string>({
  options,
  onSelect,
  onCancel,
  question,
  toolAnalyticsContext,
}: PermissionPromptProps<T>): React.ReactElement {
  const _setAppState = useSetAppState();
  const [acceptFeedback, setAcceptFeedback] = useState("");
  const [rejectFeedback, setRejectFeedback] = useState("");
  const [acceptInputMode, setAcceptInputMode] = useState(false);
  const [rejectInputMode, setRejectInputMode] = useState(false);
  const [focusedValue, setFocusedValue] = useState<T | null>(null);
  const [acceptFeedbackModeEntered, setAcceptFeedbackModeEntered] = useState(false);
  const [rejectFeedbackModeEntered, setRejectFeedbackModeEntered] = useState(false);

  const focusedOption = options.find((opt) => opt.value === focusedValue);
  const focusedFeedbackType = focusedOption?.feedbackConfig?.type;
  const showTabHint =
    (focusedFeedbackType === "accept" && !acceptInputMode) ||
    (focusedFeedbackType === "reject" && !rejectInputMode);

  const selectOptions = useMemo(() => {
    return options.map((opt) => {
      const { value, label, feedbackConfig } = opt;
      if (!feedbackConfig) return { label, value };
      const { type, placeholder } = feedbackConfig;
      const isInputMode = type === "accept" ? acceptInputMode : rejectInputMode;
      const onChange = type === "accept" ? setAcceptFeedback : setRejectFeedback;
      const defaultPlaceholder = DEFAULT_PLACEHOLDERS[type];
      if (isInputMode) {
        return {
          type: "input" as const,
          label,
          value,
          placeholder: placeholder ?? defaultPlaceholder,
          initialValue: type === "accept" ? acceptFeedback : rejectFeedback,
          onChange,
          allowEmptySubmitToCancel: true,
        };
      }
      return { label, value };
    });
  }, [options, acceptInputMode, rejectInputMode]);

  const handleInputModeToggle = useCallback(
    (value: T) => {
      const option = options.find((opt) => opt.value === value);
      if (!option?.feedbackConfig) return;
      const { type } = option.feedbackConfig;
      const analyticsProps = {
        toolName: toolAnalyticsContext?.toolName as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        isMcp: toolAnalyticsContext?.isMcp ?? false,
      };
      if (type === "accept") {
        if (acceptInputMode) {
          setAcceptInputMode(false);
          logEvent("tengu_accept_feedback_mode_collapsed", analyticsProps);
        } else {
          setAcceptInputMode(true);
          setAcceptFeedbackModeEntered(true);
          logEvent("tengu_accept_feedback_mode_entered", analyticsProps);
        }
      } else if (type === "reject") {
        if (rejectInputMode) {
          setRejectInputMode(false);
          logEvent("tengu_reject_feedback_mode_collapsed", analyticsProps);
        } else {
          setRejectInputMode(true);
          setRejectFeedbackModeEntered(true);
          logEvent("tengu_reject_feedback_mode_entered", analyticsProps);
        }
      }
    },
    [options, acceptInputMode, rejectInputMode, toolAnalyticsContext?.isMcp, toolAnalyticsContext?.toolName],
  );

  const handleSelect = useCallback(
    (value: T) => {
      const option = options.find((opt) => opt.value === value);
      if (!option) return;
      let feedback: string | undefined;
      if (option.feedbackConfig) {
        const rawFeedback =
          option.feedbackConfig.type === "accept" ? acceptFeedback : rejectFeedback;
        const trimmedFeedback = rawFeedback.trim();
        if (trimmedFeedback) feedback = trimmedFeedback;
        const analyticsProps = {
          toolName: toolAnalyticsContext?.toolName as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          isMcp: toolAnalyticsContext?.isMcp ?? false,
          has_instructions: !!trimmedFeedback,
          instructions_length: trimmedFeedback?.length ?? 0,
          entered_feedback_mode:
            option.feedbackConfig.type === "accept"
              ? acceptFeedbackModeEntered
              : rejectFeedbackModeEntered,
        };
        if (option.feedbackConfig.type === "accept") {
          logEvent("tengu_accept_submitted", analyticsProps);
        } else if (option.feedbackConfig.type === "reject") {
          logEvent("tengu_reject_submitted", analyticsProps);
        }
      }
      onSelect(value, feedback);
    },
    [
      options,
      acceptFeedback,
      rejectFeedback,
      acceptFeedbackModeEntered,
      rejectFeedbackModeEntered,
      onSelect,
      toolAnalyticsContext?.isMcp,
      toolAnalyticsContext?.toolName,
    ],
  );

  const keybindingHandlers = useMemo(() => {
    const handlers: Record<string, () => void> = {};
    for (const opt of options) {
      if (opt.keybinding) handlers[opt.keybinding as string] = () => handleSelect(opt.value);
    }
    return handlers;
  }, [options, handleSelect]);

  useKeybindings(keybindingHandlers, { context: "Confirmation" });

  const handleCancel = useCallback(() => {
    logEvent("tengu_permission_request_escape", {});
    onCancel?.();
  }, [onCancel]);

  const renderedQuestion =
    typeof question === "string" ? <Text>{question}</Text> : question ?? <Text>Do you want to proceed?</Text>;

  const handleFocus = useCallback(
    (value: T) => {
      const newOption = options.find((opt) => opt.value === value);
      if (newOption?.feedbackConfig?.type !== "accept" && acceptInputMode && !acceptFeedback.trim()) {
        setAcceptInputMode(false);
      }
      if (newOption?.feedbackConfig?.type !== "reject" && rejectInputMode && !rejectFeedback.trim()) {
        setRejectInputMode(false);
      }
      setFocusedValue(value);
    },
    [options, acceptInputMode, acceptFeedback, rejectInputMode, rejectFeedback],
  );

  return (
    <Box flexDirection="column">
      {renderedQuestion}
      <Select
        options={selectOptions}
        inlineDescriptions
        onChange={handleSelect}
        onCancel={handleCancel}
        onFocus={handleFocus}
        onInputModeToggle={handleInputModeToggle}
      />
      <Box marginTop={1}>
        <Text dimColor>Esc to cancel{showTabHint && " · Tab to amend"}</Text>
      </Box>
    </Box>
  );
}