/** Open a file in the user's editor — CC `utils/promptEditor.js`
 *  `editFileInEditor` parity. Spawns detached with stdio ignored so an
 *  external editor (VS Code, Notepad, vim-in-GUI, …) opens in its own window
 *  without disrupting the Ink TUI. $EDITOR / $VISUAL wins; otherwise the OS
 *  default app (Windows `start`, macOS `open`). Resolves `{error}` on spawn
 *  failure, `{}` otherwise. */
import { spawn } from "child_process";

export async function editFileInEditor(filePath: string): Promise<{ error?: string }> {
  return new Promise((resolve) => {
    const editor = process.env.EDITOR || process.env.VISUAL;
    try {
      if (editor) {
        const child = spawn(editor, [filePath], { detached: true, stdio: "ignore" });
        child.on("error", (e) => resolve({ error: e.message }));
        child.unref();
      } else {
        const isWin = process.platform === "win32";
        const cmd = isWin ? "cmd" : "open";
        const args = isWin ? ["/c", "start", "", filePath] : [filePath];
        const child = spawn(cmd, args, { detached: true, stdio: "ignore", shell: isWin });
        child.on("error", (e) => resolve({ error: e.message }));
        child.unref();
      }
      resolve({});
    } catch (e: any) {
      resolve({ error: e?.message ?? String(e) });
    }
  });
}
