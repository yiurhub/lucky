/** Single-question view with side-by-side preview: option list on the left,
 *  the focused option's `preview` text rendered inside a `PreviewBox` on
 *  the right. Only used when the question has any option carrying a
 *  preview (CC routes there from `QuestionView` for those cases).
 *  Ported from CC's `PreviewQuestionView.tsx` minus the notes input,
 *  plan-mode footer, IDE bindings, and the image-paste path. */
import React, { useState, useEffect } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import { colors, glyphs } from "../../../design/tokens.js";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";
import { PreviewBox } from "./PreviewBox.js";

const LEFT_PANEL_WIDTH = 30;

export function PreviewQuestionView({
  question,
  questions,
  currentQuestionIndex,
  answeredCount,
  onAnswer,
  onCancel,
}: {
  question: AskQuestion;
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answeredCount: number;
  onAnswer: (label: string) => void;
  onCancel: () => void;
}) {
  const { columns } = useWindowSize();
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    setCursor(0);
  }, [question.question]);

  const previewContent = question.options[cursor]?.preview || "No preview available";
  const previewMaxWidth = Math.max(20, columns - LEFT_PANEL_WIDTH - 4);

  useInput(
    (char, key) => {
      if (key.escape) { onCancel(); return; }
      if (key.return) {
        const opt = question.options[cursor];
        if (opt) onAnswer(opt.label);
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
          if (opt) onAnswer(opt.label);
        }
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box>
        <Text dimColor>{"─".repeat(40)}</Text>
      </Box>
      <Box flexDirection="column">
        <QuestionNavigationBar
          questions={questions}
          currentQuestionIndex={currentQuestionIndex}
          answers={{}}
          hideSubmitTab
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
                  <Text color={active ? colors.brand : undefined}>
                    {active ? `${glyphs.select} ` : "  "}
                  </Text>
                  <Text dimColor>{i + 1}.</Text>
                  <Text color={active ? colors.brand : undefined} bold={active}>
                    {" "}
                    {opt.label}
                  </Text>
                </Box>
              );
            })}
          </Box>

          <Box flexDirection="column" flexGrow={1}>
            <PreviewBox
              content={previewContent}
              maxLines={12}
              minWidth={20}
              maxWidth={previewMaxWidth}
            />
          </Box>
        </Box>

        <Box marginTop={1}>
          <Text dimColor>
            {`Enter to select · ↑/↓ to navigate · 1-9 to pick · Esc to cancel · ${answeredCount}/${questions.length} answered`}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}
