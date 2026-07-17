/** Top-level orchestrator for the multi-question picker.
 *  Renders the active question (regular or side-by-side preview) with tab
 *  navigation; once the user walks past the last tab it lands on the
 *  `SubmitQuestionsView` confirmation; Enter submits the full answers
 *  map. Cancel resolves with an empty object so the parent knows the
 *  user backed out.
 *  Ported from CC's `AskUserQuestionPermissionRequest.tsx` minus IDE,
 *  plan-mode interview, image paste, and the worker-badge integrations. */
import React, { useEffect, useMemo } from "react";
import { Box, useInput } from "ink";
import { useMultipleChoiceState } from "./use-multiple-choice-state.js";
import { QuestionView } from "./QuestionView.js";
import { PreviewQuestionView } from "./PreviewQuestionView.js";
import { SubmitQuestionsView } from "./SubmitQuestionsView.js";
import type { AskQuestion } from "./QuestionNavigationBar.js";

export { type AskQuestion } from "./QuestionNavigationBar.js";

export function AskUserQuestionPermissionRequest({
  questions,
  onResolve,
  onActiveChange,
}: {
  questions: AskQuestion[];
  onResolve: (answers: Record<string, string>) => void;
  onActiveChange?: (active: boolean) => void;
}) {
  const state = useMultipleChoiceState();
  const { currentQuestionIndex, answers, setAnswer } = state;

  useEffect(() => {
    onActiveChange?.(true);
    return () => onActiveChange?.(false);
  }, [onActiveChange]);

  const allAnswered = useMemo(
    () => questions.every((q) => q?.question && answers[q.question] != null),
    [questions, answers],
  );

  // Hide the Submit tab when there's exactly one question and it's
  // single-select (auto-submit on pick — like CC).
  const hideSubmitTab = questions.length === 1 && !questions[0]?.multiSelect;
  const maxIndex = hideSubmitTab ? questions.length - 1 : questions.length;
  const isOnSubmit = currentQuestionIndex >= questions.length;
  const current = currentQuestionIndex < questions.length ? questions[currentQuestionIndex] : null;
  const currentHasPreview = !!current && !current.multiSelect && current.options.some((o) => o.preview);
  const answeredCount = questions.filter((q) => q?.question && answers[q.question] != null).length;

  useInput(
    (_char, key) => {
      // Tab / Shift+Tab walk between question tabs (and onto Submit tab).
      // Suspended on the submit view so OptionList owns the keys.
      if (isOnSubmit) return;
      if (key.tab && key.shift) { state.prevQuestion(); return; }
      if (key.tab) {
        if (currentQuestionIndex < maxIndex) state.nextQuestion();
      }
    },
    { isActive: true },
  );

  if (isOnSubmit) {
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

  const handleAnswer = (label: string | string[], multiSelect: boolean) => {
    const value = Array.isArray(label) ? label.join(", ") : label;
    const isLast = currentQuestionIndex === questions.length - 1;
    const shouldAdvance = !(multiSelect && !isLast);
    setAnswer(current.question, value, shouldAdvance);
  };

  if (currentHasPreview) {
    return (
      <PreviewQuestionView
        question={current}
        questions={questions}
        currentQuestionIndex={currentQuestionIndex}
        answeredCount={answeredCount}
        onAnswer={(label) => handleAnswer(label, false)}
        onCancel={() => onResolve({})}
      />
    );
  }

  return (
    <QuestionView
      question={current}
      questions={questions}
      currentQuestionIndex={currentQuestionIndex}
      answeredCount={answeredCount}
      onAnswer={handleAnswer}
      onCancel={() => onResolve({})}
    />
  );
}
