/** Preview variant of the single-question view: shown when at least one option
 *  carries a `preview` (non-multiSelect only — the same gate CC uses in
 *  QuestionView's `hasAnyPreview`). Left column lists the options with the
 *  focused one pointed; right column renders the focused option's preview in a
 *  bordered `PreviewBox`. Not a verbatim CC body (CC's preview view pulls in the
 *  plan-mode footer / Suspense / cliHighlight subsystems lucky deliberately
 *  strips), but keeps the same left/right layout, pointer-focus UX, and box
 *  rendering. Up/down moves focus, Enter selects, Esc cancels. */
import React, { useState } from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { useInput, useWindowSize } from "ink";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";
import { PreviewBox } from "./PreviewBox.js";
import { Divider } from "@/tui/components/design-system/Divider.js";
import { PermissionRequestTitle } from "@/tui/components/permissions/PermissionRequestTitle.js";
import { figures } from "@/tui/design/figures.js";

const LEFT_PANEL_WIDTH = 30;
const PREVIEW_GAP = 4;

type Props = {
  question: AskQuestion;
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  hideSubmitTab?: boolean;
  onAnswer: (questionText: string, label: string | string[], textInput?: string) => void;
  onCancel: () => void;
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
  const [focused, setFocused] = useState(0);
  const options = question.options ?? [];
  const focusedOption = options[Math.min(focused, options.length - 1)];
  const previewContent = focusedOption?.preview ?? "(no preview)";

  useInput((_input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }
    if (key.return) {
      const opt = options[focused];
      if (opt) onAnswer(question.question, opt.label);
      return;
    }
    if (key.upArrow) {
      setFocused((f) => (f > 0 ? f - 1 : f));
      return;
    }
    if (key.downArrow) {
      setFocused((f) => (f < options.length - 1 ? f + 1 : f));
    }
  });

  const previewMaxWidth = Math.max(
    20,
    (columns ?? 80) - LEFT_PANEL_WIDTH - PREVIEW_GAP - 4,
  );

  return (
    <Box flexDirection="column">
      <Box marginTop={-1}>
        <Divider color="inactive" />
      </Box>
      <QuestionNavigationBar
        questions={questions}
        currentQuestionIndex={currentQuestionIndex}
        answers={answers}
        hideSubmitTab={hideSubmitTab}
      />
      <PermissionRequestTitle title={question.question} color="text" />
      <Box flexDirection="row" gap={PREVIEW_GAP} marginTop={1}>
        <Box flexDirection="column" width={LEFT_PANEL_WIDTH}>
          {options.map((opt, i) => {
            const isFocused = i === focused;
            // CC `PreviewQuestionView` parity: focus (▶ suggestion, bold) is the
            // option being previewed; selection (✔ success) is the committed
            // answer for this question — they're distinct (you can preview
            // several before Enter commits one).
            const isSelected = opt.label === answers[question.question];
            return (
              <Box key={opt.label || `opt-${i}`} flexDirection="row">
                <Text color={isFocused ? "suggestion" : undefined}>{isFocused ? figures.pointer : " "}</Text>
                <Text dimColor> {i + 1}.</Text>
                <Text color={isSelected ? "success" : isFocused ? "suggestion" : undefined} bold={isFocused}>
                  {" "}{opt.label}
                </Text>
                {isSelected && <Text color="success"> {figures.tick}</Text>}
              </Box>
            );
          })}
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <PreviewBox content={previewContent} minWidth={20} maxWidth={previewMaxWidth} />
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text color="inactive" dimColor>
          Enter to select{" · "}{figures.arrowUp}/{figures.arrowDown} to navigate{" · Esc to cancel"}
        </Text>
      </Box>
    </Box>
  );
}
