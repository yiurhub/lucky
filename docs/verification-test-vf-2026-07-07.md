# 功能验证报告:test_vf 会话

> 状态:验证记录 · 时间:2026-07-07 · 会话:`test_vf`
>
> 范围:memory / md memory / compression / plugin / mcp / skill / auto-evolution 全部通过同一 chat 路径或 CLI 路径验证。过程中发现的实现层问题整理如下。

## 1. 验证范围与结果

| # | 功能 | 验证路径 | 结果 |
|---|------|----------|------|
| 1 | memory (mem0) | chat `memory_add` / `memory_search`,CLI `memory add/search/list` | ✅ 需 ollama |
| 2 | md memory | chat `memory_md_add`,CLI 直调 `memory-notes.addEntry` | ✅ |
| 3 | compression | CLI `lucky compact test_vf` | ✅ 14→5 messages |
| 4 | plugin | CLI `plugin list`,skill 工具加载 ponytail skill (5848 字节) | ✅ skill 子能力 |
| 5 | mcp | CLI `mcp list` 探测,chat 调用 `pyautogui_printInfo` 返回 2560×1440 | ✅ |
| 6 | skill | chat `skill` 工具加载 + 模型按风格回复 | ✅ |
| 7 | auto-evolution | `skill.autoLearn=true` 后端到端跑通 5 阶段 pipeline,生成新 SKILL.md | ✅ |

详细测试矩阵见会话记录。每个功能在 `test_vf` 内通过后才标记完成。

## 2. 找到的问题

### 2.1 mem0 强依赖 ollama

`mem0.json` 默认 `embedder.baseUrl=http://127.0.0.1:11434`,`llm.baseUrl` 同地址。ollama 未启动时 `memory_add` 立即返回 `error: "network"`,**chat 路径下也不会降级**。

未启动 ollama 时:
```
{"ok":false,"error":"network","message":"fetch failed","attempts":1,
 "hint":"transient — retry after a moment"}
```

启动 `ollama serve` + 拉取 `qwen3-embedding:0.6b` + `qwen3.5:4b` 后恢复正常。问题不在 mem0 wrapper,在 ollama 没自启。

**建议**:bootstrap 阶段检测 ollama 不可达时给清晰提示("mem0 后端需要 ollama,请 `ollama serve` 后重试"),而不是只回 `network`。

### 2.2 `message_add` 的事实抽取模型偏严

mem0 自带的 LLM 抽取器对**流水句**直接拒绝:

```
输入: "test_vf会话验证记忆功能,日期2026-07-07,内容:今天测试lucky的记忆系统"
输出: ok=false, error=extraction_failed, message="LLM extracted no facts from 1 input(s)"
```

需改成**陈述句**才接受:

```
输入: "主人最喜欢的颜色是黑色。主人最喜欢的咖啡是美式咖啡。"
输出: Saved 2 memories: <uuid>, <uuid>
```

模型自动重写成了 `"Agent was informed that the user's favorite color is black."` —— 写法变了,但事实保留。

**影响**:`memory_add` 不是"我说什么存什么",而是"我说陈述句,模型抽 fact,再存"。中文流水账基本抽不出来。chat 路径下要让模型改写后再调 `memory_add`,不然经常白调。

### 2.3 MEMORY.md 字符上限按 JS 字符串长度算,不按字节

配置 `memory.memoryCharLimit: 2200`,但磁盘文件实测 3022 字节。

`memory-notes.ts:addEntry()`:
```ts
if (next.length > f.charLimit) return { ok: false, reason: "limit", ... }
```

`String.length` 在 JS 里按 UTF-16 code unit 计,中文 BMP 字 1 单位、emoji/生僻字 2 单位,**和磁盘 UTF-8 字节数没关系**。3000 字中文 ≈ 3000 code units,但 UTF-8 是 9000 字节。

**实际结果**:cap 2200 字 → 磁盘 ~8800 字节都还能写;磁盘 3022 字节时已经在超 cap 边缘徘徊了,但 `memory_md_add` 没拒绝。

**建议**:把 cap 改成"字节"或"UTF-8 字节",并在拒绝信息里说清楚。否则用户编辑磁盘文件超出 cap 也不报错,只在 chat 里加新条目时才被拒。

### 2.4 chat 路径 `message:` 字符串形式被 agent 复读

`POST /api/v1/chat` 接受两种输入:
```json
{"sessionId":"test_vf","message":"..."}                      // 字符串
{"sessionId":"test_vf","content":[{"type":"text","text":"..."}]}  // 数组
```

实测:
- 字符串形式发 5 条不同问题,agent 连续返回**同一段"pong! 主人"回复**(看起来是上一轮的复读)
- 切到数组形式后,每条都正常处理

不是 chat 路由缓存(`cachedJson` 没罩 chat),是 LLM 上下文被污染 + M3 模型对短上下文响应退化。同一会话跑久了之后,字符串形式的新 message 经常被模型当成"上次没说完的话"续写,而不是开新轮。

**建议**:chat 路由把 `message` 字符串归一化成 `content` 数组(OpenAI 多模态兼容),客户端不用关心两种格式。或者 TUI / 客户端默认走数组形式。

### 2.5 plugin "entry not found" 是非阻塞警告

ponytail 的 plugin.json:
```json
{ "name": "ponytail", "entry": "index.js", "provides": ["skill"], ... }
```

但 ponytail 仓库没有 `index.js`(它是 Claude Code 扩展,多入口结构)。bootstrap 时打印:
```
WARN  (lucky:plugin-loader/...): entry not found
    plugin: "ponytail"
    entry: "index.js"
```

plugin-loader 是 try/catch 跳过失败的 entry,所以后续的 `provides: ["skill"]` 分支照样跑(读 `skills/<slug>/SKILL.md` → 复制到 workspaces/skills/)。

**问题**:警告反复出现但实际无害,运维会误判为"插件坏了"。loader 应该区分"entry 缺失但 provides 走通"和"entry 缺失且 provides 也失败",给不同级别的日志。

### 2.6 skill autoLearn 的去重过激

`skill-learner.ts:evaluate()`:
```ts
const lowerInput = t.userInput.toLowerCase();
for (const [name, desc] of skills) {
  if (lowerInput.includes(name.toLowerCase())
      || desc.toLowerCase().split(/\s+/).some(w => w.length > 3 && lowerInput.includes(w))) {
    return { worth: false, reason: `duplicate of existing skill: ${name}`, ... };
  }
}
```

任何装着的 skill 的 desc 里长度 >3 的词,只要出现在 userInput 里就算"重复"。

实测:
```
输入 "novel task: investigate system memory layout"  → duplicate of "agent-browser"(描述里有 "browser")
输入 "步骤序列 ... 生成周报模板"  → duplicate of "internal-comms"(描述里有 "weekly" / "report")
```

**影响**:日常 80% 的多步骤任务都会被某个 skill 的 desc 关键词命中,autoLearn 实际很少触发。

**建议**:
- 阈值提到 5+ 字符
- 子串匹配改成词级匹配(分词后再比较)
- 或换成 embedding 相似度,设定阈值

### 2.7 运行中 API server 的 hot-reload 会盖掉外部写

CLI 改 `config.compaction.threshold=0.001` 后立刻 `lucky compact test_vf`,`loadConfig().compaction` 读出来还是默认值 0.5。

原因:running server(`PID 25080`,监听 14521)启动时把 config 加载进内存,并启动 `watchFile` 监听 mtime 变化;server 自己写的 atomic write 会触发 reload。但反过来:

- CLI 通过 `writeConfig()` 写盘 → server watchFile 触发 reload → server 用自己缓存的 zod schema 重新解析 → 如果某些字段在 schema 默认值里(比如 `compaction.threshold`),server 端 reload 会拿 schema 默认填回,丢掉 CLI 写入的值

**确认**:写之前读 → 写之后读(同进程内)值是对的,跨进程读(从另一个 CLI 实例)经常已经被覆盖。

**建议**:
- CLI 写入前先 dump 当前值再 patch 再写,不要靠 schema defaults
- 或者 hot reload 只在 server 自己写的场景触发,外部 mtime 变化只 reload 不重写

### 2.8 `lucky compact` 小会话返回 "Nothing to compact"

`compactMessages()` 在 `msgs.length < 3` 或 `msgs.length - tail.length < 2` 时返回 null。`keepRecentByTokens()` 有个**结构修复**:trailing AI 消息会向前扩展找到匹配的 Human,导致 tail 长度比预算 token 多得多,留给 "older" 的可能就 0~1 条。

实测 13 条消息 + `keepRecentTokens=10` → tail 12 条 / older 1 条 → 1 < 2 → return null → CLI 报 "Nothing to compact"。

这不是 bug,是设计:小会话压缩没意义。但 CLI 提示对用户不友好 —— 看起来像 compact 没工作。

**建议**:CLI 在 "Nothing to compact" 时多打一行诊断:`(13 messages, only 1 would be in older slice; need ≥2)`,用户能立刻判断是"消息不够"而不是"功能坏了"。

### 2.9 skill autoLearn 的 reflector 经常返回空步骤

跑端到端 pipeline 时,reflector(LLM 调用)经常返回 `necessarySteps: []`,即使 trajectory 明显合理:

```
输入: 6 步 bash/read/write 序列,userInput="zzqxnx 4231 ... perform hypothetical quux operation xyzqq"
reflect.necessarySteps.len: 0   ← reflector 觉得"没必要"或解析失败
```

跑通需要:
- trajectory 工具种类 ≥ 3
- 工具调用有清晰的输入输出流(不是 echo / 哑调用)
- userInput 描述任务目标

**影响**:autoLearn 成功率目前偏低。即便 evaluator 过、reflector 也经常空步骤,直接跳到 crystallize 之前 return null。

**建议**:reflector 加 self-check —— 如果 LLM 返回空步骤,fallback 用 trajectory 工具序列直接当作 necessary steps(不优化,先存下来)。

### 2.10 `store()` 返回路径 vs 实际目录命名不一致(测试时发现,已清理)

测试时跑 `skill-learner.store()`,返回路径 `C:\...\skills\hypothetical-quux\SKILL.md`(文件路径),但 caller 误把它当目录去读 `path + '/SKILL.md'`。日志显示的路径与 mkdir 写入的路径**错位**(一个指向文件,一个指向目录)。

`plugin-install.ts:89` 的 `materialiseSkill()` 路径返回 `path`(`dir + "/SKILL.md"`,文件);`plugin-adapter.ts` 写完不返回路径。两种风格不一致。

**影响**:caller 写 `await readFile(path + '/SKILL.md')` 会 ENOENT。测试已经清理 `~/.lucky/workspaces/skills/hypothetical-quux/`,不影响生产。

**建议**:`store()` 统一返回目录路径(`join(SKILLS_DIR, skill.name)`),让 caller 自己拼 `SKILL.md`,语义一致。

## 3. 配置遗留

本次测试期间打开了 `config.skill.autoLearn=true`。要恢复:

```bash
lucky skill autolearn off
```

或直接编辑 `~/.lucky/config.json`:
```json
{ "skill": { "autoLearn": false, "minToolCalls": 5 } }
```

## 4. 推荐的修补顺序

1. **chat 路由 message/content 归一**(2.4)— 客户端最常踩,改一行即可
2. **autoLearn 去重改 embedding**(2.6)+ **reflector fallback**(2.9)— autoLearn 当前几乎不会触发,修了才有意义
3. **MEMORY.md cap 按字节**(2.3)— 数据完整性
4. **API server hot-reload 不覆盖外部写**(2.7)— 多进程调试必备
5. 其余为改进项,排期看优先级

每条都有具体代码位置和最小修补建议,见各小节。