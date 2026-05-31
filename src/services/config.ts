import { getLuckyDir, loadConfig } from "@/config/index.js";
import { join } from "path";
import { existsSync, readFileSync } from "fs";

export function getConfigPath(): string {
  return join(getLuckyDir(), "config.json");
}

export function getConfig() {
  return loadConfig();
}

export async function showConfig(): Promise<void> {
  const path = getConfigPath();
  if (!existsSync(path)) {
    console.log("No config found at:", path);
    return;
  }
  console.log("Config path:", path);
  console.log(readFileSync(path, "utf-8"));
}
