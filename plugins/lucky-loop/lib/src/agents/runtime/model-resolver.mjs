//#region src/agents/runtime/model-resolver.ts
async function resolveModelId(sessionId, primary, getSession) {
	if (!sessionId) return primary;
	return (await getSession(sessionId))?.config?.model || primary;
}
//#endregion
export { resolveModelId };
