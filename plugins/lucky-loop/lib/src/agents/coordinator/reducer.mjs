//#region src/agents/coordinator/reducer.ts
function applyMessagesReducer(existing, update) {
	const removes = /* @__PURE__ */ new Set();
	const adds = [];
	for (const m of update) {
		const typeName = typeof m?._getType === "function" ? m._getType() : void 0;
		const serCls = Array.isArray(m?.id) ? String(m.id[m.id.length - 1]) : void 0;
		if (typeName === "remove" || (serCls ?? "").toLowerCase() === "removemessage") {
			const rid = typeof m?.id === "string" ? m.id : m?.kwargs?.id;
			if (typeof rid === "string") removes.add(rid);
		} else adds.push(m);
	}
	const addIds = new Set(adds.map((m) => typeof m?.id === "string" ? m.id : m?.kwargs?.id).filter((x) => typeof x === "string"));
	if (!removes.size && !addIds.size) return [...existing, ...adds];
	return [...existing.filter((m) => {
		const mid = typeof m?.id === "string" ? m.id : m?.kwargs?.id;
		return !(typeof mid === "string" && (removes.has(mid) || addIds.has(mid)));
	}), ...adds];
}
//#endregion
export { applyMessagesReducer };
