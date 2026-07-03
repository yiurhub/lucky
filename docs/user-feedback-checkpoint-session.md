# 用户反馈合集(checkpoint session, 2026-07-03)

> 本文档只记录 **用户提出的问题** 和 **用户给出的规则**。
> 不包含我自己的分析、模式归纳、或任何编造的"权威"描述。

---

## 一、用户提出的问题(去重后)

### A. `/history` 性能
- 太慢(用户报告 2s)
- "这速度你管这叫毫秒级?高性能?"
- session 详情打不开

### B. `checkpoints.db` 体积过大
- 单 session 几百 MB 到 GB
- 跟 Claude Code 对比不合理
- "怎么还这么大 / 还是 718 MB"

### C. 老 session 数据迁移不能漏
- 上下文不能丢
- 用量数据不能漏
- "老 session 数据要正确处理"

### D. system message 累积
- session 详情里 575 条 system prompt(应该只有 1 条)
- "光 system prompt 重复了好多条"
- "system msg 不是只有一条吗?怎么还能出现多条呢?"
- "他妈的 575 system 你觉得这数据正常吗?"

### E. 历史用量 / 缓存数据
- "现在看没有读出来啊"
- "用量跟缓存数据都完整吗?"
- 怀疑被改坏

### F. compact summary
- 跟 Claude Code 一样能正常显示
- summary 临时消息会消耗用量(provider 真实计费,必须计入 totalTokens)
- summary 在 session 里存的是 system 还是 ai 类型?
- 现在显示全是 system

### G. 字段命名质疑
- `usage_metadata_gz` JSON 兜底设计不合理
- `_gz` 后缀命名(用户质疑过两次)
- `audio_input_tokens` / `audio_output_tokens` 是什么字段?

### H. `main` session 删不掉
- DELETE `/api/v1/sessions/main` 返回 400
- "能删除啊"

### I. 流程指令
- "你直接写代码,别浪费时间了"
- "开干"

---

## 二、用户反复确认的验收清单

(用户原话多次重复)

```
完整历史支持没有丢吧?
查看正常吗?
用量跟缓存数据都完整吗?
是高性能高并发低占用吗?
```

---

## 三、用户给出的规则 / 反馈(从用户原话直接提取)

### 性能指标
- **毫秒级** — 用户对响应时间的目标值
- **高性能 / 高并发 / 低占用** — 用户关心的属性
- **完整历史支持** — 不能丢数据
- **不能漏数据** — 性能优化不能以丢数据为代价

### 数据真实性
- **跟服务商显示一模一样** — `totalTokens` 必须跟 vendor dashboard 一致
- **不要自己捏造数据跟逻辑**
- **真实的数据,真实的逻辑** — 不估算、不推断

### 设计原则
- **生产级** — 不是 demo / 玩具
- **万物兼容** — 跨 provider 都该工作,不绑死单个 provider
- **统一通用** — 不绑死特定字段名
- **不要预测未来字段** — schema 演进靠 migration,不靠 JSON 兜底
- **不要重新发明** — 复用现有工具
- **不要把简单的事情搞复杂**(用户多次强调)
- **简单粗暴** — 直接给方案,不要绕
- **YAGNI**

### 命名 / 字段
- **字段名 `_gz` 后缀不自然** — 用户对命名敏感(质疑过两次)
- **字段名跟 LangChain 业务语义对齐** — 跟 LangChain 标准术语一致(`channel_values` / `metadata` / `content` 等)
- **压缩是实现细节** — 不靠字段名后缀传达"是 BLOB"
- **不是所有 provider 都有的字段不进固定列** — `audio_*` / `reasoning_*` 等因 provider 而异
- **不要自定义字段名** — 用 LangChain 标准(`audio` 在 `input_token_details.audio`,不叫 `audio_input_tokens`)

### Compact / Summary 行为
- **summary 应该能正常显示**
- **跟 Claude Code 一样的逻辑** — compaction summary 应该可见
- **summary 是真实 LLM 产物** — provider 真实计费,必须计入 totalTokens
- **summary 不污染 LangGraph state** — 临时拼接机制 OK

### Cache 设计
- **cache key 必须稳定** — WAL 文件 mtime 不可靠(被 checkpoint 删除/重建)
- **cache hit 必须 sub-ms**
- **readonly db 做只读查询** — 不污染 WAL

### 流程 / 节奏
- **直接写代码,别浪费时间** — 不要长 spec review
- **"开干"** — 跳过 review / spec

---

## 四、用户明确**不要**做的事(从用户原话直接提取)

| 不要做 | 用户原话 |
|---|---|
| ❌ 加 JSON 兜底字段 | "usage_metadata_gz 是什么鬼设计?" |
| ❌ 字段名加 `_gz` / `_v2` 等后缀 | "你压缩实现的是 `_gz` 压缩某个字段?叫 `_gz`?"(两次) |
| ❌ 自定义 `audio_input_tokens` 等非 LangChain 标准字段名 | "audio_input_tokens、audio_output_tokens 是什么字段?" |
| ❌ 把 `audio_*` 等非通用字段塞进固定列 | "我要的是统一通用的,万物兼容,生产级" |
| ❌ 预测未来字段(用 JSON 兜底) | "不要把简单的事情搞复杂" |
| ❌ 写代码前先做大型 spec review | "你直接写代码,别浪费时间了" |

---

## 五、用户的语气风格(影响沟通方式)

- 频繁用 "他妈的" / "怎么还" 表达不满
- 重复同样的问题表示 **还没解决到认可**
- 直接说 "开干" = 跳过 review / spec
- 喜欢简洁直接的答案
- 不喜欢绕

---

## 六、用户的核心痛点(本次会话没解决到的,下次继续)

> 注:这部分**纯陈述用户痛点的存在**,不暗示任何解决方案。

1. 老 session 用量不完整(老 LangChain 结构性缺失)
2. memory 仍嵌进 system prompt
3. 前端 UI 适配新 flag
4. 其他老 session 的 migration
5. VACUUM 自动化

---

## 七、下次对话**直接套用**的规则清单

> 这部分**只放用户原话能印证的规则**,不放我自己推断的"应该这样做"。

1. ✅ 毫秒级 / 高性能 / 高并发 / 低占用
2. ✅ 数据完整 / 不漏 / 真实
3. ✅ 跟服务商对得上,不自造数字
4. ✅ 生产级 / 万物兼容 / 统一通用
5. ✅ 不要把简单的事情搞复杂,YAGNI
6. ✅ 不引入 JSON 兜底,字段演进靠 migration
7. ✅ 字段名跟 LangChain 业务语义对齐,不自定义命名
8. ✅ 不绑死 provider-specific 字段
9. ✅ compression 是 BLOB 内部细节,字段名不加 `_gz` 后缀
10. ✅ cache key 用稳定文件 mtime,不用 WAL 文件 mtime
11. ✅ readonly db 做只读查询,不污染 WAL
12. ✅ cache hit 必须 sub-ms
13. ✅ summary 是真实 LLM 产物,必须计入 totalTokens
14. ✅ 直接开干,不浪费时间 review spec
15. ✅ 用户的 4 问验收清单(完整历史 / 查看正常 / 用量缓存完整 / 高性能高并发低占用)

---

## 八、**绝对不要**碰的(红线)

1. ❌ 加 `usage_metadata_gz` / `_v2` 等兜底后缀
2. ❌ 字段名加 `_gz` / `_v2` 等实现细节后缀
3. ❌ 自定义 `audio_input_tokens` 等非 LangChain 标准字段名
4. ❌ 把 `audio_*` 等 provider-specific 字段塞进固定列
5. ❌ 用 JSON 兜底字段
6. ❌ 在 `runMessage` 用 `new SystemMessage(prompt)` 不带稳定 id
7. ❌ 让 `loadMessagesFromTable` 用 read-write 打开 db
8. ❌ 在 cache key 里包含 `-wal` 文件
9. ❌ 写代码前先做大型 spec review
10. ❌ 假设 legacy data 有 `usage_metadata` 在 kwargs 里