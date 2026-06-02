import { StateGraph } from "@langchain/langgraph";
import { AgentState } from "./state.js";
import type { AgentStateType } from "./state.js";
import {
  initSession, routeIntent, callModel, afterCallModel,
  approveTool, afterApproveTool, toolNode, afterTools,
  reviewOutput, afterReview, compactContext, finalize,
  setLLM, setContext,
} from "./nodes.js";
import { compileTaskSubgraph, compileCronSubgraph, setSubgraphLLM } from "./subgraphs.js";
import { createCheckpointer } from "./checkpoint.js";

/**
 *   __start__
 *      │
 *   initSession
 *      │
 *   routeIntent ── taskContext set? → taskExecutor
 *      │                               cronExecutor
 *      ▼
 *   ┌────────────────────────────────────────┐
 *   │ callModel ⇄ [approveTool] ⇄ tools     │
 *   │    │                                   │
 *   │    └── (no tool_calls)                 │
 *   └────────────────────────────────────────┘
 *      │
 *   reviewOutput
 *      │
 *   afterReview ── needsCompaction? → compactContext
 *      │                                    │
 *      ▼                                    ▼
 *   finalize ←──────────────────────────────┘
 *      │
 *   __end__
 */
export function compileGraph(llm: any, knowledgeContext = "", skillsPrompt = "", contextWindow = 64000) {
  setLLM(llm);
  setSubgraphLLM(llm);
  setContext(knowledgeContext, skillsPrompt, contextWindow);

  const taskExecutor = compileTaskSubgraph();
  const cronExecutor = compileCronSubgraph();

  return new StateGraph(AgentState)
    .addNode("initSession", initSession)
    .addNode("routeIntent", routeIntent, { ends: ["callModel", "taskExecutor", "cronExecutor"] })
    .addNode("callModel", callModel)
    .addNode("approveTool", approveTool)
    .addNode("tools", toolNode)
    .addNode("reviewOutput", reviewOutput)
    .addNode("compactContext", compactContext)
    .addNode("finalize", finalize)
    .addNode("taskExecutor", taskExecutor as any)
    .addNode("cronExecutor", cronExecutor as any)

    .addEdge("__start__", "initSession")
    .addEdge("initSession", "routeIntent")

    .addConditionalEdges("routeIntent",
      (s: AgentStateType) => {
        if (!s.taskContext) return "callModel";
        return s.taskContext.type === "cron" ? "cronExecutor" : "taskExecutor";
      },
      { callModel: "callModel", taskExecutor: "taskExecutor", cronExecutor: "cronExecutor" },
    )

    .addConditionalEdges("callModel", afterCallModel, {
      tools: "tools", approveTool: "approveTool", reviewOutput: "reviewOutput",
    })
    .addConditionalEdges("approveTool", afterApproveTool, { tools: "tools", callModel: "callModel" })
    .addConditionalEdges("tools", afterTools, { callModel: "callModel" })
    .addConditionalEdges("reviewOutput", afterReview, { compactContext: "compactContext", finalize: "finalize" })
    .addEdge("compactContext", "finalize")
    .addEdge("finalize", "__end__")
    .addEdge("taskExecutor", "finalize")
    .addEdge("cronExecutor", "finalize")

    .compile({ checkpointer: createCheckpointer(), name: "agent" });
}
