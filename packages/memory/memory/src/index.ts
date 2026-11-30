/** The memory services — the curated notes store (`USER.md` + `<sid>/MEMORY.md`)
 *  and the knowledge base (`~/.lucky/knowledge/<charId>/`) — shared by the
 *  backend and the dsh plugins that inject them as prompt sections. Consumed
 *  as `@lucky/memory`; the files ARE the store, and one owner keeps
 *  every reader on the same paths. */
export * from './notes.js'
export * from './knowledge.js'
export * from './default-knowledge.js'
export * from './layers.js'
export * from './distill.js'
