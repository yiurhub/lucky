/** Re-export center for the dispatch subsystem. The `subagent` /
 *  `send_message` tools and any future dispatch surface (cron-spawned
 *  background tasks, scheduled multi-agent runs) import from here. */
export {
  deliverAgentResult,
  runAgentBackground,
  seedForkSession,
  resolveGitRoot,
  createAgentWorktree,
  removeAgentWorktree,
  runNestedTask,
  runPeerDispatch,
  type TaskOutcome,
} from './task.js';
