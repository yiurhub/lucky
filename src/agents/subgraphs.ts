import { StateGraph, Command } from "@langchain/langgraph";
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { AgentState } from "./state.js";
import type { AgentStateType } from "./state.js";
import { extractText, getMsgType, makeToolsNode, sanitizeToolMessages } from "./nodes.js";
import { filterValidMessages, repairMessageSequence } from "./message-filter.js";
import { tools } from "./tools.js";
import type { ProviderTransport } from "./transports/index.js";
import logger from "@/utils/logger.js";

const log = logger("subgraph");

/** Build the task-execution and cron-execution subgraphs.
 *
 *  Both subgraphs share the same `AgentState` shape as the main chat
 *  pipeline but bypass `callModel` — they invoke the LLM directly with
 *  `bindTools` so they can run unattended (`InvokeOptions.unattended`
 *  is true on the cron/task path). The shared `sanitizeToolMessages`
 *  guard prevents the orphaned-ToolMessage 2013 rejection from a
 *  poisoned checkpoint reaching the provider.
 *
 *  Neither subgraph installs a checkpointer or `recursionLimit` —
 *  callers (the bootstrap's task/cron invokers) own those via the
 *  RunnableConfig they pass in.
 *
 *  @param llm ChatOpenAI or ChatAnthropic instance shared with the
 *             main graph.
 *  @returns   `{ compileTask, compileCron }` — each returns a compiled
 *             `StateGraph` ready to invoke. */
export interface SubgraphNodes {
  compileTask: () => any;
  compileCron: () => any;
}

export function createSubgraphNodes(llm: any, transport: ProviderTransport): SubgraphNodes {
  /** Plan node for the task subgraph. Injects a human turn that lays
   *  out the steps before any tool calls, so the LLM's first response
   *  is a plan rather than a tool_use block. */
  async function planTask(state: AgentStateType): Promise<Partial<AgentStateType>> {
    const task = state.taskContext;
    if (!task) {
      log.warn("No task context");
      return new Command({ update: { phase: "done" as const }, goto: "__end__" }) as any;
    }
    log.info({ taskId: task.taskId, name: task.name }, "Planning task");
    const planMsg = new HumanMessage(
      `Execute this task step by step:\n**${task.name}**\n${task.description}\n\nPlan the steps, then use available tools to execute.`,
    );
    return { messages: [planMsg] };
  }

  /** Task-execution node. Runs the LLM with the live `tools` array
   *  and forwards the response. Errors land in `state.errors` and
   *  short-circuit to `phase: done` instead of bubbling. */
  async function executeStep(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const task = state.taskContext;
    const ctxMsg = new HumanMessage(
      `Continue: ${task?.name ?? "the task"}. ${task?.description ?? ""}\nIf done, summarize.`,
    );
    try {
      const llmWithTools = llm.bindTools(tools);
      // Same 2013 guard as callModel — subgraphs invoke the LLM directly
      // and would otherwise forward orphaned ToolMessages from poisoned
      // checkpoints to Anthropic.
      const esMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
      const { messages: clean } = sanitizeToolMessages(esMsgs);
      const msgs: BaseMessage[] = [...repairMessageSequence(clean), ctxMsg];
      const response = await llmWithTools.invoke(transport.prepareMessages(repairMessageSequence(msgs)), config);
      return { messages: [response] };
    } catch (e: any) {
      log.error({ err: e.message, taskId: task?.taskId }, "Task step failed");
      return { errors: [{ node: "executeStep", message: e.message, timestamp: Date.now() }], phase: "done" };
    }
  }

  /** Task-router: if the latest AIMessage declared tool_calls, go to
   *  the tools node; otherwise finish with the review step. */
  function shouldContinueTask(state: AgentStateType): string {
    const msgs: any[] = Array.isArray(state.messages) ? state.messages : [];
    const last = msgs[msgs.length - 1];
    if (last?.tool_calls?.length) return "tools";
    return "reviewTask";
  }

  /** Task-review node: emits a one-line summary of the last AI turn
   *  and ends the subgraph. */
  async function reviewTask(state: AgentStateType): Promise<Partial<AgentStateType>> {
    const rMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
    const lastAi = [...rMsgs].reverse().find((m: any) => getMsgType(m) === "ai");
    const summary = `[Task done] ${extractText(lastAi?.content || "").slice(0, 500)}`;
    log.info({ taskId: state.taskContext?.taskId }, "Task completed");
    return new Command({
      update: { phase: "done" as const, taskContext: null, messages: [new AIMessage(summary)] },
      goto: "__end__",
    }) as any;
  }

  /** Cron-context loader. Drops any prior SystemMessages and seeds a
   *  single fresh one, so a re-fired cron doesn't stack system turns
   *  on each tick. */
  async function loadContext(state: AgentStateType): Promise<Partial<AgentStateType>> {
    log.debug({ sessionId: state.sessionId }, "Cron context loaded");
    const lcMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
    const nonSystem = lcMsgs.filter((m: any) => getMsgType(m) !== "system");
    return {
      messages: [new SystemMessage({ content: "Execute this scheduled task efficiently.", id: "__cron_system__" }), ...nonSystem],
      phase: "executing",
    };
  }

  /** Cron-execution node. Same shape as `executeStep` but without
   *  the plan-then-continue human turn — cron ticks are stateless. */
  async function executeCron(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    try {
      const llmWithTools = llm.bindTools(tools);
      const ecMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
      const { messages: clean } = sanitizeToolMessages(ecMsgs);
      const response = await llmWithTools.invoke(transport.prepareMessages(repairMessageSequence(clean)), config);
      return { messages: [response] };
    } catch (e: any) {
      log.error({ err: e.message }, "Cron execution failed");
      return { errors: [{ node: "executeCron", message: e.message, timestamp: Date.now() }], phase: "done" };
    }
  }

  /** Cron-router: tools if tool_calls present, otherwise persist the
   *  result and end. */
  function shouldContinueCron(state: AgentStateType): string {
    const sccMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
    const last = sccMsgs[sccMsgs.length - 1];
    if (last?.tool_calls?.length) return "tools";
    return "saveResult";
  }

  /** Cron-result saver: emits a final AIMessage carrying the cron
   *  output (truncated to 1000 chars) and stamps `cronCompletedAt`
   *  on metadata for downstream persistence. */
  async function saveResult(state: AgentStateType): Promise<Partial<AgentStateType>> {
    const srMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
    const lastAi = [...srMsgs].reverse().find((m: any) => getMsgType(m) === "ai");
    const result = extractText(lastAi?.content || "");
    log.info("Cron completed");
    return new Command({
      update: {
        phase: "done" as const,
        messages: [new AIMessage(`[Cron] ${result.slice(0, 1000)}`)],
        metadata: { ...state.metadata, cronCompletedAt: Date.now() },
      },
      goto: "__end__",
    }) as any;
  }

  /** Compile the task executor:
   *  start → planTask → executeStep ⇄ tools → reviewTask → end. */
  function compileTask() {
    return new StateGraph(AgentState)
      .addNode("planTask", planTask)
      .addNode("executeStep", executeStep)
      .addNode("tools", makeToolsNode())
      .addNode("reviewTask", reviewTask)
      .addEdge("__start__", "planTask")
      .addEdge("planTask", "executeStep")
      .addConditionalEdges("executeStep", shouldContinueTask, { tools: "tools", reviewTask: "reviewTask" })
      .addEdge("tools", "executeStep")
      .addEdge("reviewTask", "__end__")
      .compile({ name: "taskExecutor" });
  }

  /** Compile the cron executor:
   *  start → loadContext → executeCron ⇄ tools → saveResult → end. */
  function compileCron() {
    return new StateGraph(AgentState)
      .addNode("loadContext", loadContext)
      .addNode("executeCron", executeCron)
      .addNode("tools", makeToolsNode())
      .addNode("saveResult", saveResult)
      .addEdge("__start__", "loadContext")
      .addEdge("loadContext", "executeCron")
      .addConditionalEdges("executeCron", shouldContinueCron, { tools: "tools", saveResult: "saveResult" })
      .addEdge("tools", "executeCron")
      .addEdge("saveResult", "__end__")
      .compile({ name: "cronExecutor" });
  }

  return { compileTask, compileCron };
}
