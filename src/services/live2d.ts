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

/** Seed the bundled Live2D model into ~/.lucky/live2d/lucky. Returns
 *  undefined on success (skip or extracted — the unzip animation conveys
 *  both), or a short failure reason the boot phase throws so it shows a
 *  red failStrip. The detailed stderr/path is logged via captureBootLog. */
export function initDefaultLive2DModel(): string | undefined {
  const dest = join(getLuckyDir(), "live2d", "lucky");
  if (existsSync(dest) && readdirSync(dest).length > 0) return undefined;

  const zipPath = join(getProjectRoot(), "public", "live2d", "model.zip");
  if (!existsSync(zipPath)) {
    captureBootLog("live2d", `default model zip not found at ${zipPath}`);
    return "model zip not found";
  }

  mkdirSync(dest, { recursive: true });
  return unzipFile(zipPath, dest) ? undefined : "extraction failed";
}
