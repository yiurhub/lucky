import { existsSync, mkdirSync, readdirSync } from "fs";
import { join } from "path";
import { execSync } from "child_process";
import { getLuckyDir } from "@/config/index.js";
import { captureBootLog } from "@/utils/logger.js";

function getProjectRoot(): string {
  const url = new URL("../..", import.meta.url);
  return url.pathname.replace(/^\/+([A-Z]:)/i, "$1");
}

function unzipFile(src: string, dest: string): boolean {
  const uSrc = src.replace(/\\/g, "/");
  const uDest = dest.replace(/\\/g, "/");
  try {
    execSync(`unzip -o -q "${uSrc}" -d "${uDest}"`, {
      stdio: "pipe",
      shell: join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Git", "bin", "bash.exe"),
    });
    return true;
  } catch (e: any) {
    captureBootLog("live2d", `unzip failed: ${e.stderr?.toString() || e.message}`);
    return false;
  }
}

export function initDefaultLive2DModel(): void {
  const dest = join(getLuckyDir(), "live2d", "lucky");
  // Skip if already extracted (directory exists and has content)
  if (existsSync(dest) && readdirSync(dest).length > 0) {
    captureBootLog("live2d", "default model already exists, skipping extraction");
    return;
  }

  const zipPath = join(getProjectRoot(), "public", "live2d", "model.zip");
  if (!existsSync(zipPath)) {
    captureBootLog("live2d", `default model zip not found at ${zipPath}`);
    return;
  }

  mkdirSync(dest, { recursive: true });
  if (unzipFile(zipPath, dest)) {
    captureBootLog("live2d", `default model extracted to ${dest}`);
  }
}
