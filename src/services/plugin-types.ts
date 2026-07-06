/** Shared plugin types — manifest schema, install/load shapes.
 *  Single source of truth: plugin-loader.ts (load) and plugin-install.ts
 *  (install) both import from here. */

import { z } from "zod";

export const PluginManifestSchema = z.object({
  name: z.string().min(1),
  version: z.string(),
  entry: z.string().default("index.js"),
  description: z.string().optional(),
  provides: z.array(z.enum(["memory-provider", "tools", "skill"])).default([]),
  capabilities: z.object({
    memory: z.array(z.enum([
      "addMemory", "searchMemory", "getMemory", "getMemoryHistory",
      "listMemory", "updateMemory", "deleteMemory", "deleteAllMemories",
    ])).optional(),
  }).optional(),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export interface PluginListEntry {
  name: string;
  version: string;
  provides: string[];
  description?: string;
  path: string;
  source: string;
  installedAt: number;
}

export interface InstallResult {
  ok: boolean;
  plugin?: PluginListEntry;
  error?: string;
}