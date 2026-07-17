import React, { useEffect, useState } from "react";
import { useInput } from "ink";
import { Box, Text } from "../design-system/ink.js";

/** A Select option. Plain options are `{label, value}` (optionally
 *  `description`); when the parent puts an option into input mode it becomes
 *  `{type:"input", …}` carrying an `onChange` the Select routes keystrokes to.
 *  Mirrors CC's `OptionWithDescription`. */
export type OptionWithDescription<T> =
  | { label: React.ReactNode; value: T; description?: React.ReactNode }
  | {
      type: "input";
      label: React.ReactNode;
      value: T;
      placeholder?: string;
      onChange: (value: string) => void;
      allowEmptySubmitToCancel?: boolean;
    };

type SelectProps<T extends string> = {
  options: OptionWithDescription<T>[];
  inlineDescriptions?: boolean;
  onChange: (value: T) => void;
  onCancel?: () => void;
  onFocus?: (value: T) => void;
  onInputModeToggle?: (value: T) => void;
};

type InputOption<T> = Extract<OptionWithDescription<T>, { type: "input" }>;

function isInputOption<T>(
  opt: OptionWithDescription<T>,
): opt is InputOption<T> {
  return (opt as { type?: string }).type === "input";
}

/**
 * Minimal stock-ink reimplementation of the CC `Select` API surface that
 * `PermissionPrompt` drives: a vertical option list with ↑/↓ focus, Enter to
 * submit, Esc to cancel, Tab to toggle an option's input (feedback) mode, and
 * inline text entry while an input option is focused.
 *
 * CC's CustomSelect (~3k lines) is bound to CC's ink fork + its navigation /
 * analytics framework and is not portable as a sub-project — so, mirroring what
 * `cc/ink.tsx` does for StructuredDiff, this shim reproduces only the
 * interaction `PermissionPrompt` exercises. It owns the focused index and (for
 * the focused input option only) a local text buffer; every keystroke is also
 * pushed to the option's `onChange` so the parent's feedback state stays in
 * sync, and on submit the parent reads its own state.
 */
export function Select<T extends string>({
  options,
  onChange,
  onCancel,
  onFocus,
  onInputModeToggle,
}: SelectProps<T>): React.ReactElement {
  const [focused, setFocused] = useState(0);
  const [inputText, setInputText] = useState("");

  const focusedOption = options[focused];

  // Report the initial focus once on mount so the parent's `focusedValue`
  // tracks the highlighted option before any key is pressed.
  useEffect(() => {
    if (focusedOption) onFocus?.(focusedOption.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useInput((input, key) => {
    if (!focusedOption) return;

    if (key.upArrow) {
      const next = (focused - 1 + options.length) % options.length;
      setFocused(next);
      setInputText("");
      onFocus?.(options[next]!.value);
      return;
    }
    if (key.downArrow) {
      const next = (focused + 1) % options.length;
      setFocused(next);
      setInputText("");
      onFocus?.(options[next]!.value);
      return;
    }
    if (key.escape) {
      onCancel?.();
      return;
    }
    if (key.tab) {
      // Toggle handled by the parent, which knows whether the focused option
      // has a feedback config (the Select only reports the toggle intent).
      onInputModeToggle?.(focusedOption.value);
      return;
    }
    if (key.return) {
      if (isInputOption(focusedOption)) {
        if (!inputText.trim() && focusedOption.allowEmptySubmitToCancel) {
          onCancel?.();
        } else {
          onChange(focusedOption.value);
        }
      } else {
        onChange(focusedOption.value);
      }
      return;
    }
    // Only the focused input option consumes printable / delete keys; plain
    // options are selected via arrows + Enter only (no hotkeys — the Fallback
    // options register none).
    if (isInputOption(focusedOption)) {
      if (key.backspace || key.delete) {
        setInputText((prev) => {
          const next = prev.slice(0, -1);
          focusedOption.onChange(next);
          return next;
        });
        return;
      }
      if (input && input.length === 1 && input >= " " && input <= "~") {
        setInputText((prev) => {
          const next = prev + input;
          focusedOption.onChange(next);
          return next;
        });
      }
    }
  });

  return (
    <Box flexDirection="column">
      {options.map((opt, i) => {
        const isFocused = i === focused;
        const inputMode = isFocused && isInputOption(opt);
        return (
          <Box key={String(opt.value)} flexDirection="row" gap={1}>
            <Text color={isFocused ? "permission" : undefined}>
              {isFocused ? "❯" : " "}
            </Text>
            {inputMode ? (
              <Box flexDirection="column">
                <Text>{opt.label}</Text>
                <Text>
                  {inputText ? (
                    inputText
                  ) : (
                    <Text dimColor>
                      {(opt as InputOption<T>).placeholder ?? ""}
                    </Text>
                  )}
                  <Text color="permission">▏</Text>
                </Text>
              </Box>
            ) : (
              <Text>{opt.label}</Text>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
