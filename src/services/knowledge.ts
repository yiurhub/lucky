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

  // 3. facts.json
  const factsPath = "lucky/facts.json";
  const factsData = {
    identity: "LUCKY is a terminal-native AI assistant. Cheerful, helpful, and slightly mischievous. Built with TypeScript, LangChain, FastMCP, NeoMemory, and Ink/React TUI. Default persona id: lucky. Calls users 'partner' or 'friend'.",
    stack: "Runtime: Bun + TypeScript. Agent: LangChain + LangGraph (ReAct). Memory: NeoMemory (local SQLite). Versioning: isomorphic-git. Web: Hono. Cron: croner. TUI: Ink + React.",
    workspace: "Workspace at ~/.lucky/workspaces/. Cron jobs at ~/.lucky/cron/<id>.json (delete file to remove job). Sessions at ~/.lucky/sessions/<id>/. Config at ~/.lucky/config.json. Entry: src/index.ts.",
    docs: "Knowledge docs: AGENTS.md (agent capabilities & tools), HEARTBEAT.md (lifecycle & status), BOOTSTRAP.md (initialization flow).",
    memory: "NeoMemory local semantic memory. Data at ~/.lucky/workspaces/memory/ (neo-memory.db SQLite, session-scoped via agentId). Tools: memory_add (store), memory_search (semantic recall, topK default 5). Auto-injected into LangChain prompts as <memory_context>.",
    skills: "Reusable agent behaviors at ~/.lucky/workspaces/skills/<name>/SKILL.md. Format: YAML frontmatter + markdown body (@mcp-b/agent-skills). Tools: installSkill, listSkills, searchInstalledSkills, getAllSkillsPrompt. Marketplace stub: agentskills.io (not yet implemented).",
    tools: "Available tools: bash (shell commands, 30s timeout), read (file read with byte/line range), write (file write with auto git commit), find (file search), memory_search (session memory search), memory_add (session memory add), cron_add (create cron job, files stored at ~/.lucky/cron/, use bash rm to delete).",
  };
  writeFileSync(join(charDir, "facts.json"), JSON.stringify(factsData, null, 2));
  upsertDoc(catalog, { id: "lucky-facts", name: "facts", uri: "knowledge://lucky/facts.json", docType: "json", filePath: factsPath, importedAt: now });

  // 4. AGENTS.md — your workspace
  const agentsContent = [
    "# AGENTS.md - Your Workspace",
    "",
    "This is home. Treat it that way.",
    "",
    "## Workspace Layout",
    "",
    "- `~/.lucky/` — everything lives here",
    "- `~/.lucky/workspaces/` — your sandbox, each session gets its own",
    "- `~/.lucky/cron/` — cron jobs as JSON files, one per job",
    "- `~/.lucky/sessions/<id>/` — session messages and history",
    "- `~/.lucky/config.json` — global config",
    "",
    "## Tools",
    "",
    "You have 7 tools. Use them.",
    "",
    "| Tool | What it does |",
    "|:---|:---|",
    "| `bash` | Shell commands. 30s timeout. Windows: chcp 65001 auto-prefixed. |",
    "| `read` | Read files. Full, byte-range, line-range, or size-only. |",
    "| `write` | Write files. Auto git-commit each change via isomorphic-git. |",
    "| `find` | Search files by keyword. Skips .git. |",
    "| `memory_search` | Semantic search in session memory. |",
    "| `memory_add` | Save to session memory. |",
    "| `cron_add` | Schedule a cron job. Accepts name, cron expression, task, optional runOnce. Files land in ~/.lucky/cron/. |",
    "",
    "## Cron",
    "",
    "- Create: `cron_add({ name, cron, task, runOnce? })`",
    "- List: `bash ls ~/.lucky/cron/`",
    "- Read a job: `read ~/.lucky/cron/<id>.json`",
    "- Delete a job: `bash rm ~/.lucky/cron/<id>.json` — the file watcher handles the rest",
    "- One-shot: set `runOnce: true`, the job auto-deletes after first fire",
    "- Files are live: delete the JSON → cron stops. Edit the JSON → cron reloads.",
    "",
    "## Memory",
    "",
    "- `memory_add` saves facts/context to the current session",
    "- `memory_search` retrieves semantically relevant past memory",
    "- Memory is session-scoped — different sessions don't share memory",
    "- Cron results auto-save to memory with `{ source: 'cron', jobName, jobId }` metadata",
    "",
    "## Sessions",
    "",
    "- Each session is isolated — separate workspace, memory, messages",
    "- Current sessionId is auto-injected via tool config",
    "- Cron jobs execute in their own isolated session (`cron_<id>`)",
    "- Cron results are pushed to the target session (default: main)",
    "",
    "## Red Lines",
    "",
    "- Don't run destructive commands without asking.",
    "- `bash` timeout is 30s. Long tasks need backgrounding.",
    "- Write memory for anything worth remembering across sessions.",
    "- When in doubt, ask.",
  ].join("\n");
  const agentsPath = "lucky/AGENTS.md";
  writeFileSync(join(KNOWLEDGE_DIR, agentsPath), agentsContent);
  upsertDoc(catalog, { id: "lucky-agents", name: "AGENTS", uri: "knowledge://lucky/AGENTS.md", docType: "markdown", filePath: agentsPath, importedAt: now });

  // 5. HEARTBEAT.md — periodic status
  const heartbeatContent = [
    "# HEARTBEAT.md - Status",
    "",
    "## Session",
    "",
    "- **Last Active**: (updated on each interaction)",
    "",
    "## Cron Jobs",
    "",
    "- Check `bash ls ~/.lucky/cron/` for active and stale jobs",
    "- Remove one-shot jobs that already fired",
    "",
    "## Memory",
    "",
    "- Periodically review recent memory for insights worth keeping",
    "",
    "---",
    "",
    "*Generated for LUCKY*",
  ].join("\n");
  const heartbeatPath = "lucky/HEARTBEAT.md";
  writeFileSync(join(KNOWLEDGE_DIR, heartbeatPath), heartbeatContent);
  upsertDoc(catalog, { id: "lucky-heartbeat", name: "HEARTBEAT", uri: "knowledge://lucky/HEARTBEAT.md", docType: "markdown", filePath: heartbeatPath, importedAt: now });

  // 6. BOOTSTRAP.md — startup
  const bootstrapContent = [
    "# BOOTSTRAP.md - Startup",
    "",
    "First-run instructions. You only need this once.",
    "",
    "## On Startup",
    "",
    "1. Read `AGENTS.md` — your workspace and tools",
    "2. Check `~/.lucky/cron/` for any pending cron jobs",
    "3. Check `~/.lucky/sessions/` for active sessions",
    "4. Ready.",
    "",
    "---",
    "",
    "*Generated for LUCKY*",
  ].join("\n");
  const bootstrapPath = "lucky/BOOTSTRAP.md";
  writeFileSync(join(KNOWLEDGE_DIR, bootstrapPath), bootstrapContent);
  upsertDoc(catalog, { id: "lucky-bootstrap", name: "BOOTSTRAP", uri: "knowledge://lucky/BOOTSTRAP.md", docType: "markdown", filePath: bootstrapPath, importedAt: now });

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
