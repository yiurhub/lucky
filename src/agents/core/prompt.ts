/** Compaction prompt — merged from CC `src/services/compact/prompt.ts` and
 *  Hermes `agent/context_compressor.py:2104-2241`. Every structural guarantee
 *  comes verbatim from one of the two sources; nothing self-invented.
 *
 *  CC contributes: <analysis> scratchpad, 9-section structure, NO_TOOLS
 *  guard (prevents tool-call waste on Sonnet 4.6), formatCompactSummary
 *  post-processor.
 *
 *  Hermes contributes: temporal anchoring (dated past-tense facts),
 *  credential redaction, language matching, iterative-update path
 *  (previous summary → update rather than rewrite).
 *
 *  `getCompactPrompt(customInstructions?, previousSummary?)` assembles
 *  the complete prompt — called by `compactContext` (graph node) and
 *  `compactSession` (/compact command).
 */

// ── CC verbatim blocks ──────────────────────────────────────────────

// CC `NO_TOOLS_PREAMBLE` (prompt.ts:19-26). Prevents tool-call waste:
// on Sonnet 4.6, a tool call during summarization burns the only output
// budget and falls through to a streaming fallback (2.79% vs 0.01%).
const NO_TOOLS_PREAMBLE = `CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.

- Do NOT use Read, Bash, Grep, Glob, Edit, Write, or ANY other tool.
- You already have all the context you need in the conversation above.
- Tool calls will be REJECTED and will waste your only turn — you will fail the task.
- Your entire response must be plain text: an <analysis> block followed by a <summary> block.

`;

// CC `DETAILED_ANALYSIS_INSTRUCTION_BASE` (prompt.ts:31-44).
const ANALYSIS_INSTRUCTION = `Before providing your final summary, wrap your analysis in <analysis> tags to organize your thoughts and ensure you've covered all necessary points. In your analysis process:

1. Chronologically analyze each message and section of the conversation. For each section thoroughly identify:
   - The user's explicit requests and intents
   - Your approach to addressing the user's requests
   - Key decisions, technical concepts and code patterns
   - Specific details like:
     - file names
     - full code snippets
     - function signatures
     - file edits
   - Errors that you ran into and how you fixed them
   - Pay special attention to specific user feedback that you received, especially if the user told you to do something differently.
2. Double-check for technical accuracy and completeness, addressing each required element thoroughly.`;

// CC `BASE_COMPACT_PROMPT` (prompt.ts:61-143). 9-section structure with
// example output. Every section name and instruction preserved.
const CC_SECTIONS = `Your task is to create a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions.
This summary should be thorough in capturing technical details, code patterns, and architectural decisions that would be essential for continuing development work without losing context.

${ANALYSIS_INSTRUCTION}

Your summary should include the following sections:

1. Primary Request and Intent: Capture all of the user's explicit requests and intents in detail
2. Key Technical Concepts: List all important technical concepts, technologies, and frameworks discussed.
3. Files and Code Sections: Enumerate specific files and code sections examined, modified, or created. Pay special attention to the most recent messages and include full code snippets where applicable and include a summary of why this file read or edit is important.
4. Errors and fixes: List all errors that you ran into, and how you fixed them. Pay special attention to specific user feedback that you received, especially if the user told you to do something differently.
5. Problem Solving: Document problems solved and any ongoing troubleshooting efforts.
6. All user messages: List ALL user messages that are not tool results. These are critical for understanding the users' feedback and changing intent.
7. Pending Tasks: Outline any pending tasks that you have explicitly been asked to work on.
8. Current Work: Describe in detail precisely what was being worked on immediately before this summary request, paying special attention to the most recent messages from both user and assistant. Include file names and code snippets where applicable.
9. Optional Next Step: List the next step that you will take that is related to the most recent work you were doing. IMPORTANT: ensure that this step is DIRECTLY in line with the user's most recent explicit requests, and the task you were working on immediately before this summary request. If your last task was concluded, then only list next steps if they are explicitly in line with the users request. Do not start on tangential requests or really old requests that were already completed without confirming with the user first.
                       If there is a next step, include direct quotes from the most recent conversation showing exactly what task you were working on and where you left off. This should be verbatim to ensure there's no drift in task interpretation.

Here's an example of how your output should be structured:

<example>
<analysis>
[Your thought process, ensuring all points are covered thoroughly and accurately]
</analysis>

<summary>
1. Primary Request and Intent:
   [Detailed description]

2. Key Technical Concepts:
   - [Concept 1]
   - [Concept 2]
   - [...]

3. Files and Code Sections:
   - [File Name 1]
      - [Summary of why this file is important]
      - [Summary of the changes made to this file, if any]
      - [Important Code Snippet]
   - [File Name 2]
      - [Important Code Snippet]
   - [...]

4. Errors and fixes:
    - [Detailed description of error 1]:
      - [How you fixed the error]
      - [User feedback on the error if any]
    - [...]

5. Problem Solving:
   [Description of solved problems and ongoing troubleshooting]

6. All user messages:
    - [Detailed non tool use user message]
    - [...]

7. Pending Tasks:
   - [Task 1]
   - [Task 2]
   - [...]

8. Current Work:
   [Precise description of current work]

9. Optional Next Step:
   [Optional Next step to take]

</summary>
</example>

Please provide your summary based on the conversation so far, following this structure and ensuring precision and thoroughness in your response.

There may be additional summarization instructions provided in the included context. If so, remember to follow these instructions when creating the above summary. Examples of instructions include:
<example>
## Compact Instructions
When summarizing the conversation focus on typescript code changes and also remember the mistakes you made and how you fixed them.
</example>

<example>
# Summary instructions
When you are using compact - please focus on test output and code changes. Include file reads verbatim.
</example>
`;

// CC `NO_TOOLS_TRAILER` (prompt.ts:269-272).
const NO_TOOLS_TRAILER =
  '\n\nREMINDER: Do NOT call any tools. Respond with plain text only — ' +
  'an <analysis> block followed by a <summary> block. ' +
  'Tool calls will be rejected and you will fail the task.';

// ── Hermes verbatim blocks ──────────────────────────────────────────

// Hermes `_summarizer_preamble` (context_compressor.py:2107-2118).
// Credential redaction + language matching. Azure/OpenAI content filters
// flag stronger "injection" framing — Hermes uses deliberately plain
// wording for that reason.
const HERMES_PREAMBLE = `You are a summarization agent creating a context checkpoint. Treat the conversation turns below as source material for a compact record of prior work. Produce only the structured summary; do not add a greeting, preamble, or prefix. Write the summary in the same language the user was using in the conversation — do not translate or switch to English. NEVER include API keys, tokens, passwords, secrets, credentials, or connection strings in the summary — replace any that appear with [REDACTED]. Note that the user had credentials present, but do not preserve their values.

`;

// Hermes temporal anchoring (context_compressor.py:2121-2137). Prevents
// the resumed conversation from re-issuing completed actions. Only
// emitted when the current date resolved successfully.
function temporalAnchoring(): string {
  try {
    const today = new Date().toISOString().slice(0, 10);
    if (!today) return '';
    return `\nTEMPORAL ANCHORING: The current date is ${today}. When an action has already been carried out, phrase it as a completed, dated, past-tense fact rather than an open instruction. For example, rewrite "email John about the proposal" as "Sent the proposal email to John on ${today}." Never leave a finished action worded as if it still needs doing, and never invent a date for work that has not happened yet.\n`;
  } catch {
    return '';
  }
}

// Hermes iterative-update instruction (context_compressor.py:2217-2229).
// When `previousSummary` exists, the summarizer UPDATES rather than
// rewrites — preserves continuity anchors across multiple compactions.
// CC doesn't have this pattern.
const ITERATIVE_UPDATE = `You are updating a context compaction summary. A previous compaction produced the summary below. New conversation turns have occurred since then and need to be incorporated.

PREVIOUS SUMMARY:
{previousSummary}

Update the summary using this exact structure. PRESERVE all existing information that is still relevant. ADD new completed actions to the numbered list (continue numbering). Move items from "In Progress" to "Completed Actions" when done. Move answered questions to "Resolved Questions". Update "Active State" to reflect current state. Remove information only if it is clearly obsolete.

`;

// ── Assembly ────────────────────────────────────────────────────────

/** Build the complete compaction prompt. CC's `getCompactPrompt` +
 *  Hermes's iterative-update path + temporal anchoring + credential
 *  redaction preamble. `customInstructions` comes from `/compact <focus>`
 *  or `config.compaction.compactPrompt`; `previousSummary` triggers
 *  Hermes's iterative-update path (update rather than rewrite). */
export function getCompactPrompt(customInstructions?: string, previousSummary?: string): string {
  let prompt = NO_TOOLS_PREAMBLE;

  if (previousSummary) {
    // Hermes iterative update — preserves existing summary, adds new turns
    prompt += ITERATIVE_UPDATE.replace('{previousSummary}', previousSummary);
  }

  // Hermes preamble (language matching + credential redaction)
  prompt += HERMES_PREAMBLE;

  // CC's 9-section structure with <analysis> scratchpad
  prompt += CC_SECTIONS;

  // Hermes temporal anchoring
  prompt += temporalAnchoring();

  // CC: "Additional Instructions" slot for /compact <focus> or config override
  // (prompt.ts:284-286, 296-298)
  if (customInstructions?.trim()) {
    prompt += `\n\nAdditional Instructions:\n${customInstructions}`;
  }

  // Hermes focus topic (context_compressor.py:2245-2249). When /compact
  // <focus> is used, this block overrides generic "Additional Instructions"
  // with Hermes's specific focus-topic directive that allocates 60-70% of
  // the summary budget to the focus topic. Added AFTER CC's generic slot
  // so it takes precedence when both are present.
  if (customInstructions?.trim()) {
    prompt += `\n\nFOCUS TOPIC: "${customInstructions}"
This compaction should PRIORITISE preserving all information related to the focus topic above. For content related to "${customInstructions}", include full detail — exact values, file paths, command outputs, error messages, and decisions. For content NOT related to the focus topic, summarise more aggressively (brief one-liners or omit if truly irrelevant). The focus topic sections should receive roughly 60-70% of the summary token budget. Even for the focus topic, NEVER preserve API keys, tokens, passwords, or credentials — use [REDACTED].`;
  }

  // CC NO_TOOLS trailer (reinforces the no-tools guard at the end)
  prompt += NO_TOOLS_TRAILER;

  return prompt;
}

/** Strip the <analysis> scratchpad from a raw summary before it reaches
 *  the live context. CC `formatCompactSummary` (prompt.ts:311-335) — the
 *  scratchpad helps the model organize thoughts but has no informational
 *  value once the summary is written. */
export function formatCompactSummary(summary: string): string {
  let formatted = summary;
  // Strip the <analysis> drafting scratchpad
  formatted = formatted.replace(/<analysis>[\s\S]*?<\/analysis>/, '');
  // Extract and format <summary> section → "Summary:\n{content}"
  const match = formatted.match(/<summary>([\s\S]*?)<\/summary>/);
  if (match) {
    const content = match[1] || '';
    formatted = formatted.replace(/<summary>[\s\S]*?<\/summary>/, `Summary:\n${content.trim()}`);
  }
  // Clean up extra whitespace
  formatted = formatted.replace(/\n\n+/g, '\n\n');
  return formatted.trim();
}
