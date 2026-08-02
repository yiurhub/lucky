import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { useSelectInput } from "./use-select-input.js";
import { useSelectState } from "./use-select-state.js";
import { figures as FIG } from "@/tui/design/figures.js";

type BaseOption<T> = {
  description?: string;
  dimDescription?: boolean;
  label: React.ReactNode;
  value: T;
  disabled?: boolean;
};

export type OptionWithDescription<T = string> =
  | (BaseOption<T> & { type?: "text" })
  | (BaseOption<T> & {
      type: "input";
      onChange: (value: string) => void;
      placeholder?: string;
      initialValue?: string;
      allowEmptySubmitToCancel?: boolean;
      showLabelWithValue?: boolean;
      labelValueSeparator?: string;
      resetCursorOnUpdate?: boolean;
    });

export type SelectProps<T> = {
  readonly isDisabled?: boolean;
  readonly disableSelection?: boolean | "numeric";
  readonly hideIndexes?: boolean;
  readonly visibleOptionCount?: number;
  readonly highlightText?: string;
  readonly options: OptionWithDescription<T>[];
  readonly defaultValue?: T;
  readonly onCancel?: () => void;
  readonly onChange?: (value: T) => void;
  readonly onFocus?: (value: T) => void;
  readonly defaultFocusValue?: T;
  readonly layout?: "compact" | "expanded" | "compact-vertical";
  readonly inlineDescriptions?: boolean;
  readonly onUpFromFirstItem?: () => void;
  readonly onDownFromLastItem?: () => void;
  readonly onInputModeToggle?: (value: T) => void;
};

function getTextContent(node: React.ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (!node) return "";
  if (Array.isArray(node)) return node.map(getTextContent).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return getTextContent(node.props.children);
  }
  return "";
}

/** Single-select list. Mirrors CC's CustomSelect/select.tsx verbatim shape
 *  (compact / expanded / compact-vertical layouts, with / without inline
 *  descriptions). Input-type options + image paste + highlightText are
 *  accepted on the type but rendered through the compact text path —
 *  Lucky's ask-tool only ever feeds text options. */
export function Select<T>({
  isDisabled = false,
  hideIndexes = false,
  visibleOptionCount = 5,
  highlightText,
  options,
  defaultValue,
  onCancel,
  onChange,
  onFocus,
  defaultFocusValue,
  layout = "compact",
  disableSelection = false,
  inlineDescriptions = false,
  onUpFromFirstItem,
  onDownFromLastItem,
  onInputModeToggle,
}: SelectProps<T>): React.ReactElement {
  const state = useSelectState<T>({
    visibleOptionCount,
    options,
    defaultValue,
    onChange,
    onCancel,
    onFocus,
    focusValue: defaultFocusValue,
  });

  useSelectInput({
    isDisabled,
    disableSelection: disableSelection || (hideIndexes ? "numeric" : false),
    state,
    options,
    isMultiSelect: false,
    onUpFromFirstItem,
    onDownFromLastItem,
    onInputModeToggle,
  });

  const styles = {
    container: () => ({ flexDirection: "column" as const }),
    highlightedText: () => ({ bold: true }),
  };

  // Expanded layout: each option on multiple lines with description below.
  if (layout === "expanded") {
    return (
      <Box {...styles.container()}>
        {state.visibleOptions.map((option, index) => {
          const i = state.visibleFromIndex + index + 1;
          const isFocused = !isDisabled && state.focusedValue === option.value;
          const isSelected = state.value === option.value;
          const isOptionDisabled = option.disabled === true;
          const optionColor = isOptionDisabled
            ? undefined
            : isSelected
              ? "success"
              : isFocused
                ? "suggestion"
                : undefined;
          let label: React.ReactNode = option.label;
          if (
            typeof option.label === "string" &&
            highlightText &&
            option.label.includes(highlightText)
          ) {
            const labelText = option.label;
            const idx = labelText.indexOf(highlightText);
            label = (
              <>
                {labelText.slice(0, idx)}
                <Text {...styles.highlightedText()}>{highlightText}</Text>
                {labelText.slice(idx + highlightText.length)}
              </>
            );
          }
          return (
            <Box
              key={String(option.value)}
              flexDirection="column"
              flexShrink={0}
            >
              <Box flexDirection="row" flexShrink={0}>
                {!hideIndexes && (
                  <Text dimColor>{`${i}.`.padEnd(2)}</Text>
                )}
                <Text
                  dimColor={isOptionDisabled}
                  color={optionColor}
                >
                  {isFocused ? `${FIG.pointer} ` : "  "}
                  {label}
                </Text>
              </Box>
              {option.description && (
                <Box paddingLeft={4}>
                  <Text dimColor={isOptionDisabled || option.dimDescription !== false}>
                    {option.description}
                  </Text>
                </Box>
              )}
              <Text> </Text>
            </Box>
          );
        })}
      </Box>
    );
  }

  const maxIndexWidth = hideIndexes ? 0 : state.options.length.toString().length;

  // Default compact layout: bullet + index + label, optional description
  // column, optional inline description suffix.
  return (
    <Box {...styles.container()}>
      {state.visibleOptions.map((option, index) => {
        const i = state.visibleFromIndex + index + 1;
        const isFocused = !isDisabled && state.focusedValue === option.value;
        const isSelected = state.value === option.value;
        const isOptionDisabled = option.disabled === true;
        let label: React.ReactNode = option.label;
        if (
          typeof option.label === "string" &&
          highlightText &&
          option.label.includes(highlightText)
        ) {
          const labelText = option.label;
          const idx = labelText.indexOf(highlightText);
          label = (
            <>
              {labelText.slice(0, idx)}
              <Text {...styles.highlightedText()}>{highlightText}</Text>
              {labelText.slice(idx + highlightText.length)}
            </>
          );
        }
        const optionColor = isOptionDisabled
          ? undefined
          : isSelected
            ? "success"
            : isFocused
              ? "suggestion"
              : undefined;
        return (
          <Box key={String(option.value)} flexDirection="row" flexShrink={0}>
            {!hideIndexes && (
              <Text dimColor>{`${i}.`.padEnd(maxIndexWidth + 2)}</Text>
            )}
            <Text
              dimColor={isOptionDisabled}
              color={optionColor}
            >
              {isFocused ? `${FIG.pointer} ` : "  "}
              {option.type === "input" ? (
                <>
                  {option.initialValue ? (
                    option.initialValue
                  ) : (
                    <Text dimColor>{option.placeholder ?? option.label}</Text>
                  )}
                  {isFocused ? "▏" : null}
                </>
              ) : (
                label
              )}
              {inlineDescriptions && option.description && (
                <Text dimColor={isOptionDisabled || option.dimDescription !== false}>
                  {" "}{option.description}
                </Text>
              )}
            </Text>
            {!inlineDescriptions && option.description && (
              <Box flexShrink={99} marginLeft={2}>
                <Text
                  dimColor={isOptionDisabled || option.dimDescription !== false}
                  color={optionColor}
                >
                  {option.description}
                </Text>
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}