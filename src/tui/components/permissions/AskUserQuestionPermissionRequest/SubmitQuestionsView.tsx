/** Final confirmation pane for the multi-question picker: shows every
 *  answered question + the chosen value(s), then a Submit/Cancel menu.
 *  Walks the same `currentQuestionIndex` coordinate as the rest of the
 *  picker so the tab strip at the top still highlights the Submit tab.
 *  Ported from CC's `SubmitQuestionsView.tsx` (review page only — no
 *  per-rule permission explanation, since this dialog has its own
 *  resolution). */
import React from "react";
import { Box, Text, useInput } from "ink";
import { colors, glyphs } from "../../../design/tokens.js";
import { useFocusNav } from "../../../hooks/use-focus-nav.js";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";

export function SubmitQuestionsView({
  questions,
  currentQuestionIndex,
  answers,
  allQuestionsAnswered,
  onFinalResponse,
}: {
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  allQuestionsAnswered: boolean;
  onFinalResponse: (value: "submit" | "cancel") => void;
}) {
  const [idx] = useFocusNav(2);
  const answered = questions.filter((q) => q?.question && answers[q.question]);

  useInput(
    (_char, key) => {
      if (key.escape) { onFinalResponse("cancel"); return; }
      if (key.return) { onFinalResponse(idx === 0 ? "submit" : "cancel"); return; }
      if (_char === "y" || _char === "Y") { onFinalResponse("submit"); return; }
      if (_char === "n" || _char === "N") { onFinalResponse("cancel"); return; }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box>
        <Text dimColor>{"─".repeat(40)}</Text>
      </Box>
      <Box flexDirection="column" paddingTop={0}>
        <QuestionNavigationBar
          questions={questions}
          currentQuestionIndex={currentQuestionIndex}
          answers={answers}
        />
        <Box marginY={1}>
          <Text bold color={colors.text}>Review your answers</Text>
        </Box>

        {!allQuestionsAnswered && (
          <Box marginBottom={1}>
            <Text color={colors.warn}>
              {glyphs.err} You have not answered all questions
            </Text>
          </Box>
        )}

        {answered.length > 0 && (
          <Box flexDirection="column" marginBottom={1}>
            {answered.map((q) => (
              <Box key={q.question} flexDirection="column" paddingLeft={1}>
                <Text>
                  {glyphs.branch} {q.question}
                </Text>
                <Box paddingLeft={2}>
                  <Text color={colors.ok}>
                    {glyphs.select} {answers[q.question]}
                  </Text>
                </Box>
              </Box>
            ))}
          </Box>
        )}

        <Box>
          <Text color={colors.inactive}>Ready to submit your answers?</Text>
        </Box>
        <Box marginTop={1} flexDirection="column">
          <Box>
            <Text color={idx === 0 ? colors.brand : undefined}>
              {idx === 0 ? `${glyphs.select} ` : "  "}Submit answers (y)
            </Text>
          </Box>
          <Box>
            <Text color={idx === 1 ? colors.brand : undefined}>
              {idx === 1 ? `${glyphs.select} ` : "  "}Cancel (n)
            </Text>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
