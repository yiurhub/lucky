import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { execSync } from "child_process";
import { getLuckyDir } from "@/config/index.js";

function getProjectRoot(): string {
  // src/live2d/index.ts → project root
  const url = new URL("../../..", import.meta.url);
  return url.pathname.replace(/^\/([A-Z]:\/)/, "$1"); // fix Windows path
}

export function initDefaultLive2DModel(): void {
  const dest = join(getLuckyDir(), "live2d", "lucky");
  if (existsSync(dest) && existsSync(join(dest, "textures"))) return;

  const zipPath = join(getProjectRoot(), "public", "live2d", "SwimsuitBarbara0830.zip");
  if (!existsSync(zipPath)) {
    console.log("Live2D: default model zip not found at", zipPath);
    return;
  }

  mkdirSync(dest, { recursive: true });
  execSync(`unzip -o -q "${zipPath}" -d "${dest}"`, { stdio: "pipe" });
  console.log("Live2D: default model extracted to", dest);
}
