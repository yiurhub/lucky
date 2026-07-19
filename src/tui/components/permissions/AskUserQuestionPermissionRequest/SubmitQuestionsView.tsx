/** CC `SubmitQuestionsView.tsx` verbatim port — final confirmation page.
 *  Shows answered questions with answers, then Select for Submit/Cancel. */
import React from "react";
import { Box, Text } from "ink";
import { Select } from "../CustomSelect/index.js";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";

const figures = { bullet: "●" } as const;

type Props = {
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  allQuestionsAnswered: boolean;
  onFinalResponse: (value: "submit" | "cancel") => void;
};

export function SubmitQuestionsView({
  questions,
  currentQuestionIndex,
  answers,
  allQuestionsAnswered,
  onFinalResponse,
}: Props) {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text dimColor>{"─".repeat(40)}</Text>
      <Box flexDirection="column" borderTop borderColor="inactive" paddingTop={0}>
        <QuestionNavigationBar
          questions={questions}
          currentQuestionIndex={currentQuestionIndex}
          answers={answers}
        />
        <Box marginY={1}>
          <Text bold color="text">Review your answers</Text>
        </Box>

        {!allQuestionsAnswered && (
          <Box marginBottom={1}>
            <Text color="warning">
              {"⚠"} You have not answered all questions
            </Text>
          </Box>
        )}

        {Object.keys(answers).length > 0 && (
          <Box flexDirection="column" marginBottom={1}>
            {questions
              .filter((q: any) => q?.question && answers[q.question])
              .map((q: any) => {
                const answer = answers[q.question];
                return (
                  <Box key={q.question || "answer"} flexDirection="column" marginLeft={1}>
                    <Text>{figures.bullet} {q.question || "Question"}</Text>
                    <Box marginLeft={2}>
                      <Text color="success">→ {answer}</Text>
                    </Box>
                  </Box>
                );
              })}
          </Box>
        )}

        <Text color="inactive">Ready to submit your answers?</Text>

        <Box marginTop={1}>
          <Select
            options={[
              { type: "text" as const, label: "Submit answers", value: "submit" },
              { type: "text" as const, label: "Cancel", value: "cancel" },
            ]}
            onChange={(value: string) => onFinalResponse(value as "submit" | "cancel")}
            onCancel={() => onFinalResponse("cancel")}
          />
        </Box>
      </Box>
    </Box>
  );
}