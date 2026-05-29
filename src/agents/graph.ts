import { StateGraph, MessagesAnnotation } from "@langchain/langgraph";
import { ToolNode, toolsCondition } from "@langchain/langgraph/prebuilt";
import { tools } from "./tools.js";

type GraphState = typeof MessagesAnnotation.State;

function compileGraph(llm: any) {
  const llmWithTools = llm.bindTools(tools);

  const workflow = new StateGraph(MessagesAnnotation)
    .addNode("callModel", async (state: GraphState) => {
      const response = await llmWithTools.invoke(state.messages);
      return { messages: [response] };
    })
    .addEdge("__start__", "callModel")
    .addNode("tools", new ToolNode(tools))
    .addConditionalEdges("callModel", toolsCondition)
    .addEdge("tools", "callModel");

  return workflow.compile();
}

export function compileAgentGraph(llmNS: any, llmS: any) {
  return {
    nonStreaming: { graph: compileGraph(llmNS), llm: llmNS },
    streaming: { graph: compileGraph(llmS), llm: llmS },
  };
}
