/** Skill auto-generation — 5-stage learning loop.
 *
 *  Captures the agent's trajectory per turn (user input + tool
 *  calls + final reply) and, when the trajectory meets quality
 *  criteria, crystallises it into a reusable SKILL.md for future
 *  runs. Stages:
 *
 *    1. Tracker    — record every tool call (name/args/result/time)
 *    2. Evaluator  — gate: tool_call >= 5, success, not a duplicate
 *    3. Reflector  — LLM call: which steps were necessary / wasted,
 *                    optimal order, parallelisation opportunities
 *    4. Crystallizer — LLM call: emit a SKILL.md with frontmatter
 *                    (description, trigger keywords, ordered steps,
 *                    gotchas)
 *    5. Storage    — write to ~/.lucky/workspaces/skills/<name>/SKILL.md
 *                    (same path the existing loader discovers — the
 *                    frontmatter gets `source: auto` to distinguish)
 *
 *  All stages run fire-and-forget so the user's turn isn't blocked.
 *  Each stage is best-effort: a failure in stage N logs and yields
 *  control. Whole pipeline is gated by `config.skill.autoLearn`
 *  (default off; opt-in via `lucky skill autolearn on`) so the
 *  workspace doesn't quietly grow skill files behind the user's back.
 *
 *  Storage format matches the existing `@mcp-b/agent-skills` loader
 *  (YAML frontmatter + markdown body) so generated skills load
 *  through the same skill discovery path as hand-authored ones. */

import { mkdir, readFile, writeFile, readdir } from 'fs/promises';
import { join } from 'path';
import { loadConfig } from '@/config/index.js';
import logger from '@/utils/logger.js';
import { invoke } from '@/agents/index.js';
import { USER_SKILLS_DIR } from '@/services/skills/skill.js';

const log = logger('skill-learner');

// ── Stage 1: Tracker ───────────────────────────────────────────────

export interface ToolCall {
  name: string;
  args: unknown;
  result?: string;
  ok: boolean;
  elapsedMs: number;
}

export interface Trajectory {
  sessionId: string;
  userInput: string;
  toolCalls: ToolCall[];
  finalReply: string;
  totalTokens: number;
  success: boolean;
  startedAt: number;
  endedAt: number;
}

/** Build a Trajectory by diffing checkpoint messages around a turn.
 *  Called by the agent runtime AFTER `runMessage` completes; takes
 *  the pre/post message snapshots + the user's input string and
 *  derives which tool calls fired during the turn. No per-tool
 *  instrumentation needed — the AIMessage.tool_calls + ToolMessage
 *  pair in the checkpoint is the authoritative record. */
export function buildTrajectory(opts: {
  sessionId: string;
  userInput: string;
  preMessages: unknown[];
  postMessages: unknown[];
  startedAt: number;
  endedAt: number;
}): Trajectory {
  const { sessionId, userInput, preMessages, postMessages, startedAt, endedAt } = opts;
  const newMsgs = postMessages.slice(preMessages.length);
  const toolCalls: ToolCall[] = [];
  let totalTokens = 0;
  let finalReply = '';
  const success = true;

  // Walk new messages: AI messages contribute tool_calls, Tool
  // messages contribute results. We pair them by tool_call_id so
  // results match the call they answered.
  const resultById = new Map<string, { result: string; ok: boolean }>();
  for (const raw of newMsgs) {
    const m = raw as any;
    const cls = m?.id?.[m.id.length - 1] ?? m?.type;
    if (cls === 'ToolMessage' || cls === 'tool') {
      const tid = m?.kwargs?.tool_call_id ?? m?.tool_call_id;
      if (tid)
        {resultById.set(tid, {
          result: String(m?.kwargs?.content ?? m?.content ?? ''),
          ok: !String(m?.kwargs?.content ?? '')
            .toLowerCase()
            .startsWith('error'),
        });}
    }
  }
  for (const raw of newMsgs) {
    const m = raw as any;
    const cls = m?.id?.[m.id.length - 1] ?? m?.type;
    if (cls === 'AIMessage' || cls === 'ai') {
      const tcs = m?.kwargs?.tool_calls ?? m?.tool_calls ?? [];
      for (const tc of tcs) {
        const r = tc?.id ? resultById.get(tc.id) : undefined;
        toolCalls.push({
          name: tc?.name ?? 'unknown',
          args: tc?.args ?? {},
          result: r?.result,
          ok: r ? r.ok : true,
          elapsedMs: 0, // per-tool timing not derivable from checkpoint
        });
      }
      // Last AI message's content is the final reply.
      const content = m?.kwargs?.content ?? m?.content ?? '';
      if (typeof content === 'string' && content.length > 0) finalReply = content;
      else if (Array.isArray(content)) {
        const text = content
          .filter((b: any) => b?.type === 'text')
          .map((b: any) => b.text)
          .join('');
        if (text) finalReply = text;
      }
      const um = m?.kwargs?.usage_metadata ?? m?.usage_metadata;
      if (um?.total_tokens) totalTokens += um.total_tokens;
    }
  }

  return {
    sessionId,
    userInput,
    toolCalls,
    finalReply,
    totalTokens,
    success,
    startedAt,
    endedAt,
  };
}

/** Snapshot checkpoint message list (id-only) for diffing. Cheap —
 *  only reads the message_id array, not the full content. */
export async function snapshotMessages(sessionId: string): Promise<string[]> {
  try {
    const { loadFullMessages } = await import('@/services/session/sessions.js');
    const msgs = await loadFullMessages(sessionId);
    return msgs.map((m: any) => String(m.id));
  } catch {
    return [];
  }
}

// ── Stage 2: Evaluator ─────────────────────────────────────────────

export interface EvalResult {
  worth: boolean;
  reason: string;
  duplicateOf?: string;
}

/** Quality gate before Reflector runs (which costs two LLM calls).
 *  Criteria: tool_call >= minToolCalls (configurable), task
 *  succeeded, not a duplicate of an existing skill. The duplicate
 *  check is a cheap substring match against skill descriptions —
 *  when the trajectory's intent already exists, Reflector is
 *  skipped. */
export async function evaluate(t: Trajectory): Promise<EvalResult> {
  const minToolCalls = loadConfig().skill?.minToolCalls ?? 5;
  if (!t.success) return { worth: false, reason: 'task did not succeed' };
  if (t.toolCalls.length < minToolCalls) {
    return { worth: false, reason: `only ${t.toolCalls.length} tool calls (< ${minToolCalls})` };
  }
  // Cheap dedup: list existing skill names + first lines of frontmatter.
  // If any name appears in the user input OR the trajectory already
  // matches an existing skill's trigger keywords, skip.
  try {
    const skills = await listExistingSkills();
    const lowerInput = t.userInput.toLowerCase();
    for (const [name, desc] of skills) {
      if (
        lowerInput.includes(name.toLowerCase()) ||
        desc
          .toLowerCase()
          .split(/\s+/)
          .some((w) => w.length > 3 && lowerInput.includes(w))
      ) {
        return { worth: false, reason: `duplicate of existing skill: ${name}`, duplicateOf: name };
      }
    }
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'evaluator: skill list failed');
  }
  return { worth: true, reason: 'met criteria' };
}

async function listExistingSkills(): Promise<Array<[string, string]>> {
  try {
    const entries = await readdir(USER_SKILLS_DIR, { withFileTypes: true });
    const out: Array<[string, string]> = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      try {
        const skill = await readFile(join(USER_SKILLS_DIR, e.name, 'SKILL.md'), 'utf-8');
        // Pull the description field from frontmatter.
        const match = skill.match(/^description:\s*(.+)$/m);
        if (match) out.push([e.name, match[1]]);
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

// ── Stage 3: Reflector ─────────────────────────────────────────────

export interface Reflection {
  necessarySteps: string[];
  wastedSteps: string[];
  optimalOrder: string;
  parallelisable: boolean;
}

/** LLM-driven analysis: which tool calls were necessary, which were
 *  wasted, what's the optimal ordering. Returns structured insight
 *  the Crystallizer uses to author the skill body. */
export async function reflect(t: Trajectory): Promise<Reflection> {
  const transcript = t.toolCalls
    .map(
      (c, i) =>
        `${i + 1}. [${c.ok ? 'OK' : 'FAIL'}] ${c.name}(${JSON.stringify(c.args).slice(0, 100)}) -> ${(c.result ?? '').slice(0, 200)} (${c.elapsedMs}ms)`
    )
    .join('\n');
  const prompt =
    `Analyse this tool-call trajectory and return STRICT JSON, no prose:\n` +
    `User goal: ${t.userInput}\n` +
    `Tool calls (in order):\n${transcript}\n\n` +
    `Return a JSON object with these keys:\n` +
    `  "necessarySteps": string[]   // tool names that were required\n` +
    `  "wastedSteps": string[]      // tool names that were redundant or could be skipped\n` +
    `  "optimalOrder": string       // one-paragraph summary of the best ordering\n` +
    `  "parallelisable": boolean     // could any of these have run in parallel?\n` +
    `Only JSON, no markdown fences, no preamble.`;
  try {
    const resp = await invoke(prompt, {
      sessionId: `__reflect__${t.sessionId}`,
      unattended: true,
      streaming: false,
      system: 'You are a precise trajectory analyst. Output ONLY valid JSON, no markdown.',
    });
    const text = typeof resp === 'string' ? resp : String(resp);
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return { necessarySteps: [], wastedSteps: [], optimalOrder: '', parallelisable: false };
    return JSON.parse(match[0]);
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'reflector failed');
    return { necessarySteps: [], wastedSteps: [], optimalOrder: '', parallelisable: false };
  }
}

// Remove old duplicate throw-handling in crystallizer below

// ── Stage 4: Crystallizer ──────────────────────────────────────────

export interface SkillMd {
  name: string;
  description: string;
  triggerKeywords: string[];
  steps: string[];
  gotchas: string[];
}

/** Convert the reflection + trajectory into a reusable SKILL.md. The
 *  output is structured JSON; the Storage stage writes it as
 *  frontmatter + markdown body. */
export async function crystallize(t: Trajectory, refl: Reflection): Promise<SkillMd> {
  const transcript = t.toolCalls.map((c) => c.name).join(', ');
  const prompt =
    `Convert this trajectory into a reusable skill. Return STRICT JSON:\n` +
    `User goal: ${t.userInput}\n` +
    `Tools used: ${transcript}\n` +
    `Reflection: ${JSON.stringify(refl)}\n\n` +
    `Return a JSON object with:\n` +
    `  "name": string               // kebab-case skill name (3 words max)\n` +
    `  "description": string        // one-sentence summary\n` +
    `  "triggerKeywords": string[]  // 3-5 phrases that should trigger this skill\n` +
    `  "steps": string[]            // ordered steps the agent should follow\n` +
    `  "gotchas": string[]          // common mistakes / things to avoid\n` +
    `Only JSON, no markdown fences, no preamble.`;
  try {
    const resp = await invoke(prompt, {
      sessionId: `__crystallize__${t.sessionId}`,
      unattended: true,
      streaming: false,
      system: 'You are a precise skill author. Output ONLY valid JSON, no markdown.',
    });
    const text = typeof resp === 'string' ? resp : String(resp);
    const match = text.match(/\{[\s\S]*\}/);
    if (!match)
      {return {
        name: 'unnamed-skill',
        description: t.userInput.slice(0, 100),
        triggerKeywords: [],
        steps: [],
        gotchas: [],
      };}
    return JSON.parse(match[0]);
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'crystallizer failed');
    return {
      name: 'unnamed-skill',
      description: t.userInput.slice(0, 100),
      triggerKeywords: [],
      steps: [],
      gotchas: [],
    };
  }
}

// ── Stage 5: Storage ───────────────────────────────────────────────

/** Write the SKILL.md to ~/.lucky/workspaces/skills/<name>/ —
 *  same path the existing skill loader discovers (loadAll reads
 *  direct children of SKILLS_DIR). The `source: auto` frontmatter
 *  flag marks the skill as auto-generated so the user can tell
 *  auto-learned skills apart from hand-authored ones.
 *  Format matches the existing `@mcp-b/agent-skills` loader —
 *  YAML frontmatter + markdown body. */
export async function store(skill: SkillMd): Promise<string> {
  const dir = join(USER_SKILLS_DIR, skill.name);
  await mkdir(dir, { recursive: true });
  const frontmatter = [
    '---',
    `name: ${skill.name}`,
    `description: ${skill.description}`,
    `trigger: [${skill.triggerKeywords.map((k) => `"${k}"`).join(', ')}]`,
    'source: auto',
    '---',
  ].join('\n');
  const body = [
    `# ${skill.name}`,
    '',
    skill.description,
    '',
    '## Steps',
    '',
    ...skill.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    ...(skill.gotchas.length > 0 ? ['## Gotchas', '', ...skill.gotchas.map((g) => `- ${g}`), ''] : []),
  ].join('\n');
  const path = join(dir, 'SKILL.md');
  await writeFile(path, `${frontmatter  }\n${  body}`);
  log.info({ path, name: skill.name }, 'skill auto-generated');
  return path;
}

// ── Pipeline ───────────────────────────────────────────────────────

/** Run the full 5-stage loop on a freshly-built trajectory. Fire-and-
 *  forget from the agent runtime: pass the pre/post message
 *  snapshots and we diff them into a Trajectory, run evaluator →
 *  reflector → crystallizer → store. Returns the stored skill path
 *  on success, null when the trajectory didn't qualify or any
 *  stage failed. */
export async function runPipeline(opts: {
  sessionId: string;
  userInput: string;
  preMessages: unknown[];
  postMessages: unknown[];
  startedAt: number;
  endedAt: number;
}): Promise<string | null> {
  // Opt-in gate: only run when the user has enabled auto-learn.
  // Default off so the system doesn't quietly grow skill files
  // behind the user's back.
  if (!loadConfig().skill?.autoLearn) return null;
  const t = buildTrajectory(opts);
  const eval0 = await evaluate(t);
  if (!eval0.worth) {
    log.debug({ sessionId: t.sessionId, reason: eval0.reason }, 'skill eval: skipped');
    return null;
  }
  const refl = await reflect(t);
  if (refl.necessarySteps.length === 0) {
    log.warn({ sessionId: t.sessionId }, 'reflector returned no steps; skipping');
    return null;
  }
  const skill = await crystallize(t, refl);
  if (!skill.name || skill.name === 'unnamed-skill') {
    log.warn({ sessionId: t.sessionId }, 'crystallizer returned no name; skipping');
    return null;
  }
  return await store(skill);
}
