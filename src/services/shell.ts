import { existsSync } from "fs";
import { join } from "path";

// Locate Git Bash on Windows. Shared between the bash agent tool
// (`buildSpawnArgs` in tools.ts) and the live2d model extractor
// (`unzipFile`). On Windows the default shell Node picks up via
// `shell:true` is cmd.exe, which lacks the POSIX tools (rm, cp,
// mkdir, unzip, sed, …) the agent and live2d rely on.
//
// Only honours $SHELL if it points at bash — a non-bash binary in
// $SHELL would let spawn invoke it as the shell and reinterpret the
// command (security: $SHELL poisoning + the spawn shell-as-string
// quirk).

export function findGitBash(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const envShell = process.env["SHELL"];
  if (envShell && /bash\.?exe?$/i.test(envShell) && existsSync(envShell)) return envShell;
  const candidates = [
    join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Git", "bin", "bash.exe"),
    join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Git", "bin", "bash.exe"),
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return undefined;
}