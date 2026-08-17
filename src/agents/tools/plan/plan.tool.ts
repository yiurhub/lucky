// Plan-mode tools — 1:1 port of Claude Code `EnterPlanModeTool` +
// `ExitPlanModeV2Tool` (descriptions = CC `prompt.ts` verbatim, tool names
// mapped to lucky builtins). enter_plan_mode flips the agent mode to `plan`;
// exit_plan_mode is special-cased by name in the agent loop's `executeTools`
// (it must park for user approval, and tool bodies can't park — see the
// `execute.ts` header). The loop reads the plan from disk via `getPlan()`,
// parks, and flips mode back to `default` on approval. This body never runs
// directly — the throw keeps a stray invoke honest if the interception is
// ever bypassed. CC's ExitPlanMode takes no `plan` param: the model writes
// the plan to the file with the `write` tool, then calls this, which reads it
// back from disk.
import { z } from "zod";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";
import { setMode } from "@/agents/core/mode-store.js";

const ENTER_PLAN_MODE_PROMPT = `Use this tool proactively when you're about to start a non-trivial implementation task. Getting user sign-off on your approach before writing code prevents wasted effort and ensures alignment. This tool transitions you into plan mode where you can explore the codebase and design an implementation approach for user approval.

## When to Use This Tool

**Prefer using enter_plan_mode** for implementation tasks unless they're simple. Use it when ANY of these conditions apply:

1. **New Feature Implementation**: Adding meaningful new functionality
   - Example: "Add a logout button" - where should it go? What should happen on click?
   - Example: "Add form validation" - what rules? What error messages?

2. **Multiple Valid Approaches**: The task can be solved in several different ways
   - Example: "Add caching to the API" - could use Redis, in-memory, file-based, etc.
   - Example: "Improve performance" - many optimization strategies possible

3. **Code Modifications**: Changes that affect existing behavior or structure
   - Example: "Update the login flow" - what exactly should change?
   - Example: "Refactor this component" - what's the target architecture?

4. **Architectural Decisions**: The task requires choosing between patterns or technologies
   - Example: "Add real-time updates" - WebSockets vs SSE vs polling
   - Example: "Implement state management" - Redux vs Context vs custom solution

5. **Multi-File Changes**: The task will likely touch more than 2-3 files
   - Example: "Refactor the authentication system"
   - Example: "Add a new API endpoint with tests"

6. **Unclear Requirements**: You need to explore before understanding the full scope
   - Example: "Make the app faster" - need to profile and identify bottlenecks
   - Example: "Fix the bug in checkout" - need to investigate root cause

7. **User Preferences Matter**: The implementation could reasonably go multiple ways
   - If you would use ask to clarify the approach, use enter_plan_mode instead
   - Plan mode lets you explore first, then present options with context

## When NOT to Use This Tool

Only skip enter_plan_mode for simple tasks:
- Single-line or few-line fixes (typos, obvious bugs, small tweaks)
- Adding a single function with clear requirements
- Tasks where the user has given very specific, detailed instructions
- Pure research/exploration tasks (use the subagent tool with an explore agent instead)

## What Happens in Plan Mode

In plan mode, you'll:
1. Thoroughly explore the codebase using glob, grep, and read tools
2. Understand existing patterns and architecture
3. Design an implementation approach
4. Present your plan to the user for approval
5. Use ask if you need to clarify approaches
6. Exit plan mode with exit_plan_mode when ready to implement

## Examples

### GOOD - Use enter_plan_mode:
User: "Add user authentication to the app"
- Requires architectural decisions (session vs JWT, where to store tokens, middleware structure)

User: "Optimize the database queries"
- Multiple approaches possible, need to profile first, significant impact

User: "Implement dark mode"
- Architectural decision on theme system, affects many components

### BAD - Don't use enter_plan_mode:
User: "Fix the typo in the README"
- Straightforward, no planning needed

User: "Add a console.log to debug this function"
- Simple, obvious implementation

User: "What files handle routing?"
- Research task, not implementation planning`;

const EXIT_PLAN_MODE_PROMPT = `Use this tool when you are in plan mode and have finished writing your plan to the plan file and are ready for user approval.

## How This Tool Works
- You should have already written your plan to the plan file specified in the plan mode system message
- This tool does NOT take the plan content as a parameter - it will read the plan from the file you wrote
- This tool simply signals that you're done planning and ready for the user to review and approve
- The user will see the contents of your plan file when they review it

## When to Use This Tool
IMPORTANT: Only use this tool when the task requires planning the implementation steps of a task that requires writing code. For research tasks where you're gathering information, searching files, reading files or in general trying to understand the codebase - do NOT use this tool.

## Before Using This Tool
Ensure that your plan is complete and unambiguous:
- If you have unresolved questions about requirements or approach, use ask first (in earlier phases)
- Once your plan is finalized, use THIS tool to request approval

**Important:** Do NOT use ask to ask "Is this plan okay?" or "Should I proceed?" - that's exactly what THIS tool does. exit_plan_mode inherently requests user approval of your plan.`;

export const enterPlanModeTool = ToolMeta({ displayKeys: [], riskLevel: "low" })(
  lcTool(
    async () => {
      setMode("plan");
      // CC `EnterPlanModeTool.mapToolResultToToolResultBlockParam` (external,
      // non-interview) verbatim — tool names mapped to lucky builtins.
      return `Entered plan mode. You should now focus on exploring the codebase and designing an implementation approach.

In plan mode, you should:
1. Thoroughly explore the codebase to understand existing patterns
2. Identify similar features and architectural approaches
3. Consider multiple approaches and their trade-offs
4. Use ask if you need to clarify the approach
5. Design a concrete implementation strategy
6. When ready, use exit_plan_mode to present your plan for approval

Remember: DO NOT write or edit any files yet. This is a read-only exploration and planning phase.`;
    },
    {
      name: "enter_plan_mode",
      description: ENTER_PLAN_MODE_PROMPT,
      schema: z.object({}),
    },
  ),
);

export const exitPlanModeTool = ToolMeta({ displayKeys: [], riskLevel: "medium" })(
  lcTool(
    async () => {
      // Intercepted by name in the agent loop's executeTools: the loop reads
      // the plan from disk (getPlan()), parks for user approval, and flips
      // mode to `default` on allow. This body is never reached — a throw
      // keeps a stray direct invoke honest instead of silently no-op'ing if
      // the interception is ever bypassed. CC parity: the model writes the
      // plan to the file with `write`, then calls this with no arguments.
      throw new Error("exit_plan_mode is intercepted by the agent loop and must not be invoked directly.");
    },
    {
      name: "exit_plan_mode",
      description: EXIT_PLAN_MODE_PROMPT,
      schema: z.object({}),
    },
  ),
);
