/** CC `QuestionNavigationBar.tsx` verbatim port — tab strip with checkbox
 *  indicators, width-aware truncation, Submit tab. Stripped: React Compiler
 *  cache arrays. Uses `Question` type from framework. */
import React, { useMemo } from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { useWindowSize } from "ink";
import type { Question } from "@/tui/components/permissions/framework.js";
import { figures } from "@/tui/design/figures.js";

/** Same as Question but with the `header` field used for tab display. */
export type AskQuestion = Question & { header: string };

function truncateToWidth(s: string, max: number): string {
  if (max <= 0) return "";
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + "…";
}

type Props = {
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  hideSubmitTab?: boolean;
};

export function QuestionNavigationBar({
  questions,
  currentQuestionIndex,
  answers,
  hideSubmitTab = false,
}: Props) {
  const { columns } = useWindowSize();
  const tabDisplayTexts = useMemo(() => {
    const submitText = hideSubmitTab ? "" : ` ${figures.tick} Submit `;
    const fixedWidth = 2 + 2 + (hideSubmitTab ? 0 : submitText.length);
    const availableForTabs = (columns ?? 80) - fixedWidth;

    if (availableForTabs <= 0) {
      return questions.map((q: AskQuestion, index: number) => {
        const header = q?.header || `Q${index + 1}`;
        return index === currentQuestionIndex ? header.slice(0, 3) : "";
      });
    }

    const tabHeaders = questions.map(
      (q: AskQuestion, index: number) => q?.header || `Q${index + 1}`,
    );
    const idealWidths = tabHeaders.map(
      (header: string) => 4 + header.length,
    );
    const totalIdealWidth = idealWidths.reduce(
      (sum: number, w: number) => sum + w,
      0,
    );

    if (totalIdealWidth <= availableForTabs) {
      return tabHeaders;
    }

    const currentHeader = tabHeaders[currentQuestionIndex] || "";
    const currentIdealWidth = 4 + currentHeader.length;
    const currentTabWidth = Math.min(currentIdealWidth, availableForTabs / 2);
    const remainingWidth = availableForTabs - currentTabWidth;
    const otherTabCount = Math.max(1, questions.length - 1);
    const widthPerOtherTab = Math.max(6, Math.floor(remainingWidth / otherTabCount));

    return tabHeaders.map((header: string, index: number) => {
      if (index === currentQuestionIndex) {
        const maxTextWidth = currentTabWidth - 2 - 2;
        return truncateToWidth(header, maxTextWidth);
      }
      const maxTextWidth = widthPerOtherTab - 2 - 2;
      return truncateToWidth(header, maxTextWidth);
    });
  }, [questions, currentQuestionIndex, hideSubmitTab, columns]);

  const hideArrows = questions.length === 1 && hideSubmitTab;

  return (
    <Box flexDirection="row" marginBottom={1}>
      {!hideArrows && (
        <Text color={currentQuestionIndex === 0 ? "inactive" : undefined}>
          {figures.arrowLeft}{" "}
        </Text>
      )}
      {questions.map((q: AskQuestion, index: number) => {
        const isSelected = index === currentQuestionIndex;
        const isAnswered = q?.question && !!answers[q.question];
        const checkbox = isAnswered ? figures.checkboxOn : figures.checkboxOff;
        const displayText = tabDisplayTexts[index] || q?.header || `Q${index + 1}`;
        return (
          <Box key={q?.question || `question-${index}`}>
            {isSelected ? (
              <Text backgroundColor="permission" color="inverseText">
                {" "}{checkbox} {displayText}{" "}
              </Text>
            ) : (
              <Text>
                {" "}{checkbox} {displayText}{" "}
              </Text>
            )}
          </Box>
        );
      })}
      {!hideSubmitTab && (
        <Box key="submit">
          {currentQuestionIndex === questions.length ? (
            <Text backgroundColor="permission" color="inverseText">
              {" "}{figures.tick} Submit{" "}
            </Text>
          ) : (
            <Text> {figures.tick} Submit </Text>
          )}
        </Box>
      )}
      {!hideArrows && (
        <Text color={currentQuestionIndex === questions.length ? "inactive" : undefined}>
          {" "}{figures.arrowRight}
        </Text>
      )}
    </Box>
  );
}