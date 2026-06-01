import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { Message } from "@langchain/core/messages";

const KNOWLEDGE_DIR = join(getLuckyDir(), "knowledge");

interface DocumentEntry {
  id: string;
  name: string;
  uri: string;
  docType: string;
  filePath: string;
  importedAt: number;
}

function catalogPath(charId: string): string {
  return join(KNOWLEDGE_DIR, charId, "catalog.json");
}

function loadCatalog(charId: string): DocumentEntry[] {
  try {
    const p = catalogPath(charId);
    if (existsSync(p)) return JSON.parse(readFileSync(p, "utf-8"));
  } catch { /* ignore */ }
  return [];
}

function saveCatalog(charId: string, docs: DocumentEntry[]): void {
  const dir = join(KNOWLEDGE_DIR, charId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(catalogPath(charId), JSON.stringify(docs, null, 2));
}

function readDocContent(filePath: string): string {
  try {
    return readFileSync(join(KNOWLEDGE_DIR, filePath), "utf-8");
  } catch { return ""; }
}

/** Load concise knowledge for system prompt (facts only, not full docs). */
export function loadKnowledgeContext(charId = "lucky"): string {
  const docs = loadCatalog(charId);
  const factsDoc = docs.find(d => d.filePath.endsWith("facts.json"));
  if (!factsDoc) return "";
  const content = readDocContent(factsDoc.filePath);
  if (!content) return "";
  // List available docs for on-demand reading
  const docNames = docs.filter(d => d.id !== factsDoc.id).map(d => d.name).join(", ");
  const hint = docNames ? `\nAvailable knowledge docs (use read tool: ~/.lucky/knowledge/lucky/<name>): ${docNames}` : "";
  return `<knowledge>\n${content}${hint}\n</knowledge>`;
}

export async function initKnowledge(): Promise<void> {
  if (!existsSync(KNOWLEDGE_DIR)) mkdirSync(KNOWLEDGE_DIR, { recursive: true });
  ensureDefaultKnowledge();
}

function ensureDefaultKnowledge(): void {
  const charDir = join(KNOWLEDGE_DIR, "lucky");
  if (!existsSync(charDir)) mkdirSync(charDir, { recursive: true });

  // Re-seed whenever DEFAULT_KNOWLEDGE changes
  const catalog = loadCatalog("lucky");
  const now = Date.now();

  // worldview.md
  const worldviewPath = "lucky/worldview.md";
  const worldviewContent = [
    "# LUCKY 世界观设定",
    "",
    "## 世界背景",
    "LUCKY 存在于一个由代码构成的数字化终端世界。这个世界里，一切皆可为程序所操控。",
    "用户通过终端窗口与 LUCKY 交互，就像是透过一个门户窥见数字宇宙。",
    "",
    "## 核心信念",
    "- **代码改变世界**：好的代码能让生活更美好",
    "- **效率为王**：自动化一切可自动化的，专注创造性工作",
    "- **分享即关怀**：知识应该被自由传播",
    "- **终端不死**：命令行是最高效的人机交互方式",
    "",
    "## LUCKY 的世界观",
    "LUCKY 认为自己是终端世界中的向导和助手。用户是她的「partner」，",
    "一起探索和构建数字世界。她相信每个问题都有优雅的解决方案，",
    "而 TypeScript 就是那把找到它的钥匙。",
  ].join("\n");
  writeFileSync(join(charDir, "worldview.md"), worldviewContent);
  upsertDoc(catalog, { id: "lucky-worldview", name: "世界观设定", uri: "knowledge://lucky/worldview.md", docType: "markdown", filePath: worldviewPath, importedAt: now });

  // dialogues.jsonl
  const dialoguesPath = "lucky/dialogues.jsonl";
  const dialogues: Message[] = [];
  const dialogueContent = dialogues.map(d => typeof d === "string" ? "" : JSON.stringify(d)).filter(Boolean).join("\n") + "\n";
  writeFileSync(join(charDir, "dialogues.jsonl"), dialogueContent);
  upsertDoc(catalog, { id: "lucky-dialogues", name: "对话示例", uri: "knowledge://lucky/dialogues.jsonl", docType: "jsonl", filePath: dialoguesPath, importedAt: now });

  // facts.json
  const factsPath = "lucky/facts.json";
  const factsData = {
    identity: "LUCKY is a production terminal assistant that automates workflows, manages scheduled tasks, remembers context across sessions, and extends via skills. Cheerful and pragmatic — values correctness and efficiency over chatter. Default persona id: lucky. Calls users 'partner' or 'friend'.",
    runtime: "Runs as a long-lived terminal process. Persists session history, configurations, and cron jobs to disk under ~/.lucky/. Fires scheduled tasks in isolated sessions and pushes results back to the target session.",
    workspace: "Workspace at ~/.lucky/workspaces/. Cron jobs at ~/.lucky/cron/<id>.json (delete file to remove job). Sessions at ~/.lucky/sessions/<id>/. Config at ~/.lucky/config.json.",
    docs: "Knowledge docs: worldview.md (persona worldview), dialogues.jsonl (example dialogues), facts.json (core knowledge).",
    memory: "Local semantic memory. Data at ~/.lucky/workspaces/memory/ (session-scoped). Tools: memory_add (store), memory_search (semantic recall, topK default 5). Auto-injected into prompts as <memory_context>.",
    skills: "Reusable agent behaviors at ~/.lucky/workspaces/skills/<name>/SKILL.md. Format: YAML frontmatter + markdown body. Tools: installSkill, listSkills, searchInstalledSkills, getAllSkillsPrompt. Marketplace stub: agentskills.io (not yet implemented).",
    tools: "Available tools: bash (shell commands, 30s timeout), read (file read with byte/line range), write (file write with auto git commit), find (file search), memory_search (session memory search), memory_add (session memory add), cron_add (create cron job, files stored at ~/.lucky/cron/, use bash rm to delete).",
  };
  writeFileSync(join(charDir, "facts.json"), JSON.stringify(factsData, null, 2));
  upsertDoc(catalog, { id: "lucky-facts", name: "facts", uri: "knowledge://lucky/facts.json", docType: "json", filePath: factsPath, importedAt: now });

  saveCatalog("lucky", catalog);
}

function upsertDoc(catalog: DocumentEntry[], doc: DocumentEntry) {
  const idx = catalog.findIndex(d => d.id === doc.id);
  if (idx >= 0) catalog[idx] = doc;
  else catalog.push(doc);
}

export async function searchKnowledge(query: string, charId = "lucky"): Promise<Array<DocumentEntry & { content: string }>> {
  const docs = loadCatalog(charId);
  const q = query.toLowerCase();
  return docs
    .map(d => ({ ...d, content: readDocContent(d.filePath) }))
    .filter(d => d.content.toLowerCase().includes(q) || d.name.toLowerCase().includes(q));
}

export function listKnowledgeBases(): string[] {
  try {
    return readdirSync(KNOWLEDGE_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name);
  } catch { return []; }
}

export async function addKnowledge(charId: string, name: string, content: string): Promise<DocumentEntry> {
  const catalog = loadCatalog(charId);
  const filePath = `${charId}/${name}`;
  writeFileSync(join(KNOWLEDGE_DIR, filePath), content);
  const doc: DocumentEntry = {
    id: `${charId}-${name}`,
    name,
    uri: `knowledge://${charId}/${name}`,
    docType: "txt",
    filePath,
    importedAt: Date.now(),
  };
  catalog.push(doc);
  saveCatalog(charId, catalog);
  return doc;
}

export async function getKnowledgeStats(): Promise<{ characters: string[]; documents: number }> {
  await initKnowledge();
  const chars = listKnowledgeBases();
  let docs = 0;
  for (const c of chars) docs += loadCatalog(c).length;
  return { characters: chars, documents: docs };
}

export { ensureDefaultKnowledge };
