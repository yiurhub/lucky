/** The single source of truth for default values — hermes `DEFAULT_CONFIG`
 *  equivalent. Defaults used to be scattered across Zod `.default()` calls in
 *  `schemas.ts` (the "hardcoded/low" state); they now live here as one explicit,
 *  documented object. Zod validates; this provides.
 *
 *  A factory (not a const) because `memory.dataDir` is path-dependent
 *  (`~/.lucky/workspaces/memory`); each call returns a fresh object callers can
 *  mutate freely (hermes deep-copies `DEFAULT_CONFIG` for the same reason). */
import { join } from "path";
import { homedir } from "os";
import type { LuckyConfig } from "./schemas.js";

const LUCKY_DIR = join(homedir(), ".lucky");

/** Current config schema version. Bump when a migration is added to `migrations.ts`. */
export const CONFIG_VERSION = 1;

/** Root of the on-disk user store (`~/.lucky/`). Defined here (not `index.ts`)
 *  so `createDefaultConfig` can derive the one path-dependent default. */
export function getLuckyDir(): string { return LUCKY_DIR; }

export function createDefaultConfig(): LuckyConfig {
  return {
    configVersion: CONFIG_VERSION,
    models: { providers: {} },
    api: { port: 14521 },
    /** Empty `primary` = "not chosen yet"; the agent layer treats this as
     *  "no default, prompt the user". */
    defaults: { model: { primary: "", fallback: [] }, tts: { primary: "" } },
    /** Legacy declarative session→persona mirror; the authoritative binding
     *  lives in `sessions/<id>/session.json` (read by `getSessionPersona`). */
    personas: [],
    fileCheckpointingEnabled: true,
    // Hermes `checkpoints:` defaults — opt-in transparent git-shadow-repo
    // snapshots before destructive file ops. maxTotalSizeMb=500 / retention 7d
    // mirror hermes_cli/config.py.
    checkpoints: {
      enabled: false,
      maxSnapshots: 20,
      maxTotalSizeMb: 500,
      maxFileSizeMb: 10,
      autoPrune: true,
      retentionDays: 7,
      minIntervalHours: 24,
    },
    compaction: {
      // Token budget for the kept-tail block — token-based (not message-count)
      // because one tool result can be 8K tokens and four messages can be 100.
      keepRecentTokens: 2000,
      // Token cap on the LLM-generated summary (truncated defensively).
      summaryMaxTokens: 500,
      // Tool-message text above this is replaced with a placeholder before the
      // older slice is summarised; the full text stays in the checkpoint.
      toolOutputTrimChars: 500,
      // Fraction of context window that fires compression. 0.50 keeps the
      // stable system-prompt prefix cache-hot.
      threshold: 0.5,
      // Tool/Human content above this is externalised to file-history blobs;
      // the message keeps a small {blob,mime,size} reference.
      blobExternalizeBytes: 4_000,
      // Seconds the summary LLM is in cooldown after a failed compaction.
      cooldownSeconds: 60,
      // Anti-thrash: consecutive no-op compactions before auto-compaction blocks.
      ineffectiveTripThreshold: 2,
      // Anti-thrash: consecutive truncation-fallback compactions before block.
      fallbackStreakTripThreshold: 2,
    },
    memory: {
      // Plugin vector DB + history root — the one path-dependent default.
      dataDir: join(LUCKY_DIR, "workspaces", "memory"),
      provider: "mem0",
      memoryCharLimit: 2200,
      userCharLimit: 1375,
    },
    mcpServers: {},
    skill: { autoLearn: false, minToolCalls: 5 },
    plugins: { enabledPlugins: {}, extraKnownMarketplaces: {}, pluginConfigs: {} },
  };
}
