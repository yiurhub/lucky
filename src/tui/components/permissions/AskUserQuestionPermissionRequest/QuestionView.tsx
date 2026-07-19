/** CC `QuestionView.tsx` verbatim port — single AskQuestion view.
 *  Renders question title, navigation bar, Select/SelectMulti for options,
 *  and footer ("N. Chat about this"). Stripped: plan-mode, IDE editor,
 *  image paste, Suspense/cliHighlight. */
import React, { useCallback, useState } from "react";
import { Box, Text, useInput } from "ink";
import { Select, SelectMulti } from "../CustomSelect/index.js";
import { Divider } from "../../design-system/Divider.js";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";
import type { QuestionState } from "./use-multiple-choice-state.js";

const figures = { pointer: "❯" } as const;

type Props = {
  question: AskQuestion;
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  questionStates: Record<string, QuestionState>;
  hideSubmitTab?: boolean;
  onUpdateQuestionState: (questionText: string, updates: Partial<QuestionState>, isMultiSelect: boolean) => void;
  onAnswer: (questionText: string, label: string | string[], textInput?: string, shouldAdvance?: boolean) => void;
  onTextInputFocus: (isInInput: boolean) => void;
  onCancel: () => void;
  onSubmit: () => void;
  onTabPrev?: () => void;
  onTabNext?: () => void;
};

export function QuestionView({
  question,
  questions,
  currentQuestionIndex,
  answers,
  questionStates,
  hideSubmitTab = false,
  onUpdateQuestionState,
  onAnswer,
  onTextInputFocus,
  onCancel,
  onSubmit,
}: Props) {
  const [isFooterFocused, setIsFooterFocused] = useState(false);

  const handleDownFromLastItem = useCallback(() => setIsFooterFocused(true), []);
  const handleUpFromFooter = useCallback(() => setIsFooterFocused(false), []);

  const handleFocus = useCallback(
    (value: string) => {
      onTextInputFocus(value === "__other__");
    },
    [onTextInputFocus],
  );

  const questionText = question.question;
  const questionState = questionStates[questionText];

  const textOptions = question.options.map((opt) => ({
    type: "text" as const,
    value: opt.label,
    label: opt.label,
    description: opt.description,
  }));

  const otherOption = {
    type: "input" as const,
    value: "__other__",
    label: "Other",
    placeholder: question.multiSelect ? "Type something" : "Type something.",
    initialValue: questionState?.textInputValue ?? "",
    onChange: (value: string) => {
      onUpdateQuestionState(questionText, { textInputValue: value }, question.multiSelect ?? false);
    },
  };

  const options = [...textOptions, otherOption];

  // Footer keyboard handler when footer is focused
  useInput(
    (_input, key) => {
      if (!isFooterFocused) return;
      if (key.upArrow || key.escape) { handleUpFromFooter(); return; }
      if (key.return) { onSubmit(); }
    },
    { isActive: isFooterFocused },
  );

  return (
    <Box flexDirection="column" marginTop={0}>
      <Box marginTop={-1}>
        <Divider color="inactive" />
      </Box>
      <Box flexDirection="column" paddingTop={0}>
        <QuestionNavigationBar
          questions={questions}
          currentQuestionIndex={currentQuestionIndex}
          answers={answers}
          hideSubmitTab={hideSubmitTab}
        />
        <Box marginY={1}>
          <Text bold>{question.question}</Text>
        </Box>

        <Box flexDirection="column" minHeight={undefined}>
          <Box marginTop={1}>
            {question.multiSelect ? (
              <SelectMulti
                key={question.question}
                options={options}
                defaultValue={questionStates[question.question]?.selectedValue as string[] | undefined}
                onChange={(values: string[]) => {
                  onUpdateQuestionState(questionText, { selectedValue: values }, true);
                  const textInput = values.includes("__other__")
                    ? questionStates[questionText]?.textInputValue
                    : undefined;
                  const finalValues = values
                    .filter((v) => v !== "__other__")
                    .concat(textInput ? [textInput] : []);
                  onAnswer(questionText, finalValues, undefined, false);
                }}
                onFocus={handleFocus}
                onCancel={onCancel}
                submitButtonText={currentQuestionIndex === questions.length - 1 ? "Submit" : "Next"}
                onSubmit={onSubmit}
                onDownFromLastItem={handleDownFromLastItem}
                isDisabled={isFooterFocused}
              />
            ) : (
              <Select
                key={question.question}
                options={options}
                defaultValue={questionStates[question.question]?.selectedValue as string | undefined}
                onChange={(value: string) => {
                  onUpdateQuestionState(questionText, { selectedValue: value }, false);
                  const textInput = value === "__other__"
                    ? questionStates[questionText]?.textInputValue
                    : undefined;
                  onAnswer(questionText, value, textInput);
                }}
                onFocus={handleFocus}
                onCancel={onCancel}
                onDownFromLastItem={handleDownFromLastItem}
                isDisabled={isFooterFocused}
                layout="compact-vertical"
              />
            )}
          </Box>

          <Box flexDirection="column">
            <Divider color="inactive" />
            <Box flexDirection="row" gap={1}>
              {isFooterFocused ? (
                <Text color="suggestion">{figures.pointer}</Text>
              ) : (
                <Text> </Text>
              )}
              <Text color={isFooterFocused ? "suggestion" : undefined}>
                {options.length + 1}. Chat about this
              </Text>
            </Box>
          </Box>

          <Box marginTop={1}>
            <Text color="inactive" dimColor>
              Enter to select{" · "}
              {questions.length === 1 ? "↑/↓ to navigate" : "Tab/Arrow keys to navigate"}
              {" · Esc to cancel"}
            </Text>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}