/** Reducer-backed navigation state for the multi-question picker. Ported from
 *  CC's `use-multiple-choice-state.ts`. `currentQuestionIndex` walks past the
 *  last question into a synthetic "submit" pane (count = questions.length).
 *  `setAnswer(qt, ans, true)` advances; pass `false` to flip multiselect
 *  values without jumping tabs. `isInTextInput` lets the parent suspend tab
 *  navigation while the free-text box has focus. */
import { useCallback, useReducer } from "react";

export type AnswerValue = string;

export type QuestionState = {
  selectedValue?: string | string[];
  textInputValue: string;
};

type State = {
  currentQuestionIndex: number;
  answers: Record<string, AnswerValue>;
  questionStates: Record<string, QuestionState>;
  isInTextInput: boolean;
};

type Action =
  | { type: "next-question" }
  | { type: "prev-question" }
  | {
      type: "update-question-state";
      questionText: string;
      updates: Partial<QuestionState>;
      isMultiSelect: boolean;
    }
  | {
      type: "set-answer";
      questionText: string;
      answer: string;
      shouldAdvance: boolean;
    }
  | { type: "set-text-input-mode"; isInInput: boolean };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "next-question":
      return { ...state, currentQuestionIndex: state.currentQuestionIndex + 1, isInTextInput: false };
    case "prev-question":
      return {
        ...state,
        currentQuestionIndex: Math.max(0, state.currentQuestionIndex - 1),
        isInTextInput: false,
      };
    case "update-question-state": {
      const existing = state.questionStates[action.questionText];
      const newState: QuestionState = {
        selectedValue:
          action.updates.selectedValue ??
          existing?.selectedValue ??
          (action.isMultiSelect ? [] : undefined),
        textInputValue: action.updates.textInputValue ?? existing?.textInputValue ?? "",
      };
      return {
        ...state,
        questionStates: { ...state.questionStates, [action.questionText]: newState },
      };
    }
    case "set-answer": {
      const next: State = {
        ...state,
        answers: { ...state.answers, [action.questionText]: action.answer },
      };
      return action.shouldAdvance
        ? { ...next, currentQuestionIndex: next.currentQuestionIndex + 1, isInTextInput: false }
        : next;
    }
    case "set-text-input-mode":
      return { ...state, isInTextInput: action.isInInput };
  }
}

const INITIAL_STATE: State = {
  currentQuestionIndex: 0,
  answers: {},
  questionStates: {},
  isInTextInput: false,
};

export type MultipleChoiceState = {
  currentQuestionIndex: number;
  answers: Record<string, AnswerValue>;
  questionStates: Record<string, QuestionState>;
  isInTextInput: boolean;
  nextQuestion: () => void;
  prevQuestion: () => void;
  updateQuestionState: (
    questionText: string,
    updates: Partial<QuestionState>,
    isMultiSelect: boolean,
  ) => void;
  setAnswer: (questionText: string, answer: string, shouldAdvance?: boolean) => void;
  setTextInputMode: (isInInput: boolean) => void;
};

export function useMultipleChoiceState(): MultipleChoiceState {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);

  return {
    currentQuestionIndex: state.currentQuestionIndex,
    answers: state.answers,
    questionStates: state.questionStates,
    isInTextInput: state.isInTextInput,
    nextQuestion: useCallback(() => dispatch({ type: "next-question" }), []),
    prevQuestion: useCallback(() => dispatch({ type: "prev-question" }), []),
    updateQuestionState: useCallback(
      (questionText, updates, isMultiSelect) =>
        dispatch({ type: "update-question-state", questionText, updates, isMultiSelect }),
      [],
    ),
    setAnswer: useCallback(
      (questionText, answer, shouldAdvance = true) =>
        dispatch({ type: "set-answer", questionText, answer, shouldAdvance }),
      [],
    ),
    setTextInputMode: useCallback(
      (isInInput) => dispatch({ type: "set-text-input-mode", isInInput }),
      [],
    ),
  };
}
