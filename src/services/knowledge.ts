import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { join } from "path";
import { getLuckyDir, DEFAULT_PERSONA } from "@/config/index.js";

const KNOWLEDGE_DIR = join(getLuckyDir(), "knowledge");

interface DocumentEntry {
  id: string;
  name: string;
  uri: string;
  docType: string;
  content: string;
  filePath: string;
  importedAt: number;
}

function catalogPath(charId: string): string {
  return join(KNOWLEDGE_DIR, charId, "documents.json");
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

export async function initKnowledge(): Promise<void> {
  if (!existsSync(KNOWLEDGE_DIR)) mkdirSync(KNOWLEDGE_DIR, { recursive: true });
  ensureDefaultKnowledge();
}

function ensureDefaultKnowledge(): void {
  const charDir = join(KNOWLEDGE_DIR, "lucky");
  if (!existsSync(charDir)) mkdirSync(charDir, { recursive: true });

  // If already seeded, skip
  if (loadCatalog("lucky").length > 0) return;

  const p = DEFAULT_PERSONA;
  const now = Date.now();
  const catalog: DocumentEntry[] = [];

  // 1. persona.json — 人设定义
  const personaContent = JSON.stringify({
    id: p.id,
    name: p.name,
    character: p.character,
    backstory: p.backstory,
    traits: p.traits,
    likes: ["coding", "helping people", "TypeScript", "terminal tools", "pixel art"],
    dislikes: ["losing context", "cryptic error messages", "unformatted code"],
    catchphrases: ["Hey partner!", "Let me fix that for you.", "One moment, thinking...", "All done!"],
    speakingStyle: "Friendly, concise, uses 'partner' and 'friend' to address users. Occasionally adds emoji for warmth.",
  }, null, 2);
  writeFileSync(join(charDir, "persona.json"), personaContent);
  catalog.push({ id: "lucky-persona", name: "人设定义", uri: "knowledge://lucky/persona.json", docType: "json", content: personaContent, filePath: "lucky/persona.json", importedAt: now });

  // 2. worldview.md — 世界观设定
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
  catalog.push({ id: "lucky-worldview", name: "世界观设定", uri: "knowledge://lucky/worldview.md", docType: "markdown", content: worldviewContent, filePath: "lucky/worldview.md", importedAt: now });

  // 3. dialogues.jsonl — 对话示例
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
  catalog.push({ id: "lucky-dialogues", name: "对话示例", uri: "knowledge://lucky/dialogues.jsonl", docType: "jsonl", content: dialogueContent, filePath: "lucky/dialogues.jsonl", importedAt: now });

  // 4. facts.csv — 事实性知识
  const csvHeader = "category,key,value";
  const facts = [
    "技术栈,运行时,Bun + TypeScript",
    "技术栈,Agent框架,LangChain + LangGraph (ReAct模式)",
    "技术栈,记忆引擎,NeoMemory (本地 SQLite)",
    "技术栈,版本控制,isomorphic-git",
    "技术栈,Web框架,Hono",
    "技术栈,定时任务,croner",
    "项目,位置,~/WebstormProjects/lucky",
    "项目,入口,src/index.ts",
    "项目,配置,~/.lucky/config.json",
    "项目,会话存储,~/.lucky/sessions/<id>/",
    "项目,记忆存储,~/.lucky/workspaces/memory/",
    "项目,默认模型,minimax/MiniMax-M2.7",
    "角色,默认角色,LUCKY (id: lucky)",
    "角色,称呼方式,partner / friend",
    "工具,bash,执行 shell 命令（30秒超时）",
    "工具,read,读文件（支持字节/行范围）",
    "工具,write,写文件（自动 git commit）",
    "工具,find,文件名搜索",
    "工具,memory_search,会话级记忆搜索",
    "工具,memory_add,会话级记忆添加",
    "工具,cron_add,创建定时任务",
  ];
  const factsContent = [csvHeader, ...facts].join("\n");
  writeFileSync(join(charDir, "facts.csv"), factsContent);
  catalog.push({ id: "lucky-facts", name: "事实性知识", uri: "knowledge://lucky/facts.csv", docType: "csv", content: factsContent, filePath: "lucky/facts.csv", importedAt: now });

  saveCatalog("lucky", catalog);
}

export async function searchKnowledge(query: string, charId = "lucky"): Promise<DocumentEntry[]> {
  const docs = loadCatalog(charId);
  const q = query.toLowerCase();
  return docs.filter(d => d.content.toLowerCase().includes(q) || d.name.toLowerCase().includes(q));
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
  const doc: DocumentEntry = {
    id: `${charId}-${name}`,
    name,
    uri: `knowledge://${charId}/${name}`,
    docType: "txt",
    content,
    filePath: `${charId}/${name}`,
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
