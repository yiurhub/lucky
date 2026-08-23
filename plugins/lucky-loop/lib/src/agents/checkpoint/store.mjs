import { init_schema, openDb } from "./schema.mjs";
//#region src/agents/checkpoint/store.ts
init_schema();
var SessionStore = class {
	threadId;
	db;
	constructor(threadId) {
		this.threadId = threadId;
		this.db = openDb(threadId);
	}
	deleteThread() {
		this.db.prepare("DELETE FROM checkpoints WHERE thread_id=?").run(this.threadId);
		this.db.prepare("DELETE FROM writes WHERE thread_id=?").run(this.threadId);
		this.db.prepare("DELETE FROM messages WHERE thread_id=?").run(this.threadId);
		this.db.prepare("DELETE FROM messages_fts WHERE thread_id=?").run(this.threadId);
		this.db.prepare("DELETE FROM messages_fts_trigram WHERE thread_id=?").run(this.threadId);
	}
	close() {
		this.db.close();
	}
};
var SqliteSaver = class {
	stores = /* @__PURE__ */ new Map();
	store(threadId) {
		let s = this.stores.get(threadId);
		if (!s) {
			s = new SessionStore(threadId);
			this.stores.set(threadId, s);
		}
		return s;
	}
	async deleteThread(threadId) {
		const s = this.store(threadId);
		s.deleteThread();
		s.close();
		this.stores.delete(threadId);
	}
	get stats() {
		return { sessions: this.stores.size };
	}
};
let _instance = null;
function createCheckpointer() {
	if (!_instance) _instance = new SqliteSaver();
	return _instance;
}
function getCheckpointer() {
	return _instance ?? createCheckpointer();
}
//#endregion
export { SqliteSaver, createCheckpointer, getCheckpointer };
