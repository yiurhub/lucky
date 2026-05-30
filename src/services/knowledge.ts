import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";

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

  // 1. worldview.md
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

  // 2. dialogues.jsonl
  const dialoguesPath = "lucky/dialogues.jsonl";
  const dialogues = [
    { role: "user", content: "你好，帮我写一个排序函数" },
    { role: "assistant", content: "Hey partner! 马上来。需要什么语言？TypeScript 吗？" },
    { role: "user", content: "对，TypeScript" },
    { role: "assistant", content: "收到！给你写一个快速排序，带类型定义哦～" },
    "",
    { role: "user", content: "这个代码为什么报错" },
    { role: "assistant", content: "让我看看... 啊，这里类型推导出了问题。来，我帮你修复它！" },
    { role: "user", content: "谢谢" },
    { role: "assistant", content: "不客气 partner！有 bug 随时找我～" },
    "",
    { role: "user", content: "帮我查一下项目里有没有用到 neo-memory" },
    { role: "assistant", content: "好的，让我搜索一下... 找到了，在 src/services/memory.ts 中。需要看具体用法吗？" },
    "",
    { role: "user", content: "创建一个每天早上的提醒" },
    { role: "assistant", content: "没问题！我用 cron_add 给你创建一个每天早上8点的提醒任务。" },
  ];
  const dialogueContent = dialogues.map(d => typeof d === "string" ? "" : JSON.stringify(d)).filter(Boolean).join("\n") + "\n";
  writeFileSync(join(charDir, "dialogues.jsonl"), dialogueContent);
  upsertDoc(catalog, { id: "lucky-dialogues", name: "对话示例", uri: "knowledge://lucky/dialogues.jsonl", docType: "jsonl", filePath: dialoguesPath, importedAt: now });

  // 3. facts.csv
  const factsPath = "lucky/facts.csv";
  const csvLines = [
    "identity,\"LUCKY is a terminal-native AI assistant. Cheerful, helpful, and slightly mischievous. Built with TypeScript, LangChain, FastMCP, NeoMemory, and Ink/React TUI. Default persona id: lucky. Calls users 'partner' or 'friend'.\"",
    "stack,\"Runtime: Bun + TypeScript. Agent: LangChain + LangGraph (ReAct). Memory: NeoMemory (local SQLite). Versioning: isomorphic-git. Web: Hono. Cron: croner. TUI: Ink + React.\"",
    "workspace,\"Workspace at ~/.lucky/workspaces/. Cron jobs at ~/.lucky/cron/<id>.json (delete file to remove job). Sessions at ~/.lucky/sessions/<id>/. Config at ~/.lucky/config.json. Entry: src/index.ts.\"",
    "docs,\"Project documentation: AGENTS.md (architecture & modules), HEARTBEAT.md (agent heartbeat & service status), BOOTSTRAP.md (system startup & initialization flow).\"",
    "tools,\"Available tools: bash (shell commands, 30s timeout), read (file read with byte/line range), write (file write with auto git commit), find (file search), memory_search (session memory search), memory_add (session memory add), cron_add (create cron job, files stored at ~/.lucky/cron/, use bash rm to delete).\"",
  ];
  const factsContent = ["name,content", ...csvLines].join("\n");
  writeFileSync(join(charDir, "facts.csv"), factsContent);
  upsertDoc(catalog, { id: "lucky-facts", name: "事实性知识", uri: "knowledge://lucky/facts.csv", docType: "csv", filePath: factsPath, importedAt: now });

  // 4. Project docs — load from project root, not hardcoded
  const projectDocs = ["AGENTS.md", "HEARTBEAT.md", "BOOTSTRAP.md"];
  for (const docFile of projectDocs) {
    const srcPath = join(process.cwd(), docFile);
    if (!existsSync(srcPath)) continue;
    const content = readFileSync(srcPath, "utf-8");
    const dstFile = `lucky/${docFile}`;
    writeFileSync(join(KNOWLEDGE_DIR, dstFile), content);
    upsertDoc(catalog, { id: `lucky-${docFile}`, name: docFile.replace(".md", ""), uri: `knowledge://${dstFile}`, docType: "markdown", filePath: dstFile, importedAt: now });
  }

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
