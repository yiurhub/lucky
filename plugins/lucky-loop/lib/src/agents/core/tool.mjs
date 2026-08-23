import "langchain";
//#region src/agents/core/tool.ts
/** Runtime side-table of per-tool render hints, keyed by tool name. Populated
*  by the `ToolMeta` decorator as each builtin tool module evaluates. */
const toolMeta = {};
//#endregion
export { toolMeta };
