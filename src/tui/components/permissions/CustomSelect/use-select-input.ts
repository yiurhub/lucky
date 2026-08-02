import { useMemo } from "react";
import { useInput } from "ink";
import type { OptionWithDescription } from "./select.js";
import type { SelectState } from "./use-select-state.js";

export type UseSelectProps<T> = {
  isDisabled?: boolean;
  /** `true` → no Enter submit; `'numeric'` → no number-key submit (Enter still works). */
  readonly disableSelection?: boolean | "numeric";
  state: SelectState<T>;
  options: OptionWithDescription<T>[];
  isMultiSelect?: boolean;
  onUpFromFirstItem?: () => void;
  onDownFromLastItem?: () => void;
  onInputModeToggle?: (value: T) => void;
  inputValues?: Map<T, string>;
  /** Suppress arrow navigation when image-selection mode owns the keys. */
  imagesSelected?: boolean;
  /** Attempt to enter image-selection mode on DOWN. Returns true on enter. */
  onEnterImageSelection?: () => boolean;
};

/** Wires arrow/enter/escape/number keys into select state. Pure JS shim —
 *  replaces CC's `useKeybindings` + `useInput` so it works with Lucky's
 *  stock ink `useInput`. Multi-select behavior lives in
 *  `use-multi-select-state.ts`. */
export const useSelectInput = <T>({
  isDisabled = false,
  disableSelection = false,
  state,
  options,
  isMultiSelect = false,
  onUpFromFirstItem,
  onDownFromLastItem,
  onInputModeToggle,
  inputValues,
  imagesSelected = false,
  onEnterImageSelection,
}: UseSelectProps<T>) => {
  const isInInput = useMemo(() => {
    const focusedOption = options.find((opt) => opt.value === state.focusedValue);
    return focusedOption?.type === "input";
  }, [options, state.focusedValue]);

  // Lucky doesn't have useKeybinding — handle arrow/enter/escape here.
  // Stock ink `useInput` gives us the same keyboard events.
  useInput(
    (input: string, key: { upArrow?: boolean; downArrow?: boolean; return?: boolean; escape?: boolean; pageDown?: boolean; pageUp?: boolean; tab?: boolean; backspace?: boolean; delete?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean }) => {
      const focusedOption = options.find(
        (opt) => opt.value === state.focusedValue,
      );
      const currentIsInInput = focusedOption?.type === "input";

      // Handle Tab for input mode toggle.
      if (key.tab && onInputModeToggle && state.focusedValue !== undefined && !isMultiSelect) {
        onInputModeToggle(state.focusedValue);
        return;
      }

      if (currentIsInInput && !isMultiSelect) {
        // Inside an input option, navigation keys pass through to TextInput.
        // Only arrow keys retain select navigation so the user can move out.
        if (imagesSelected) return;
        if (key.downArrow) {
          if (onEnterImageSelection?.()) return;
          if (onDownFromLastItem) {
            const lastOption = options[options.length - 1];
            if (lastOption && state.focusedValue === lastOption.value) {
              onDownFromLastItem();
              return;
            }
          }
          state.focusNextOption();
          return;
        }
        if (key.upArrow) {
          if (onUpFromFirstItem && state.visibleFromIndex === 0) {
            const firstOption = options[0];
            if (firstOption && state.focusedValue === firstOption.value) {
              onUpFromFirstItem();
              return;
            }
          }
          state.focusPreviousOption();
          return;
        }
        // Input-field capture (CC `SelectInputOption` TextInput parity, minus
        // the dep): the parent owns the value via `initialValue`+`onChange`, so
        // forward each keystroke and let it re-render the new value.
        if (key.backspace || key.delete) {
          if (focusedOption?.type === "input") {
            const cur = focusedOption.initialValue ?? "";
            focusedOption.onChange(cur.slice(0, -1));
          }
          return;
        }
        if (key.return) {
          if (
            focusedOption?.type === "input" &&
            state.focusedValue !== undefined
          ) {
            const cur = focusedOption.initialValue ?? "";
            if (cur.trim() || focusedOption.allowEmptySubmitToCancel) {
              state.selectFocusedOption?.();
              state.onChange?.(state.focusedValue);
            }
          }
          return;
        }
        if (key.escape) {
          state.onCancel?.();
          return;
        }
        if (
          input &&
          !key.ctrl &&
          !key.meta &&
          !key.tab &&
          input !== "\r" &&
          input !== "\n"
        ) {
          if (focusedOption?.type === "input") {
            focusedOption.onChange((focusedOption.initialValue ?? "") + input);
          }
          return;
        }
        return;
      }

      if (key.downArrow) {
        if (onDownFromLastItem) {
          const lastOption = options[options.length - 1];
          if (lastOption && state.focusedValue === lastOption.value) {
            onDownFromLastItem();
            return;
          }
        }
        state.focusNextOption();
        return;
      }
      if (key.upArrow) {
        if (onUpFromFirstItem && state.visibleFromIndex === 0) {
          const firstOption = options[0];
          if (firstOption && state.focusedValue === firstOption.value) {
            onUpFromFirstItem();
            return;
          }
        }
        state.focusPreviousOption();
        return;
      }
      if (key.pageDown) state.focusNextPage();
      if (key.pageUp) state.focusPreviousPage();
      if (key.escape) state.onCancel?.();
      if (key.return) {
        if (disableSelection === true) return;
        if (state.focusedValue === undefined) return;
        const opt = options.find((o) => o.value === state.focusedValue);
        if (opt?.disabled === true) return;
        state.selectFocusedOption?.();
        state.onChange?.(state.focusedValue);
      }
      // Number-key selection (1-9).
      if (disableSelection !== true) {
        if (isMultiSelect && input === " " && state.focusedValue !== undefined) {
          if (focusedOption?.disabled !== true) {
            state.selectFocusedOption?.();
            state.onChange?.(state.focusedValue);
          }
        }
        if (disableSelection !== "numeric" && /^[0-9]+$/.test(input)) {
          const index = parseInt(input, 10) - 1;
          if (index >= 0 && index < state.options.length) {
            const selectedOption = state.options[index]!;
            if (selectedOption.disabled === true) return;
            if (selectedOption.type === "input") {
              const currentValue = inputValues?.get(selectedOption.value) ?? "";
              if (currentValue.trim()) {
                state.onChange?.(selectedOption.value);
                return;
              }
              if (selectedOption.allowEmptySubmitToCancel) {
                state.onChange?.(selectedOption.value);
                return;
              }
              state.focusOption(selectedOption.value);
              return;
            }
            state.onChange?.(selectedOption.value);
          }
        }
      }
    },
    { isActive: !isDisabled },
  );
};