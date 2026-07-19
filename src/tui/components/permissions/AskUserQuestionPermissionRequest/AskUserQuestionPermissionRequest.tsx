/** CC `AskUserQuestionPermissionRequest.tsx` verbatim port.
 *  Orchestrates multi-question picker with Tab/Shift+Tab navigation,
 *  Submit confirmation view, and per-question state management via
 *  `useMultipleChoiceState`. Stripped: plan-mode interview, image paste,
 *  Suspense/cliHighlight, useTerminalSize chrome, convertImagesToBlocks. */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Box } from "ink";
import type { Question } from "../framework.js";
import { QuestionView } from "./QuestionView.js";
import { SubmitQuestionsView } from "./SubmitQuestionsView.js";
import { useMultipleChoiceState } from "./use-multiple-choice-state.js";

type QuestionState = {
  selectedValue?: string | string[];
  textInputValue: string;
};

type Props = {
  questions: Question[];
  onResolve: (answers: Record<string, string>) => void;
  onActiveChange?: (active: boolean) => void;
};

export function AskUserQuestionPermissionRequest({
  questions,
  onResolve,
  onActiveChange,
}: Props) {
  const state = useMultipleChoiceState();
  const {
    currentQuestionIndex,
    answers,
    questionStates,
    isInTextInput,
    nextQuestion,
    prevQuestion,
    updateQuestionState,
    setAnswer,
    setTextInputMode,
  } = state;

  useEffect(() => {
    onActiveChange?.(true);
    return () => onActiveChange?.(false);
  }, [onActiveChange]);

  const allAnswered = useMemo(
    () => questions.every((q) => q?.question && !!answers[q.question]),
    [questions, answers],
  );

  const hideSubmitTab = questions.length === 1 && !questions[0]?.multiSelect;
  const maxIndex = hideSubmitTab ? questions.length - 1 : questions.length;
  const isInSubmitView = currentQuestionIndex >= questions.length;
  const current = currentQuestionIndex < questions.length
    ? questions[currentQuestionIndex]
    : null;

  const handleTabPrev = useCallback(() => {
    if (currentQuestionIndex > 0) prevQuestion();
  }, [currentQuestionIndex, prevQuestion]);

  const handleTabNext = useCallback(() => {
    if (currentQuestionIndex < maxIndex) nextQuestion();
  }, [currentQuestionIndex, maxIndex, nextQuestion]);

  const handleUpdateQuestionState = useCallback(
    (questionText: string, updates: Partial<QuestionState>, isMultiSelect: boolean) => {
      updateQuestionState(questionText, updates, isMultiSelect);
    },
    [updateQuestionState],
  );

  const handleAnswer = useCallback(
    (questionText: string, label: string | string[], textInput?: string, shouldAdvance?: boolean) => {
      const value = Array.isArray(label) ? label.join(", ") : label;
      setAnswer(questionText, value, shouldAdvance ?? true);
    },
    [setAnswer],
  );

  const handleTextInputFocus = useCallback(
    (isInInput: boolean) => setTextInputMode(isInInput),
    [setTextInputMode],
  );

  const handleCancel = useCallback(() => onResolve({}), [onResolve]);
  const handleSubmit = useCallback(() => onResolve(answers), [onResolve, answers]);

  const answeredCount = questions.filter(
    (q) => q?.question && !!answers[q.question],
  ).length;

  if (isInSubmitView) {
    return (
      <SubmitQuestionsView
        questions={questions}
        currentQuestionIndex={currentQuestionIndex}
        answers={answers}
        allQuestionsAnswered={allAnswered}
        onFinalResponse={(value) => {
          if (value === "cancel") onResolve({});
          else onResolve(answers);
        }}
      />
    );
  }

  if (!current) return null;

  return (
    <QuestionView
      question={current}
      questions={questions}
      currentQuestionIndex={currentQuestionIndex}
      answers={answers}
      questionStates={questionStates}
      hideSubmitTab={hideSubmitTab}
      onUpdateQuestionState={handleUpdateQuestionState}
      onAnswer={handleAnswer}
      onTextInputFocus={handleTextInputFocus}
      onCancel={handleCancel}
      onSubmit={handleSubmit}
      onTabPrev={handleTabPrev}
      onTabNext={handleTabNext}
    />
  );
}