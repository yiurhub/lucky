/** Multi-question tab strip: one pill per question + a Submit pill at the end.
 *  Each pill shows a check glyph when answered; the active question is
 *  rendered inverted. Arrows flank the strip and dim when there's nothing to
 *  navigate to in that direction. `hideSubmitTab` collapses the strip to
 *  the questions only (auto-submit scenarios).
 *  Ported from CC's `QuestionNavigationBar.tsx` — terminal-width truncation
 *  kept as a fallback when columns is too narrow for the natural header
 *  widths. */
import React from "react";
import { Box, Text, useWindowSize } from "ink";
import { colors } from "../../../design/tokens.js";

const CHECK_DONE = "✓";
const CHECK_PENDING = "·";
const ARROW_LEFT = "←";
const ARROW_RIGHT = "→";
const TICK = "✓";

function truncate(s: string, max: number): string {
  if (max <= 0) return "";
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + "…";
}

export interface AskQuestion {
  question: string;
  header: string;
  options: { label: string; description?: string; preview?: string }[];
  multiSelect: boolean;
}

export function QuestionNavigationBar({
  questions,
  currentQuestionIndex,
  answers,
  hideSubmitTab = false,
}: {
  questions: AskQuestion[];
  currentQuestionIndex: number;
  answers: Record<string, string>;
  hideSubmitTab?: boolean;
}) {
  const { columns } = useWindowSize();

  const isSubmit = currentQuestionIndex >= questions.length;
  const onFirst = currentQuestionIndex === 0;
  const onLast = hideSubmitTab ? currentQuestionIndex >= questions.length - 1 : isSubmit;

  // Compute per-pill display text, shrinking less-important pills when the
  // natural widths overflow the terminal.
  const submitText = hideSubmitTab ? "" : ` ${TICK} Submit `;
  const chromeW = ARROW_LEFT.length + 1 + 1 + (hideSubmitTab ? 0 : submitText.length) + ARROW_RIGHT.length;
  const availableForTabs = Math.max(0, columns - chromeW);
  const checkboxW = 2;
  const padW = 2;

  const tabHeaders = questions.map((q, i) => q?.header || `Q${i + 1}`);
  const idealWidths = tabHeaders.map((h) => checkboxW + padW + h.length);
  const totalIdeal = idealWidths.reduce((s, w) => s + w, 0);

  let displayTexts: string[];
  if (totalIdeal <= availableForTabs) {
    displayTexts = tabHeaders;
  } else if (availableForTabs <= 0) {
    displayTexts = questions.map((q, i) =>
      i === currentQuestionIndex ? (q?.header || `Q${i + 1}`).slice(0, 3) : "",
    );
  } else {
    const currentHeader = tabHeaders[currentQuestionIndex] || "";
    const currentIdeal = checkboxW + padW + currentHeader.length;
    const currentTabWidth = Math.min(currentIdeal, availableForTabs / 2);
    const remainingWidth = availableForTabs - currentTabWidth;
    const otherCount = Math.max(1, questions.length - 1);
    const widthPerOther = Math.max(checkboxW + padW + 2, Math.floor(remainingWidth / otherCount));
    displayTexts = tabHeaders.map((h, i) => {
      if (i === currentQuestionIndex) {
        return truncate(h, currentTabWidth - checkboxW - padW);
      }
      return truncate(h, widthPerOther - checkboxW - padW);
    });
  }

  const hideArrows = questions.length === 1 && hideSubmitTab;

  return (
    <Box flexDirection="row" marginBottom={1}>
      {!hideArrows && (
        <Text color={onFirst ? "rgb(153,153,153)" : undefined}>
          {ARROW_LEFT}{" "}
        </Text>
      )}
      {questions.map((q, i) => {
        const selected = i === currentQuestionIndex;
        const answered = !!q?.question && !!answers[q.question];
        const checkbox = answered ? CHECK_DONE : CHECK_PENDING;
        const text = displayTexts[i] || q?.header || `Q${i + 1}`;
        return (
          <Box key={q?.question || `q-${i}`}>
            {selected ? (
              <Text backgroundColor={colors.permission} color={colors.inverseText}>
                {" "}
                {checkbox} {text}{" "}
              </Text>
            ) : (
              <Text>
                {" "}
                {checkbox} {text}{" "}
              </Text>
            )}
          </Box>
        );
      })}
      {!hideSubmitTab && (
        <Box key="submit">
          {isSubmit ? (
            <Text backgroundColor={colors.permission} color={colors.inverseText}>
              {" "}
              {TICK} Submit{" "}
            </Text>
          ) : (
            <Text>
              {" "}
              {TICK} Submit{" "}
            </Text>
          )}
        </Box>
      )}
      {!hideArrows && (
        <Text color={onLast ? "rgb(153,153,153)" : undefined}>
          {" "}
          {ARROW_RIGHT}
        </Text>
      )}
    </Box>
  );
}
