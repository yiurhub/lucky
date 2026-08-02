/** CC `SubmitQuestionsView.tsx` verbatim port — final confirmation page.
 *  Shows answered questions with answers, then Select for Submit/Cancel. */
import React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { Select } from "@/tui/components/permissions/CustomSelect/index.js";
import { Divider } from "@/tui/components/design-system/Divider.js";
import { PermissionRequestTitle } from "@/tui/components/permissions/PermissionRequestTitle.js";
import { PermissionRuleExplanation } from "@/tui/components/permissions/PermissionRuleExplanation.js";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";
import { figures } from "@/tui/design/figures.js";

type Props = {
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  allQuestionsAnswered: boolean;
  /** CC: the underlying tool permission result, used by PermissionRuleExplanation
   *  to render the same rule-reason block as the ask trigger (classifier / rule /
   *  hook / safety check / working dir). lucky's stub layer returns undefined
   *  which makes the helper render nothing. */
  permissionResult?: any;
  onFinalResponse: (value: "submit" | "cancel") => void;
};

export function SubmitQuestionsView({
  questions,
  currentQuestionIndex,
  answers,
  allQuestionsAnswered,
  permissionResult,
  onFinalResponse,
}: Props) {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Divider color="inactive" />
      <Box flexDirection="column">
        <QuestionNavigationBar
          questions={questions}
          currentQuestionIndex={currentQuestionIndex}
          answers={answers}
        />
        <PermissionRequestTitle title="Review your answers" color="text" />

        {!allQuestionsAnswered && (
          <Box marginBottom={1}>
            <Text color="warning">
              {figures.warning} You have not answered all questions
            </Text>
          </Box>
        )}

        {Object.keys(answers).length > 0 && (
          <Box flexDirection="column" marginBottom={1}>
            {questions
              .filter((q: any) => q?.question && answers[q.question])
              .map((q: any) => (
                <Box key={q.question || "answer"} flexDirection="column" marginLeft={1}>
                  <Text>{figures.bullet} {q.question || "Question"}</Text>
                  <Box marginLeft={2}>
                    <Text color="success">{figures.arrowRight} {answers[q.question]}</Text>
                  </Box>
                </Box>
              ))}
          </Box>
        )}

        <PermissionRuleExplanation permissionResult={permissionResult} toolType="tool" />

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