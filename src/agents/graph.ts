import { StateGraph } from "@langchain/langgraph";
import { AgentState } from "./state.js";
import type { AgentStateType } from "./state.js";
import { createNodes } from "./nodes.js";
import { createSubgraphNodes } from "./subgraphs.js";
import { createCheckpointer } from "./checkpoint.js";
import type { ProviderTransport } from "./transports/index.js";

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
/** Compile the agent StateGraph (see ASCII diagram above). `contextWindow`
 *  drives the compaction trigger; `maxTokens` is the per-response cap (0 = model default).
 *  `transport` prepares checkpointed messages for the compiled LLM's adapter
 *  family — threaded in so every node that invokes the LLM (callModel + the
 *  task/cron subgraphs) shapes messages the same way. */
export function compileGraph(llm: any, transport: ProviderTransport, contextWindow = 64000, maxTokens = 0) {
  const n = createNodes(llm, transport, contextWindow, maxTokens);
  const sub = createSubgraphNodes(llm, transport);

  const taskExecutor = sub.compileTask();
  const cronExecutor = sub.compileCron();

  return new StateGraph(AgentState)
    .addNode("initSession", n.initSession)
    .addNode("routeIntent", n.routeIntent, { ends: ["callModel", "taskExecutor", "cronExecutor"] })
    .addNode("callModel", n.callModel)
    .addNode("approveTool", n.approveTool)
    .addNode("tools", n.tools)
    .addNode("reviewOutput", n.reviewOutput)
    .addNode("compactContext", n.compactContext)
    .addNode("finalize", n.finalize)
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

    .addConditionalEdges("callModel", n.afterCallModel, {
      tools: "tools", approveTool: "approveTool", reviewOutput: "reviewOutput",
    })
    .addConditionalEdges("approveTool", n.afterApproveTool, { tools: "tools", callModel: "callModel" })
    .addConditionalEdges("tools", n.afterTools, { callModel: "callModel" })
    .addConditionalEdges("reviewOutput", n.afterReview, { compactContext: "compactContext", finalize: "finalize" })
    // No static edge from compactContext — the node returns `Command({ goto: "callModel" })`
    // (src/agents/nodes.ts) so a successful compact resumes the in-flight turn. A
    // static edge here would shadow that and route every compact straight to
    // `finalize`, killing the resumption. `finalize` is reached via the
    // `else` branch of `afterReview` (when `state.metadata.needsCompaction` is false).
    .addEdge("finalize", "__end__")
    .addEdge("taskExecutor", "finalize")
    .addEdge("cronExecutor", "finalize")

    .compile({ checkpointer: createCheckpointer(), name: "agent" });
}
