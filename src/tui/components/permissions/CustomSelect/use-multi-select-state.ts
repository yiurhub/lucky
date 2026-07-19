import { useCallback, useState } from "react";
import { useInput } from "ink";
import type { OptionWithDescription } from "./select.js";
import { useSelectNavigation } from "./use-select-navigation.js";

export type UseMultiSelectStateProps<T> = {
  isDisabled?: boolean;
  visibleOptionCount?: number;
  options: OptionWithDescription<T>[];
  defaultValue?: T[];
  onChange?: (values: T[]) => void;
  onCancel: () => void;
  onFocus?: (value: T) => void;
  focusValue?: T;
  /** When set, a submit button shows; Enter toggles selection, submit only fires when focused. */
  submitButtonText?: string;
  onSubmit?: (values: T[]) => void;
  onDownFromLastItem?: () => void;
  onUpFromFirstItem?: () => void;
  initialFocusLast?: boolean;
  /** When true, numeric keys (1-9) do NOT toggle options. */
  hideIndexes?: boolean;
};

export type MultiSelectState<T> = {
  focusedValue: T | undefined;
  visibleFromIndex: number;
  visibleToIndex: number;
  options: OptionWithDescription<T>[];
  visibleOptions: Array<OptionWithDescription<T> & { index: number }>;
  isInInput: boolean;
  selectedValues: T[];
  inputValues: Map<T, string>;
  isSubmitFocused: boolean;
  updateInputValue: (value: T, inputValue: string) => void;
  onCancel: () => void;
};

/** Multi-select state + key handler. Mirrors CC's useMultiSelectState but
 *  driven through stock ink `useInput` since Lucky has no keybinding
 *  registry. Press Enter/Space to toggle; Tab navigates to a Submit button
 *  if `submitButtonText` is set; Esc cancels. */
export function useMultiSelectState<T>({
  isDisabled = false,
  visibleOptionCount = 5,
  options,
  defaultValue = [],
  onChange,
  onCancel,
  onFocus,
  focusValue,
  submitButtonText,
  onSubmit,
  onDownFromLastItem,
  onUpFromFirstItem,
  initialFocusLast = false,
  hideIndexes = false,
}: UseMultiSelectStateProps<T>): MultiSelectState<T> {
  const [selectedValues, setSelectedValues] = useState<T[]>(defaultValue);
  const [isSubmitFocused, setIsSubmitFocused] = useState(false);
  const [inputValues] = useState<Map<T, string>>(() => {
    const initialMap = new Map<T, string>();
    options.forEach((option) => {
      if (option.type === "input" && option.initialValue) {
        initialMap.set(option.value, option.initialValue);
      }
    });
    return initialMap;
  });

  const updateSelectedValues = useCallback(
    (values: T[] | ((prev: T[]) => T[])) => {
      const newValues = typeof values === "function" ? values(selectedValues) : values;
      setSelectedValues(newValues);
      onChange?.(newValues);
    },
    [selectedValues, onChange],
  );

  const navigation = useSelectNavigation<T>({
    visibleOptionCount,
    options,
    initialFocusValue: initialFocusLast ? options[options.length - 1]?.value : undefined,
    onFocus,
    focusValue,
  });

  const updateInputValue = useCallback(
    (value: T, inputValue: string) => {
      // Update selected values to include/exclude based on input
      updateSelectedValues((prev) => {
        if (inputValue) {
          if (!prev.includes(value)) return [...prev, value];
          return prev;
        } else {
          return prev.filter((v) => v !== value);
        }
      });
    },
    [updateSelectedValues],
  );

  useInput(
    (
      input: string,
      key: {
        upArrow?: boolean;
        downArrow?: boolean;
        return?: boolean;
        escape?: boolean;
        tab?: boolean;
        ctrl?: boolean;
        shift?: boolean;
        pageDown?: boolean;
        pageUp?: boolean;
      },
    ) => {
      const lastOptionValue = options[options.length - 1]?.value;

      // Tab / Shift+Tab — focus submit button if present.
      if (key.tab && !key.shift) {
        if (
          submitButtonText &&
          onSubmit &&
          navigation.focusedValue === lastOptionValue &&
          !isSubmitFocused
        ) {
          setIsSubmitFocused(true);
        } else if (!isSubmitFocused) {
          navigation.focusNextOption();
        }
        return;
      }
      if (key.tab && key.shift) {
        if (submitButtonText && onSubmit && isSubmitFocused) {
          setIsSubmitFocused(false);
          navigation.focusOption(lastOptionValue);
        } else {
          navigation.focusPreviousOption();
        }
        return;
      }

      // Arrow Down — move focus or jump to submit button or exit.
      if (key.downArrow) {
        if (isSubmitFocused && onDownFromLastItem) {
          onDownFromLastItem();
        } else if (
          submitButtonText &&
          onSubmit &&
          navigation.focusedValue === lastOptionValue &&
          !isSubmitFocused
        ) {
          setIsSubmitFocused(true);
        } else if (
          !submitButtonText &&
          onDownFromLastItem &&
          navigation.focusedValue === lastOptionValue
        ) {
          onDownFromLastItem();
        } else if (!isSubmitFocused) {
          navigation.focusNextOption();
        }
        return;
      }

      // Arrow Up.
      if (key.upArrow) {
        if (submitButtonText && onSubmit && isSubmitFocused) {
          setIsSubmitFocused(false);
          navigation.focusOption(lastOptionValue);
        } else if (onUpFromFirstItem && navigation.focusedValue === options[0]?.value) {
          onUpFromFirstItem();
        } else {
          navigation.focusPreviousOption();
        }
        return;
      }

      if (key.pageDown) {
        navigation.focusNextPage();
        return;
      }
      if (key.pageUp) {
        navigation.focusPreviousPage();
        return;
      }

      // Enter / Space.
      if (key.return || input === " ") {
        if (isSubmitFocused && onSubmit) {
          onSubmit(selectedValues);
          return;
        }
        if (key.return && !submitButtonText && onSubmit) {
          onSubmit(selectedValues);
          return;
        }
        if (navigation.focusedValue !== undefined) {
          const newValues = selectedValues.includes(navigation.focusedValue)
            ? selectedValues.filter((v) => v !== navigation.focusedValue)
            : [...selectedValues, navigation.focusedValue];
          updateSelectedValues(newValues);
        }
        return;
      }

      // Numeric keys (1-9).
      if (!hideIndexes && /^[0-9]+$/.test(input)) {
        const index = parseInt(input, 10) - 1;
        if (index >= 0 && index < options.length) {
          const value = options[index]!.value;
          const newValues = selectedValues.includes(value)
            ? selectedValues.filter((v) => v !== value)
            : [...selectedValues, value];
          updateSelectedValues(newValues);
        }
        return;
      }

      if (key.escape) onCancel();
    },
    { isActive: !isDisabled },
  );

  return {
    ...navigation,
    selectedValues,
    inputValues,
    isSubmitFocused,
    updateInputValue,
    onCancel,
  };
}