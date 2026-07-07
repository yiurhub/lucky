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
  // List available docs for on-demand reading. Path uses charId so non-default
  // characters (charId !== "lucky") resolve to the right directory.
  const docNames = docs.filter(d => d.id !== factsDoc.id).map(d => d.name).join(", ");
  const hint = docNames ? `\nAvailable knowledge docs (use read tool: ~/.lucky/knowledge/${charId}/<name>): ${docNames}` : "";
  return `<knowledge>\n${content}${hint}\n</knowledge>`;
}

export async function initKnowledge(): Promise<void> {
  if (!existsSync(KNOWLEDGE_DIR)) mkdirSync(KNOWLEDGE_DIR, { recursive: true });
  ensureDefaultKnowledge();
}

function ensureDefaultKnowledge(): void {
  const charDir = join(KNOWLEDGE_DIR, "lucky");
  if (!existsSync(charDir)) mkdirSync(charDir, { recursive: true });

  // Seed each default doc only when missing on disk — never overwrite a
  // file the user has edited. Catalog entries are added only for files we
  // actually wrote, so the existing `importedAt` of an already-cataloged
  // doc stays put.
  const catalog = loadCatalog("lucky");
  const now = Date.now();
  let added = 0;

  // worldview.md
  const worldviewPath = "lucky/worldview.md";
  const worldviewFile = join(charDir, "worldview.md");
  if (!existsSync(worldviewFile)) {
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
    writeFileSync(worldviewFile, worldviewContent);
    upsertDoc(catalog, { id: "lucky-worldview", name: "世界观设定", uri: "knowledge://lucky/worldview.md", docType: "markdown", filePath: worldviewPath, importedAt: now });
    added++;
  }

  // dialogues.jsonl
  const dialoguesPath = "lucky/dialogues.jsonl";
  const dialoguesFile = join(charDir, "dialogues.jsonl");
  if (!existsSync(dialoguesFile)) {
    const dialogues: Message[] = [];
    const dialogueContent = dialogues.map(d => typeof d === "string" ? "" : JSON.stringify(d)).filter(Boolean).join("\n") + "\n";
    writeFileSync(dialoguesFile, dialogueContent);
    upsertDoc(catalog, { id: "lucky-dialogues", name: "对话示例", uri: "knowledge://lucky/dialogues.jsonl", docType: "jsonl", filePath: dialoguesPath, importedAt: now });
    added++;
  }

  // facts.json
  const factsPath = "lucky/facts.json";
  const factsFile = join(charDir, "facts.json");
  if (!existsSync(factsFile)) {
    const factsData = {
      workspace: "Workspace at ~/.lucky/workspaces/. Cron jobs at ~/.lucky/cron/<id>.json (delete file to remove job). Sessions at ~/.lucky/sessions/<id>/. Config at ~/.lucky/config.json.",
      docs: "Knowledge docs: worldview.md (persona worldview), dialogues.jsonl (example dialogues), facts.json (core knowledge).",
      memory: "Local semantic memory. Data at ~/.lucky/workspaces/memory/ (session-scoped). Tools: memory_add (store), memory_search (semantic recall, topK default 5). Auto-injected into prompts as <memory_context>.",
      skills: "Reusable agent behaviors. User-installed skills live at ~/.lucky/workspaces/skills/<name>/SKILL.md; plugin-contributed skills live in each plugin's own directory. Both merge into the same metadata-only <available_skills> index (name + description + location, ~50-100 tokens per skill). Format: YAML frontmatter + markdown body; full bodies are NOT pre-loaded. To follow a skill's workflow, call the `skill` tool with its name — it returns the SKILL.md markdown body as the tool result. Marketplace: skills.sh (https://skills.sh).",
    };
    writeFileSync(factsFile, JSON.stringify(factsData, null, 2));
    upsertDoc(catalog, { id: "lucky-facts", name: "facts", uri: "knowledge://lucky/facts.json", docType: "json", filePath: factsPath, importedAt: now });
    added++;
  }

  if (added > 0) saveCatalog("lucky", catalog);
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
