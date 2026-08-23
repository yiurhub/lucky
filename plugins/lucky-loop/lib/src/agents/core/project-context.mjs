import { basename, join } from "path";
import { readFile, readdir } from "fs/promises";
//#region src/agents/core/project-context.ts
/** Load project instruction files from a working directory (Hermes
*  `prompt_builder._build_job_prompt` parity): AGENTS.md / CLAUDE.md /
*  .cursorrules / .cursor/rules/*.mdc are read in that priority order and
*  returned as one formatted block for prepending to a run prompt. Returns
*  "" when cwd is missing or nothing was found. Best-effort — per-file read
*  failures are skipped, never thrown. */
const MAX_FILE_CHARS = 8e3;
const ROOT_FILES = [
	"AGENTS.md",
	"agents.md",
	"CLAUDE.md",
	"claude.md",
	".cursorrules"
];
async function loadProjectContext(cwd) {
	if (!cwd) return "";
	const files = ROOT_FILES.map((name) => join(cwd, name));
	try {
		for (const name of (await readdir(join(cwd, ".cursor", "rules"))).filter((n) => n.endsWith(".mdc")).sort()) files.push(join(cwd, ".cursor", "rules", name));
	} catch {}
	const sections = [];
	for (const file of files) try {
		const content = (await readFile(file, "utf-8")).slice(0, MAX_FILE_CHARS);
		if (content.trim()) sections.push(`### ${basename(file)}\n${content}`);
	} catch {}
	if (!sections.length) return "";
	return `## Project context\nThe following project instruction files were loaded from the working directory. Adhere to them.\n\n${sections.join("\n\n")}\n`;
}
//#endregion
export { loadProjectContext };
