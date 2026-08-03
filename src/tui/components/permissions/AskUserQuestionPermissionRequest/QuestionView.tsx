/** CC `QuestionView.tsx` port — single AskQuestion view. Renders the question
 *  title, navigation bar, Select/SelectMulti for the options, and a footer whose
 *  single item ("Chat about this") opens an inline free-text input that resolves
 *  the current question with the typed feedback. lucky has no standalone
 *  TextInput dep, so the input is captured straight from ink's `useInput`
 *  (printable chars accumulate, Backspace deletes, Enter sends). Sending
 *  resolves the ask with the feedback as the current question's answer — the
 *  model sees it and can re-ask or adjust — which is lucky's mapping of CC's
 *  onReject(feedback)→new-turn onto the existing ask-resume (no new resolve
 *  variant, no backend change). When an option carries a `preview`
 *  (non-multiSelect), delegates to PreviewQuestionView. Stripped vs CC:
 *  plan-mode, IDE editor, image paste, Suspense/cliHighlight. */
import React, { useCallback, useRef, useState } from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { useInput } from "ink";
import { Select, SelectMulti } from "@/tui/components/permissions/CustomSelect/index.js";
import { Divider } from "@/tui/components/design-system/Divider.js";
import { PermissionRequestTitle } from "@/tui/components/permissions/PermissionRequestTitle.js";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";
import { PreviewQuestionView } from "./PreviewQuestionView.js";
import type { QuestionState } from "./use-multiple-choice-state.js";
import { figures } from "@/tui/design/figures.js";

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
  onRespondToClaude: (feedback: string) => void;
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
  onRespondToClaude,
}: Props) {
  const [isFooterFocused, setIsFooterFocused] = useState(false);
  const [chatMode, setChatMode] = useState(false);
  const [feedback, setFeedback] = useState("");

  const handleDownFromLastItem = useCallback(() => setIsFooterFocused(true), []);
  const handleUpFromFooter = useCallback(() => setIsFooterFocused(false), []);

  const handleFocus = useCallback(
    (value: string) => {
      onTextInputFocus(value === "__other__");
    },
    [onTextInputFocus],
  );

  const exitChat = useCallback(() => {
    setChatMode(false);
    setFeedback("");
    onTextInputFocus(false);
  }, [onTextInputFocus]);

  const sendChat = useCallback(() => {
    onRespondToClaude(feedback);
    exitChat();
  }, [feedback, onRespondToClaude, exitChat]);

  const questionText = question.question;

  // Synchronous mirror of the "Other" text input. `onUpdateQuestionState`
  // dispatches a reducer (applied next render), but the multi-select fires its
  // onChange in the SAME tick as the keystroke (updateInputValue calls
  // option.onChange then updateSelectedValues), so reading textInputValue from
  // `questionStates` there lags one keystroke and loses the last char at
  // submit. The ref is updated synchronously in `otherOption.onChange`.
  // Lives ABOVE the hasAnyPreview early return — like useInput below — so
  // React's hook order is stable whether or not the current question previews.
  // Navigating preview→no-preview questions on one fiber otherwise flips the
  // hook count and throws "Rendered more hooks than during the previous render".
  const questionState = questionStates[questionText];
  const textInputRef = useRef(questionState?.textInputValue ?? "");
  const trackedQuestionRef = useRef(questionText);
  if (trackedQuestionRef.current !== questionText) {
    trackedQuestionRef.current = questionText;
    textInputRef.current = questionState?.textInputValue ?? "";
  }

  const hasAnyPreview =
    !question.multiSelect &&
    question.options.some((o) => typeof o.preview === "string" && o.preview.length > 0);

  // Footer / chat input handler — must run before the hasAnyPreview early return
  // so React's hook order is stable whether or not the current question previews.
  useInput(
    (input, key) => {
      if (chatMode) {
        if (key.return) {
          sendChat();
          return;
        }
        if (key.escape) {
          exitChat();
          return;
        }
        if (key.backspace || key.delete) {
          setFeedback((f) => f.slice(0, -1));
          return;
        }
        if (input && !key.ctrl && !key.meta && input !== "\r" && input !== "\n") {
          setFeedback((f) => f + input);
        }
        return;
      }
      if (!isFooterFocused) return;
      if (key.upArrow) {
        handleUpFromFooter();
        return;
      }
      if (key.return) {
        setChatMode(true);
        onTextInputFocus(true);
        return;
      }
      if (key.escape) {
        onCancel();
      }
    },
    { isActive: isFooterFocused || chatMode },
  );

  if (hasAnyPreview) {
    return (
      <PreviewQuestionView
        question={question}
        questions={questions}
        currentQuestionIndex={currentQuestionIndex}
        answers={answers}
        hideSubmitTab={hideSubmitTab}
        onAnswer={(q, label, textInput) => onAnswer(q, label, textInput)}
        onCancel={onCancel}
      />
    );
  }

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
      textInputRef.current = value;
      onUpdateQuestionState(questionText, { textInputValue: value }, question.multiSelect ?? false);
    },
  };

  const options = [...textOptions, otherOption];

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
        <PermissionRequestTitle title={question.question} color="text" />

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
                    ? textInputRef.current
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
                    ? textInputRef.current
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
            {chatMode ? (
              <Box flexDirection="row" gap={1}>
                <Text color="suggestion">{figures.pointer}</Text>
                <Text color="inactive">feedback: </Text>
                <Text>{feedback}</Text>
                <Text color="inactive">▏</Text>
              </Box>
            ) : (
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
            )}
          </Box>

          <Box marginTop={1}>
            <Text color="inactive" dimColor>
              {chatMode
                ? "Enter to send feedback · Backspace to delete · Esc to cancel"
                : `Enter to select · ${questions.length === 1 ? `${figures.arrowUp}/${figures.arrowDown} to navigate` : "Tab/Arrow keys to navigate"} · Esc to cancel`}
            </Text>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
