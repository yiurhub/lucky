/** Renders a single AskQuestion: title + 1-4 option rows.
 *  Single-select: picking immediately calls `onAnswer(label)` and the parent
 *  advances to the next tab. Multi-select: each row toggles into a Set;
 *  Enter commits a comma-joined answer and advances; Submit text in the
 *  footer reflects whether this is the final question.
 *  Key handling: ↑/↓ move the cursor (clamped), 1-9 jump, Enter picks/toggles,
 *  Esc cancels. Tab navigation between questions is owned by the parent.
 *  Ported from CC's `QuestionView.tsx` minus IDE / plan-mode / image-paste. */
import React, { useState, useEffect } from "react";
import { Box, Text, useInput } from "ink";
import { colors, glyphs } from "../../../design/tokens.js";
import { QuestionNavigationBar, type AskQuestion } from "./QuestionNavigationBar.js";

export function QuestionView({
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
  /** How many questions already have an answer; used to flip the footer copy. */
  answeredCount: number;
  onAnswer: (label: string | string[], multiSelect: boolean) => void;
  onCancel: () => void;
}) {
  const max = question.options.length;
  const multi = question.multiSelect;

  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  useEffect(() => {
    setCursor(0);
    setPicked(new Set());
  }, [question.question]);

  useInput(
    (char, key) => {
      if (key.escape) { onCancel(); return; }
      if (key.return) {
        if (multi) {
          const labels = [...picked].sort().map((i) => question.options[i].label);
          if (labels.length === 0) return;
          onAnswer(labels, true);
        } else {
          const opt = question.options[cursor];
          if (opt) onAnswer(opt.label, false);
        }
        return;
      }
      if (key.upArrow) {
        setCursor((c) => (c > 0 ? c - 1 : c));
        return;
      }
      if (key.downArrow) {
        setCursor((c) => (c < max - 1 ? c + 1 : c));
        return;
      }
      if (char >= "1" && char <= "9") {
        const n = Number(char) - 1;
        if (n < max) {
          if (multi) {
            setPicked((prev) => {
              const next = new Set(prev);
              if (next.has(n)) next.delete(n); else next.add(n);
              return next;
            });
          } else {
            onAnswer(question.options[n].label, false);
          }
        }
      }
    },
    { isActive: true },
  );

  const isLast = currentQuestionIndex === questions.length - 1;
  const submitLabel = multi ? (isLast ? "Submit" : "Next") : "Enter to select";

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

        <Box flexDirection="column" paddingLeft={1}>
          {question.options.map((opt, i) => {
            const active = i === cursor;
            const selected = multi && picked.has(i);
            const marker = active ? `${glyphs.select} ` : "  ";
            return (
              <Box key={opt.label} flexDirection="column">
                <Box>
                  <Text color={active ? colors.brand : undefined}>
                    {marker}[{i + 1}] {opt.label}
                    {multi && selected ? ` ${glyphs.ok}` : ""}
                  </Text>
                </Box>
                {opt.description ? (
                  <Box paddingLeft={6}>
                    <Text dimColor>{opt.description}</Text>
                  </Box>
                ) : null}
              </Box>
            );
          })}
        </Box>

        <Box marginTop={1} flexDirection="column">
          <Box>
            <Text dimColor>
              {multi
                ? `Space/1-9 toggle · ↑↓ move · Enter ${submitLabel.toLowerCase()} · Esc cancel · ${answeredCount}/${questions.length} answered`
                : `${submitLabel} · ↑↓ move · 1-9 pick · Esc cancel · ${answeredCount}/${questions.length} answered`}
            </Text>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
