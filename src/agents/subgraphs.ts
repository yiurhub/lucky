import { StateGraph, Command } from "@langchain/langgraph";
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { AgentState } from "./state.js";
import type { AgentStateType } from "./state.js";
import { toolNode, extractText } from "./nodes.js";
import logger from "@/utils/logger.js";

const log = logger("subgraph");

let _llm: any = null;
export function setSubgraphLLM(llm: any) { _llm = llm; }

// ══════════════════════════════════════════════════
// taskExecutor
// ══════════════════════════════════════════════════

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

async function executeStep(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
  const task = state.taskContext;
  const ctxMsg = new HumanMessage(
    `Continue: ${task?.name ?? "the task"}. ${task?.description ?? ""}\nIf done, summarize.`,
  );
  try {
    const llmWithTools = _llm.bindTools([]);
    const msgs: BaseMessage[] = [...state.messages, ctxMsg];
    const response = await llmWithTools.invoke(msgs, config);
    return { messages: [response] };
  } catch (e: any) {
    log.error({ err: e.message, taskId: task?.taskId }, "Task step failed");
    return { errors: [{ node: "executeStep", message: e.message, timestamp: Date.now() }], phase: "done" };
  }
}

function shouldContinueTask(state: AgentStateType): string {
  const last = state.messages[state.messages.length - 1] as any;
  if (last?.tool_calls?.length) return "tools";
  return "reviewTask";
}

async function reviewTask(state: AgentStateType): Promise<Partial<AgentStateType>> {
  const lastAi = [...state.messages].reverse().find((m: any) => m._getType?.() === "ai");
  const summary = `[Task done] ${extractText(lastAi?.content || "").slice(0, 500)}`;
  log.info({ taskId: state.taskContext?.taskId }, "Task completed");
  return new Command({
    update: { phase: "done" as const, taskContext: null, messages: [new AIMessage(summary)] },
    goto: "__end__",
  }) as any;
}

// ══════════════════════════════════════════════════
// cronExecutor
// ══════════════════════════════════════════════════

async function loadContext(state: AgentStateType): Promise<Partial<AgentStateType>> {
  // Context comes from checkpoint state, not session file

  log.debug({ sessionId: state.sessionId }, "Cron context loaded");
  return {
    messages: [new SystemMessage("Execute this scheduled task efficiently."), ...state.messages],
    phase: "executing",
  };
}

async function executeCron(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
  try {
    const { tools } = await import("./tools.js");
    const llmWithTools = _llm.bindTools(tools);
    const response = await llmWithTools.invoke(state.messages, config);
    return { messages: [response] };
  } catch (e: any) {
    log.error({ err: e.message }, "Cron execution failed");
    return { errors: [{ node: "executeCron", message: e.message, timestamp: Date.now() }], phase: "done" };
  }
}

function shouldContinueCron(state: AgentStateType): string {
  const last = state.messages[state.messages.length - 1] as any;
  if (last?.tool_calls?.length) return "tools";
  return "saveResult";
}

async function saveResult(state: AgentStateType): Promise<Partial<AgentStateType>> {
  const lastAi = [...state.messages].reverse().find((m: any) => m._getType?.() === "ai");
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

// ══════════════════════════════════════════════════

export function compileTaskSubgraph() {
  return new StateGraph(AgentState)
    .addNode("planTask", planTask)
    .addNode("executeStep", executeStep)
    .addNode("tools", toolNode)
    .addNode("reviewTask", reviewTask)
    .addEdge("__start__", "planTask")
    .addEdge("planTask", "executeStep")
    .addConditionalEdges("executeStep", shouldContinueTask, { tools: "tools", reviewTask: "reviewTask" })
    .addEdge("tools", "executeStep")
    .addEdge("reviewTask", "__end__")
    .compile({ name: "taskExecutor" });
}

export function compileCronSubgraph() {
  return new StateGraph(AgentState)
    .addNode("loadContext", loadContext)
    .addNode("executeCron", executeCron)
    .addNode("tools", toolNode)
    .addNode("saveResult", saveResult)
    .addEdge("__start__", "loadContext")
    .addEdge("loadContext", "executeCron")
    .addConditionalEdges("executeCron", shouldContinueCron, { tools: "tools", saveResult: "saveResult" })
    .addEdge("tools", "executeCron")
    .addEdge("saveResult", "__end__")
    .compile({ name: "cronExecutor" });
}
