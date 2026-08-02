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
  const [inputValues, setInputValues] = useState<Map<T, string>>(() => {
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
      setInputValues((prev) => {
        const next = new Map(prev);
        next.set(value, inputValue);
        return next;
      });
      const option = options.find((opt) => opt.value === value);
      if (option && option.type === "input") {
        option.onChange(inputValue);
      }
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
    [options, updateSelectedValues],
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
        backspace?: boolean;
        delete?: boolean;
        ctrl?: boolean;
        meta?: boolean;
        shift?: boolean;
        pageDown?: boolean;
        pageUp?: boolean;
      },
    ) => {
      const lastOptionValue = options[options.length - 1]?.value;

      // Tab/Shift+Tab are NOT handled here: the parent AskUserQuestion picker
      // owns them for cross-question switching (CC `tabs:next`/`tabs:previous`).
      // Lucky has no keybinding context-priority/stopImmediatePropagation, so if
      // this child also consumed Tab it would double-fire and skip the submit
      // button. Reach the submit button with Down-arrow from the last option.

      // Input-field capture (CC SelectInputOption TextInput parity): type into
      // the focused input option. Nav/Enter/Escape fall through to the handlers
      // below so the user can still move, toggle-select, and cancel.
      const focusedOption = options.find(
        (opt) => opt.value === navigation.focusedValue,
      );
      if (
        focusedOption?.type === "input" &&
        navigation.focusedValue !== undefined
      ) {
        const fv = navigation.focusedValue;
        if (key.backspace || key.delete) {
          const cur = inputValues.get(fv) ?? focusedOption.initialValue ?? "";
          updateInputValue(fv, cur.slice(0, -1));
          return;
        }
        if (
          input &&
          !key.ctrl &&
          !key.meta &&
          !key.tab &&
          !key.return &&
          !key.escape &&
          !key.upArrow &&
          !key.downArrow &&
          !key.pageUp &&
          !key.pageDown &&
          input !== "\r" &&
          input !== "\n"
        ) {
          const cur = inputValues.get(fv) ?? focusedOption.initialValue ?? "";
          updateInputValue(fv, cur + input);
          return;
        }
        // nav/enter/escape fall through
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