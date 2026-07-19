/** CC `PreviewQuestionView.tsx` verbatim port — side-by-side preview variant.
 *  Left panel: option list. Right panel: focused option's preview text in a
 *  bordered box. Stripped: IDE editor, image paste, Suspense/cliHighlight,
 *  useTerminalSize chrome overhead. */
import React, { useState } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";
import type { QuestionState } from "./use-multiple-choice-state.js";

const figures = { pointer: "❯" } as const;
const LEFT_PANEL_WIDTH = 30;

type Props = {
  question: AskQuestion;
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  questionStates: Record<string, QuestionState>;
  hideSubmitTab?: boolean;
  onUpdateQuestionState: (questionText: string, updates: Partial<QuestionState>, isMultiSelect: boolean) => void;
  onAnswer: (questionText: string, label: string, textInput?: string) => void;
  onTextInputFocus: (isInInput: boolean) => void;
  onCancel: () => void;
  onTabPrev?: () => void;
  onTabNext?: () => void;
};

export function PreviewQuestionView({
  question,
  questions,
  currentQuestionIndex,
  answers,
  hideSubmitTab = false,
  onAnswer,
  onCancel,
}: Props) {
  const { columns } = useWindowSize();
  const [cursor, setCursor] = useState(0);

  const previewContent = question.options[cursor]?.preview || "No preview available";
  const previewMaxWidth = Math.max(20, columns - LEFT_PANEL_WIDTH - 4);

  useInput(
    (char, key) => {
      if (key.escape) { onCancel(); return; }
      if (key.return) {
        const opt = question.options[cursor];
        if (opt) onAnswer(question.question, opt.label);
        return;
      }
      if (key.upArrow) { setCursor((c) => (c > 0 ? c - 1 : c)); return; }
      if (key.downArrow) {
        setCursor((c) => (c < question.options.length - 1 ? c + 1 : c));
        return;
      }
      if (char >= "1" && char <= "9") {
        const n = Number(char) - 1;
        if (n < question.options.length) {
          const opt = question.options[n];
          if (opt) onAnswer(question.question, opt.label);
        }
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text dimColor>{"─".repeat(40)}</Text>
      <Box flexDirection="column">
        <QuestionNavigationBar
          questions={questions}
          currentQuestionIndex={currentQuestionIndex}
          answers={answers}
          hideSubmitTab={hideSubmitTab}
        />
        <Box marginY={1}>
          <Text bold>{question.question}</Text>
        </Box>

        <Box flexDirection="row" gap={2}>
          <Box flexDirection="column" width={LEFT_PANEL_WIDTH}>
            {question.options.map((opt, i) => {
              const active = i === cursor;
              return (
                <Box key={opt.label} flexDirection="row">
                  <Text color={active ? "suggestion" : undefined}>
                    {active ? `${figures.pointer} ` : "  "}
                  </Text>
                  <Text dimColor>{i + 1}.</Text>
                  <Text color={active ? "suggestion" : undefined} bold={active}>
                    {" "}
                    {opt.label}
                  </Text>
                </Box>
              );
            })}
          </Box>

          <Box flexDirection="column" flexGrow={1}>
            <Box
              borderColor="inactive"
              borderStyle="round"
              flexDirection="column"
              paddingX={1}
              paddingY={0}
              minHeight={previewMaxWidth}
            >
              <Text>{previewContent}</Text>
            </Box>
          </Box>
        </Box>

        <Box marginTop={1}>
          <Text dimColor>
            Enter to select · ↑/↓ to navigate · 1-9 to pick · Esc to cancel
          </Text>
        </Box>
      </Box>
    </Box>
  );
}