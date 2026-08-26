/** Factory: LLM + system-prompt + init. Re-export center; the legacy
 *  `agents/index.ts` keeps re-exporting from here for back-compat. */
export { createLLM } from './llm.js';
export { buildSystemPrompt } from './prompt.js';
export { initAgent, agentReady, isAgentInitialized, getChatAgent } from './init.js';
