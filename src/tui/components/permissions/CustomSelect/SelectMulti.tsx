import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { useMultiSelectState } from "./use-multi-select-state.js";
import type { OptionWithDescription } from "./select.js";
import { figures as FIG } from "@/tui/design/figures.js";

export type SelectMultiProps<T> = {
  readonly isDisabled?: boolean;
  readonly visibleOptionCount?: number;
  readonly options: OptionWithDescription<T>[];
  readonly defaultValue?: T[];
  readonly onCancel: () => void;
  readonly onChange?: (values: T[]) => void;
  readonly onFocus?: (value: T) => void;
  readonly focusValue?: T;
  readonly submitButtonText?: string;
  readonly onSubmit?: (values: T[]) => void;
  readonly hideIndexes?: boolean;
  readonly onDownFromLastItem?: () => void;
  readonly onUpFromFirstItem?: () => void;
  readonly initialFocusLast?: boolean;
};

/** Multi-select list with checkbox gutter. Enter toggles selection
 *  (or moves to submit button if `submitButtonText` is set). Esc cancels.
 *  Mirrors CC's CustomSelect/SelectMulti.tsx verbatim shape. */
export function SelectMulti<T>({
  isDisabled = false,
  visibleOptionCount = 5,
  options,
  defaultValue = [],
  onCancel,
  onChange,
  onFocus,
  focusValue,
  submitButtonText,
  onSubmit,
  onDownFromLastItem,
  onUpFromFirstItem,
  initialFocusLast = false,
  hideIndexes = false,
}: SelectMultiProps<T>): React.ReactElement {
  const state = useMultiSelectState<T>({
    isDisabled,
    visibleOptionCount,
    options,
    defaultValue,
    onChange,
    onCancel,
    onFocus,
    focusValue,
    submitButtonText,
    onSubmit,
    onDownFromLastItem,
    onUpFromFirstItem,
    initialFocusLast,
    hideIndexes,
  });

  const maxIndexWidth = options.length.toString().length;

  return (
    <Box flexDirection="column">
      <Box flexDirection="column">
        {state.visibleOptions.map((option, index) => {
          const isOptionFocused =
            !isDisabled &&
            state.focusedValue === option.value &&
            !state.isSubmitFocused;
          const isSelected = state.selectedValues.includes(option.value);
          const i = state.visibleFromIndex + index + 1;
          const description = option.description;
          const inputVal =
            option.type === "input"
              ? state.inputValues.get(option.value)
              : undefined;
          return (
            <Box key={String(option.value)} gap={1}>
              {!hideIndexes && (
                <Text dimColor>{`${i}.`.padEnd(maxIndexWidth)}</Text>
              )}
              <Text color={isSelected ? "success" : undefined}>
                [{isSelected ? FIG.tick : " "}]
              </Text>
              <Text color={isOptionFocused ? "suggestion" : undefined}>
                {option.type === "input" ? (
                  <>
                    {inputVal ? (
                      inputVal
                    ) : (
                      <Text dimColor>{option.placeholder ?? option.label}</Text>
                    )}
                    {isOptionFocused ? "▏" : null}
                  </>
                ) : (
                  option.label
                )}
              </Text>
              {description && (
                <Text dimColor>
                  {" "}{description}
                </Text>
              )}
            </Box>
          );
        })}
      </Box>
      {submitButtonText && onSubmit && (
        <Box marginTop={0} gap={1}>
          <Text>
            {state.isSubmitFocused ? FIG.pointer : " "}
          </Text>
          <Box marginLeft={3}>
            <Text color={state.isSubmitFocused ? "suggestion" : undefined} bold>
              {submitButtonText}
            </Text>
          </Box>
        </Box>
      )}
    </Box>
  );
}