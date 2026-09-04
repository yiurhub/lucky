# Lucky 项目改造需求（最终完整版）

## 一、当前状态与目标

项目已完成去 AionUI 及自研 ACP、aioncore、自研 TUI 的清理工作。后续开发不再涉及 AionUI，所有功能与界面均以 deepseek-harness（dsh）为唯一标准。

### 核心原则
1. **禁止自研**：一切功能、界面、样式、主题、插件均以 deepseek-harness 为准。除 Lucky 品牌图标与标题外，不自行发明、不简化、不修改、不额外编写样式。
2. **内联 dsh**：Agents 窗口所有功能与界面完全由 deepseek-harness 提供，保持上游同步，禁止本地重写。
3. **dsh 前端功能零改动（最高优先级）**：dsh 的前端功能（包括但不限于输入框、上下文图标、Deep diving 提示、消息渲染、思考过程展示、审批/ask 界面、会话管理界面等）必须保持 dsh 原样，**不得因为切换 lucky-loop 而丢失、改变或替换任何 dsh 原有功能**。lucky-loop 只是替换后端执行引擎，前端所有 UI 和交互逻辑完全由 dsh 原生提供。
4. **全模块插件化**：Lucky 的所有后端能力均以 dsh 插件形式存在，能与其他官方/社区插件原生级协作。所有功能性模块（tools、skills、mcp、providers、session、filesystem、permissions 等）均遵循 dsh 插件规范，与 dsh 原生插件完全一致。
5. **前端审批/ask 默认弹窗**：默认开启弹窗展示，提供配置项可切换为 dsh 内联，两种模式均需保证功能一致。**审批/ask 的前端界面由 dsh 原生提供，lucky 插件只负责后端逻辑，不替换前端 UI。**
6. **窗口样式统一**：所有前端窗口（控制台、agents、审批、ask 等）统一复用同一套 dsh 窗口样式；审批/ask 窗口标题栏只展示关闭按钮。
7. **控制台窗口整体重构**：使用 deepseek-harness 样式设计，不再沿用旧样式。
8. **样式体系：dsh 官方方案**：所有样式一律采用 dsh 官方样式方案（CSS Modules + `--dsw-*` 设计 token），禁止使用 Tailwind 或其他原子化 CSS 框架。
9. **模型/Session/MCP/Skill/Filesystem/Tools/Providers/Cron/Task 集成**：所有模块与 dsh 原生完全互通，无任何差异。
10. **Session 架构设计对齐**：Lucky 的 Session 架构设计必须与 dsh 原生 Session 架构完全相同，不自行发明任何设计。Lucky Session 与 dsh Session 就是同一个东西，无任何区别，原生互通。
11. **Filesystem 架构设计对齐**：Lucky 的 Filesystem 架构设计必须与 dsh 原生 Filesystem 架构完全相同，不自行发明任何设计。Lucky Filesystem 与 dsh Filesystem 就是同一个东西，无任何区别，原生互通。
12. **窗口间对话同步**：live2d 窗口对话气泡应同步显示在 agents 窗口（dsh）；agents 窗口发起的对话不在 live2d 显示，除非通过 `send_message` 定向到 live2d 对应绑定的 session agent 才显示气泡。
13. **审批/ask 路由**：两个窗口谁发起的对话，对应的审批、ask 就归属那个窗口消费，避免两个窗口同时弹出审批/ask 或重复显示。
14. **Loop 可切换且功能 1:1 对等**：
    - Lucky loop 与 dsh loop 可以切换使用，用户可在 dsh/lucky 设置窗口中可视化切换默认 loop，切换后无需重启，动态生效。
    - 两种 loop 输出格式一致，Session 数据互操作无缝衔接。
    - **Lucky loop 只是替换后端执行引擎，前端所有 dsh 功能（输入框、上下文图标、Deep diving 提示等）必须完全保留，不得丢失或改变。**
    - **Lucky loop 必须 1:1 对照 dsh loop 的全部后端能力，不允许缺失任何 dsh 功能。** 切换为 Lucky loop 后，用户可使用的功能必须与 dsh loop 完全一致，包括但不限于 session、filesystem、tools、skill、mcp、cron、task、permissions、slash commands、gateway 以及所有 dsh 插件能力。
    - dsh loop 同样能使用 Lucky 的一切能力。
    - 两者就是亲兄弟无异类，无缝使用，原生互通支持，不存在任何能力隔离、功能缺失或"异物感"。
15. **权限模式插件化**：Lucky 的权限模式（permissions mode）必须作为独立插件实现，能够跟随 loop 切换而替换 dsh 原生的三种权限模式。Lucky 权限插件与 dsh 原生权限模式完全兼容，用户可自由选择使用 Lucky 的权限插件或 dsh 原生权限模式，两者无区别，原生互通。
16. **插件安装兼容**：Lucky 可以直接安装 dsh 的 plugin，dsh 的所有功能跟细节全部能用。Lucky 也是一切皆插件，跟 dsh 一样的设计理念。`dsh plugin --profile <环境> add <目标>` 在 lucky 里面可以用 `lucky plugin --profile <环境> add <目标>`，内部走 dsh 的插件安装逻辑，仅兼容项目用 lucky 的 command 头。
17. **CLI 命令行完全兼容**：Lucky 与 dsh 的 CLI 命令完全一致，所有 dsh 命令均可用 `lucky` 命令头替代，内部逻辑直接复用 dsh，不自行开发，行为与 dsh 完全相同，无任何区别。
18. **Slash Commands 原生互通**：对话输入框中的 `/` 斜杠命令必须原生互通。dsh 对话输入框中输入的 `/命令`，Lucky 也能用；Lucky 对话输入框中输入的 `/命令`，dsh 也能用。两者共用同一套 slash command 注册表和解析逻辑，无任何隔离或缺失。
19. **Provider 默认值对齐**：**dsh 的默认 deepseek provider 必须也作为 Lucky 的默认 provider，两者原生支持，原生互通，逻辑一样。** 不允许因为引入 Lucky 而改变或替换默认 provider，用户开箱即用的体验与 dsh 完全一致。
20. **生产级高性能**：Electron 渲染与 Lucky 后端均需达到生产级性能标准，毫秒级响应，低资源占用。
21. **语音输入优化**：live2d 窗口语音热键监听优化，避免首次按住卡顿；监听动画重新设计，更符合语音监听状态。
22. **架构清理与重构**：清理不良设计、目录结构、组件；公共/公用组件拆分，变量名统一，消除重复代码。
23. **注释规范**：注释精简、简单、易读，不出现垃圾注释、无用注释、废话注释，生产级可维护性高。
24. **全面代码风格规范**：前后端项目均需添加 `.prettierrc.json` 和 `.eslintrc.js`，详细规范见第十六节，确保统一代码风格、静态检查与注释质量，可维护性达到生产级。

---

## 二、源码与开发文档（开发必读）

- **deepseek-harness 源码**（唯一实现标准）：`~\WebstormProjects\deepseek-harness`
- **开发文档**：
  - `docs/development.md`
  - `docs/architecture.md`
  - `docs/web-styling.md`（样式方案必读）
  - `AGENTS.md`

所有涉及 dsh 插件开发、接口调用、生命周期管理、数据格式定义、样式实现、命令行接口、slash command 的部分，一律以这些文档及 dsh 源码为准，禁止凭想象实现。

---

## 三、Agents 窗口：内联 deepseek-harness

1. 不再自行研发 Agents 窗口。
2. 将 dsh 中的 Agents 窗口整体内联，保持与 dsh 上游完全一致。
3. 保持上游同步：当 dsh 更新时，Agents 窗口自动同步更新（采用依赖引用、git submodule、构建时同步等方式）。
4. 仅允许品牌替换：侧边栏 icon 替换为 Lucky 图标，title 替换为 “Lucky Agents”，其余界面、文案、样式、交互不得改动。

---

## 四、Lucky 全模块插件化改造

### 1. 插件化清单
将以下模块全部改造为 dsh 插件，且遵循 dsh 对每个具体能力的插件化模式：

| 模块 | 位置 | 插件化要求 |
|------|------|------------|
| agent loop core runtime | 后端 | 作为 loop 插件，可切换，输出格式与 dsh 默认 loop 完全一致，**只替换后端执行引擎，不涉及前端 UI** |
| **session** | 后端 | Session 管理插件，架构设计与 dsh 原生 Session 完全一致 |
| **filesystem** | 后端 | 文件系统插件，架构设计与 dsh 原生 Filesystem 完全一致 |
| **permissions mode** | 后端 | 权限模式插件，提供 Lucky 自定义的权限模式，可替换 dsh 原生三种权限模式，与 loop 绑定切换 |
| **slash commands** | 后端 | 斜杠命令插件，与 dsh 原生 slash command 机制完全一致，共用注册表 |
| 审批（approvals） | 后端 | 审批插件，**后端逻辑插件，前端 UI 由 dsh 原生提供** |
| ask | 后端 | ask 插件，**后端逻辑插件，前端 UI 由 dsh 原生提供** |
| **tools** | 后端 | 每个工具独立插件，命名遵循 `plugin-tool-*`，与 dsh 原生工具插件格式完全一致 |
| provides | 后端 | 提供者插件，对外能力 |
| memory | 后端 | 记忆插件 |
| effort | 后端 | effort 插件 |
| 知识库 | 后端 | 知识库插件 |
| **MCP** | 后端 | 每个 MCP 连接或服务作为独立插件 `plugin-mcp-*`，与 dsh 原生 MCP 插件兼容 |
| **Skill** | 后端 | 每个技能独立插件 `plugin-skill-*`，与 dsh 原生 Skill 插件兼容 |
| **providers** | 后端 | 模型提供者插件，每个 provider 独立插件，配置格式直接引用 cc-switch 的四种加两种认证格式，**默认 deepseek provider 与 dsh 完全一致** |
| **cron** | 后端 | 定时任务插件，与 dsh 原生 cron 插件格式一致 |
| **task** | 后端 | 任务插件，与 dsh 原生 task 插件格式一致 |
| **gateway** | 后端 | Gateway 后端管理插件，提供可视化页面所需的数据与接口 |
| 其他自研 plugins | 不限 | 全部改造为 dsh 插件，遵循相同模式 |

### 2. 插件开发规范
- 遵守 dsh 插件开发指南（`docs/development.md`）中定义的全部规范。
- 插件接口、生命周期（加载、初始化、执行、销毁）与 dsh 框架严格对齐。
- 输出数据结构、消息格式、事件格式与 dsh 原生一致。
- 能与其他 dsh 插件（官方/社区）无冲突运行，支持服务共享、数据传递、生命周期同步。
- 插件元信息完整（名称、版本、依赖、能力描述）。
- 插件代码风格、错误处理、日志输出符合 dsh 社区标准。
- **特别强调：session、filesystem、tools、skills、mcp、providers、cron、task、gateway、permissions mode、slash commands 均采用 dsh 的插件发现机制，不允许自定义注册方式或包装容器。**

### 3. Loop 插件设计约束（核心要求）
- **Lucky loop 是一个后端插件，只替换“执行循环”这个环节，绝不涉及前端 UI 的替换或修改。**
- **dsh 前端所有功能必须完整保留**，包括但不限于：
  - 输入框的上下文图标
  - “Deep diving...” 提示
  - 消息列表渲染（思考过程、工具调用展示、token 使用量等）
  - 审批/ask 弹窗或内联界面
  - 会话管理界面
  - 设置界面
  - 所有 slash commands 的提示和交互
- **切换 lucky-loop 后，上述前端功能必须与使用 dsh loop 时完全一致，无任何缺失或变化。**
- Lucky loop 输出格式必须与 dsh 默认 loop 完全一致（消息结构、tool 调用格式、上下文格式、错误格式等），确保 dsh 前端能正确渲染。
- 如果 dsh 前端有“Deep diving...” 这类特定状态的展示，lucky-loop 必须输出相同格式的数据，触发相同的展示逻辑。

### 4. 可视化切换
- 在 dsh 设置界面和 Lucky 设置界面中均需提供 Loop 切换选项（可视化 UI），用户可选择默认 loop（Lucky loop 或 dsh loop），切换后动态生效，无需重启。
- 切换 loop 后，现有 Session 不受影响，可继续使用；两种 loop 生成的 Session 数据结构一致，能够互相打开、恢复上下文。
- **权限模式跟随切换**：当用户切换 loop 时，对应的权限模式插件也应自动切换（Lucky loop 使用 Lucky 权限模式，dsh loop 使用 dsh 原生权限模式，除非用户手动指定其他组合）。

### 5. 能力完全对等
- Lucky loop 必须能调用 dsh 生态中的**一切能力**：session、filesystem、tools、skill、mcp、cron、task、gateway、permissions、slash commands 以及所有 dsh 插件提供的服务。
- dsh loop 必须能调用 Lucky 生态中的**一切能力**，同样 1:1 对等。
- 两者之间不存在任何能力隔离、功能缺失或边界。

### 6. 默认启用策略
- 默认加载 Lucky loop runtime 插件，但用户可配置切换为 dsh 默认 loop。
- 默认加载 session、filesystem、permissions mode、slash commands、tools、memory、effort、知识库、MCP、Skill、cron、task、gateway 等后端插件。
- 默认加载审批、ask 插件（后端逻辑），前端 UI 由 dsh 原生提供。
- 可通过配置将审批/ask 切换为 dsh 内联模式，切换后无需重启，动态生效。

---

## 五、Session 架构设计对齐（原生互通，无区别）

### 1. 架构设计完全对齐
Lucky 的 Session 架构设计必须与 dsh 原生 Session 架构**完全相同**，包括但不限于：

- **存储引擎**：使用与 dsh 相同的存储引擎和数据库 schema。
- **数据结构**：Session 的字段、类型、元数据、关联关系与 dsh 原生完全一致。
- **存储路径与索引**：文件存储路径、索引机制、分片策略与 dsh 原生一致。
- **生命周期管理**：Session 的创建、打开、保存、恢复、删除、重命名等操作行为与 dsh 原生一致。
- **侧边栏展示**：平铺显示，按 cwd 分组，标题生成逻辑与 dsh 原生一致。不创建任何自定义分组或容器，不自行发明包装。
- **模型绑定**：新会话自动填充 `config.json` 中 `primary` 默认模型；对话使用 Session 内保存的模型；支持热更新（参考 claude code 机制），会话内切换立即生效，修改 `config.json` 的 `primary` 不影响已有会话。
- **版本控制与迁移**：与 dsh 原生版本控制策略一致，确保旧数据可平滑迁移。

### 2. 原生互通无区别
- **Lucky Session 与 dsh Session 就是同一个东西**：不区分来源，不标记“Lucky 专有”或“dsh 专有”。
- 用户可以：
  - 在 dsh 中打开 Lucky 创建的 Session，无任何提示或转换。
  - 在 Lucky 中打开 dsh 创建的 Session，无任何提示或转换。
  - 使用任意 loop 继续对话，上下文无缝衔接。
  - 在 dsh 和 Lucky 之间自由切换，Session 状态完全一致。
- 删除、重命名、搜索、归档等所有操作在两边均正常工作，数据实时同步。

---

## 六、Filesystem 架构设计对齐（原生互通，无区别）

### 1. 架构设计完全对齐
Lucky 的 Filesystem 架构设计必须与 dsh 原生 Filesystem 架构**完全相同**，包括但不限于：

- **存储结构**：目录布局、文件命名、路径规则与 dsh 原生一致。
- **元数据存储**：文件属性、状态、关联信息的存储方式与 dsh 原生一致。
- **变更跟踪机制**：版本控制、差异比较、回滚操作与 dsh 原生一致。
- **权限模型**：文件访问权限、操作权限与 dsh 原生一致。
- **事件机制**：文件变更事件、监听机制与 dsh 原生一致。
- **缓存与同步**：文件缓存策略、跨窗口同步机制与 dsh 原生一致。

### 2. 原生互通无区别
- **Lucky Filesystem 与 dsh Filesystem 就是同一个东西**：不区分来源，不标记“Lucky 专有”或“dsh 专有”。
- 用户可以：
  - 在 dsh 的文件浏览界面中无缝访问 Lucky 的文件系统，无需任何适配层。
  - 在 Lucky 中无缝访问 dsh 的文件系统。
  - 文件的创建、编辑、删除、变更追踪在所有界面中行为一致。
- 文件读写操作遵循统一的权限与事件机制，与 memory、tools、session 等模块协同工作。
- 旧的文件存储格式需提供迁移方案，确保数据平滑过渡。

---

## 七、模型 / MCP / Skill / Tools / Providers / Cron / Task / Gateway 集成

### 1. dsh 设置显示 Lucky 模型（providers）
- dsh 设置页面的模型列表应展示 Lucky 后端提供的所有模型（providers），而不是仅显示 dsh 默认模型。
- **Lucky providers 必须通过 dsh 插件机制注册，其配置格式直接引用 cc-switch 的四种加两种认证格式**（具体格式以 cc-switch 官方定义为准，不自行发明三种或其他格式）。
- **模型参数默认值对齐**：当 providers 中的模型未填写上下文窗口（context window）或最大输出（max output）时，默认值直接采用 dsh 的默认值设计，不自行发明默认值。
- **默认 provider 对齐（新增）**：**dsh 的默认 deepseek provider 必须也作为 Lucky 的默认 provider，两者原生支持，原生互通，逻辑一样。** 用户安装 Lucky 后开箱即用的默认模型应与 dsh 完全一致，不改变默认配置。
- 在 dsh 设置界面中，用户可以正常编辑、添加、删除 Lucky providers，编辑体验与 dsh 原生 providers 一致。
- 模型名称、ID、能力描述等信息必须完整，并与 dsh 数据格式一致。
- 用户可在 dsh 设置中选择 Lucky 模型进行对话，选择后对话流程使用当前配置的 loop。

### 2. MCP 集成
- Lucky 的 MCP 功能必须作为 dsh 插件实现，**每个 MCP 连接或服务对应一个 `plugin-mcp-*` 插件**，与 dsh 原生 MCP 插件格式完全一致。
- **互通性**：Lucky loop 和 dsh loop 均能调用所有已注册的 MCP 插件（无论来自 Lucky 还是 dsh）。

### 3. Skill 集成
- Lucky 的 Skill 功能必须作为 dsh 插件实现，**每个技能对应一个 `plugin-skill-*` 插件**。
- **互通性**：Lucky loop 和 dsh loop 均能调用所有已注册的 Skill 插件（无论来自 Lucky 还是 dsh）。

### 4. Tools 集成
- Lucky 的工具（tools）必须全部作为 dsh 插件实现，**每个工具独立为一个 `plugin-tool-*` 插件**，与 dsh 原生工具插件格式完全一致。
- **互通性**：Lucky loop 和 dsh loop 均能调用所有已注册的 Tool 插件（无论来自 Lucky 还是 dsh）。

### 5. Cron / Task 集成
- Lucky 的定时任务（cron）和任务（task）功能必须作为 dsh 插件实现，与 dsh 原生 cron/task 插件格式完全一致。
- **互通性**：Lucky loop 和 dsh loop 均能调度和执行所有已注册的 cron/task 插件（无论来自 Lucky 还是 dsh）。

### 6. Gateway 后端可视化页面
- **live2d 控制台窗口需增加 Gateway 后端的可视化页面**。
- 该页面用于可视化展示和管理 Gateway 后端的状态、配置、运行情况。
- 页面需使用 dsh 设计系统（CSS Modules + `--dsw-*`），与 dsh 原生网关管理界面保持一致。
- 功能包括但不限于：查看服务状态、活跃连接、请求统计、配置管理、日志查看、插件化扩展点。
- 所有数据由 Gateway 后端插件提供，前端只负责展示和交互。

### 7. 实现方式
- 通过 dsh 插件接口注册模型提供者（Model Provider）、会话存储适配器、MCP 提供者、Skill 提供者、文件系统提供者、Loop 提供者、工具提供者、cron 提供者、task 提供者、gateway 提供者、权限模式提供者、slash command 提供者。
- 确保 Lucky 的所有插件与 dsh 其他插件协同工作，无数据隔离或冲突。

---

## 八、CLI 命令行与 Slash Commands 完全兼容

### 1. CLI 命令行完全兼容
- **所有 dsh CLI 命令均可在 Lucky 中使用**，格式为将 `dsh` 命令头替换为 `lucky`，其余参数、选项、行为完全一致。
- **核心要求**：`lucky` 命令只是替代了 `dsh` 的命令头，内部直接调用 dsh 的命令处理模块，不自行开发任何命令逻辑。
- 所有 dsh 命令的帮助信息、错误提示、退出码等行为与 dsh 完全一致。

### 2. Slash Commands 原生互通
- **对话输入框中的 `/` 斜杠命令必须原生互通**。
- dsh 对话输入框中输入的 `/命令`，Lucky 中也能用；Lucky 对话输入框中输入的 `/命令`，dsh 中也能用。
- **共用同一套 slash command 注册表和解析逻辑**，补全提示、参数校验、帮助信息一致。
- 切换 loop 后 slash commands 功能不缺失、不改变，1:1 对照。

### 3. 插件安装兼容
- Lucky 可以直接安装 dsh 插件，插件安装机制完全复用 dsh 的插件安装流程。

### 4. 命令生态互通
- Lucky 安装的插件对 dsh loop 和 Lucky loop 均可见可用，dsh 安装的插件同样对两者可见可用。

---

## 九、窗口间对话同步与审批/ask 路由

### 1. 对话同步规则
- **live2d 窗口 → agents 窗口（dsh）**：在 live2d 窗口发起的对话，其消息气泡必须同步显示在 agents 窗口对应的会话中。
- **agents 窗口（dsh）→ live2d 窗口**：在 agents 窗口发起的对话，默认**不在 live2d 窗口显示**。
- **例外：`send_message` 定向通信**：仅当 agents 窗口中通过 `send_message` 明确发送给 live2d 对应绑定的 session agent 时，该消息才会在 live2d 窗口以气泡形式显示。
- **同步实现**：基于 dsh 的消息事件系统，通过插件订阅消息事件，按规则决定是否转发至对方窗口。

### 2. 审批/ask 归属路由
- 审批、ask 请求必须归属于**发起对话的那个窗口**。
- 通过会话来源标识判断归属，确保审批/ask 请求只被对应窗口消费，不重复显示。

### 3. 窗口通信机制
- 采用 dsh 的插件通信机制实现两个窗口之间的数据同步，避免直接耦合。

---

## 十、前端窗口样式统一

1. **统一窗口样式**：所有前端窗口（控制台窗口、Agents 窗口、审批窗口、ask 窗口等）必须复用同一套 dsh 窗口样式。
2. **样式来源**：直接采用 dsh 设计系统中的窗口组件样式（CSS Modules + `--dsw-*` token），禁止自行编写任何自定义 CSS。
3. **标题栏复用**：控制台窗口、Agents 窗口显示标准标题栏；审批/ask 窗口标题栏只展示关闭按钮。
4. **品牌例外**：仅允许替换标题文字或窗口图标为 Lucky 品牌标识。

---

## 十一、控制台窗口整体重构

1. **抛弃现有控制台窗口的全部旧界面与样式**。
2. **使用 deepseek-harness 样式设计**进行整体重构。
3. 控制台窗口必须使用统一窗口样式。
4. 样式实现必须使用 dsh 官方方案（CSS Modules + `--dsw-*`）。
5. **侧边导航栏收起/折叠功能**：使用 dsh 侧边栏的悬浮 icon 设计，不自研底部按钮。
6. **Providers 编辑界面**：协议使用 cc-switch 四种协议，认证字段选择框遵循 cc-switch 标准，默认值对齐 dsh（包括默认 deepseek provider）。
7. **Loop 切换可视化**：在控制台设置界面提供 Loop 切换选项，动态生效，样式使用 dsh 设计系统。
8. **权限模式选择**：提供权限模式选择下拉框，用户可选择“跟随 loop”自动切换，或手动指定。

---

## 十二、前端审批/ask 实现细则

1. **前端 UI 由 dsh 原生提供**：审批/ask 的前端界面（弹窗或内联）完全使用 dsh 原生组件，lucky 插件只负责后端逻辑，不替换前端 UI。
2. **默认弹窗展示**：审批/ask 触发时，使用 dsh 原生弹窗展示，标题栏只显示关闭按钮。
3. **可配置切换 dsh 内联**：提供配置项，用户可选择“内联模式”，使用 dsh 原生界面直接嵌入当前页面。
4. **两种模式均需满足**：与 dsh 插件体系兼容，生命周期正确，数据流与后端插件互通。

---

## 13. ACP 功能验证

自研 ACP 已移除，ACP 功能由 dsh 提供，内联后需重点验证：

- ACP 对话上下文重新打开后能正确加载。
- ACP 会话可正常删除。
- 消息列表上下文（重新加载、对话中）逻辑正确。
- 思考过程 timer 能正常结束，不会一直 loading。
- 重新加载后思考时间显示正确，不为 0。
- **“Deep diving...” 等 dsh 前端提示在切换 lucky-loop 后仍正常显示。**
- **输入框上下文图标在切换 lucky-loop 后仍正常显示。**

---

## 14. 前端样式体系：dsh 官方方案（CSS Modules + `--dsw-*` token）

1. **采用 dsh 官方样式方案**：遵循 `docs/web-styling.md`，使用 CSS Modules + `--dsw-*`，禁止 Tailwind、UnoCSS，禁止自定义全局 CSS。
2. **设计 token 对齐**：颜色、字体、间距、圆角、阴影等均使用 `--dsw-*` 变量。
3. **兼容社区美化插件**：完全采用 dsh 官方样式体系，社区美化插件会直接作用于 Lucky。
4. **UI 组件**：所有前端组件必须使用 dsh 提供的组件库或其样式规范。
5. **样式审查**：代码评审中检查自定义 CSS、Tailwind 类名或硬编码颜色值。

---

## 15. i18n 处理

- Agents 窗口等界面使用 dsh 自带 i18n，不自行翻译。
- 若 Lucky 插件需要自有文案，遵循 dsh 插件 i18n 规范。

---

## 16. 全面代码风格与静态检查规范

### 1. 配置文件要求
- 前端项目根目录、后端项目根目录均需添加 `.prettierrc.json` 和 `.eslintrc.js` 文件。
- 若存在 monorepo，则根目录放置公共配置，子项目可继承或覆盖。
- 配置必须纳入版本控制，并通过 CI 强制检查。

### 2. Prettier 规范（`.prettierrc.json` 应遵循）
- `printWidth`: 120
- `tabWidth`: 2
- `useTabs`: false
- `semi`: true
- `singleQuote`: true
- `quoteProps`: "as-needed"
- `jsxSingleQuote`: false
- `trailingComma`: "es5"
- `bracketSpacing`: true
- `bracketSameLine`: false
- `arrowParens`: "always"
- `endOfLine`: "lf"
- `embeddedLanguageFormatting`: "auto"
- 提供 `.prettierignore` 忽略 `node_modules`、构建产物、自动生成文件、dsh 源码目录。

### 3. ESLint 规范（`.eslintrc.js` 应遵循）
- 前端使用 `@typescript-eslint/parser`、`vue-eslint-parser`；后端使用 `@typescript-eslint/parser`。
- 扩展规则集：前端 `plugin:vue/vue3-recommended`、`plugin:@typescript-eslint/recommended`、`prettier`；后端 `eslint:recommended`、`plugin:@typescript-eslint/recommended`、`prettier`；公共 `plugin:import/recommended`、`plugin:promise/recommended`、`plugin:sonarjs/recommended`。
- 注释规则：`spaced-comment`、`eslint-plugin-comments` 的 `comments/require-description`，禁止无意义 `eslint-disable`。
- 样式规则：启用 `css-modules/no-unused-class`，禁用 Tailwind。
- 代码质量：`no-console`、`no-debugger`、`no-unused-vars`、`no-var`、`prefer-const`、`eqeqeq`、`curly`、`import/order`、`@typescript-eslint/no-explicit-any` 等。
- 在 `package.json` 中添加 `lint`、`format`、`check` 脚本，推荐 `lint-staged` + `husky`。

### 4. 对旧代码的处理
- 逐步启用严格规则，旧代码限时消除违规。

### 5. 团队协作要求
- 所有开发者安装 EditorConfig、Prettier、ESLint 插件，提交前运行 `npm run check`，CI 强制检查。

---

## 17. 性能要求：生产级高性能

### 1. Electron 渲染性能
- 渲染帧率：常规硬件 60fps，复杂场景不低于 30fps。
- 响应时间：< 50ms。
- 内存占用：空闲 < 200MB，峰值 < 500MB。
- CPU 占用：空闲 < 5%，活跃 < 20%。
- 启动时间：冷启动 < 3 秒，热启动 < 1 秒。
- 渲染优化：虚拟滚动、懒加载、组件缓存。

### 2. Lucky 后端性能
- API 响应时间：P95 < 100ms，P99 < 200ms。
- 模型推理响应：首字节 < 200ms，后续 token < 50ms。
- 并发能力：至少 50 个并发会话。
- 内存占用：基础 < 300MB，峰值 < 1GB。
- CPU 占用：空闲 < 2%，活跃 < 30%。
- 数据库读写延迟 < 20ms（本地）。

### 3. 性能优化措施
- 前端懒加载、代码分割、虚拟列表、缓存。
- 后端异步 I/O、连接池、缓存、批量处理、流式响应。
- 基准测试与性能剖析。

### 4. 语音输入优化
- 热键响应 < 100ms。
- 动画流畅，使用 dsh 设计 token。
- 退出后资源释放。

---

## 18. 架构清理与重构

### 1. 清理不良设计
- 移除过度设计、反模式代码，统一错误处理、日志、配置管理。

### 2. 目录结构重构
- 前端按功能/路由组织，后端按领域模块划分，命名语义化。

### 3. 公共/公用组件拆分
- 抽取重复代码为公共包，统一命名规范，使用 ESLint/Prettier。

### 4. 组件清理与重构
- 删除无用组件，合并相似组件，职责单一，组合式 API。

### 5. 注释规范
- 注释解释“为什么”，禁止垃圾注释、废话注释，公共 API 有 JSDoc。

---

## 19. 多 Agent 团队开发组织

### 1. 团队角色
- **协调者**：负责任务拆分、进度同步、集成、最终验收。
- **执行 Agent**：按任务分配独立开发。

### 2. 任务拆分与依赖关系

| Agent | 任务 | 依赖 | 前置 |
|-------|------|------|------|
| Agent 1 | 内联 dsh Agents 窗口，保持前端功能零改动 | dsh 源码 | 无 |
| Agent 2 | loop core runtime 插件化（后端执行引擎替换，输出格式对齐 dsh，功能 1:1 对等） | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 3 | Session 架构设计对齐 | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 4 | Filesystem 架构设计对齐 | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 5 | 后端权限/mode/provides/memory/effort/知识库/cron/task/gateway 插件化；权限模式插件化 | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 6 | Tools 插件化：每个工具独立 `plugin-tool-*` | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 7 | MCP 插件化：每个 MCP 服务独立 `plugin-mcp-*` | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 8 | Skill 插件化：每个技能独立 `plugin-skill-*` | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 9 | Providers 集成：cc-switch 四种加两种认证，默认值对齐 dsh，**默认 deepseek provider 与 dsh 一致** | dsh 源码、cc-switch 官方文档 | 可与 Agent 1 并行 |
| Agent 10 | CLI 命令兼容：所有 dsh 命令适配 `lucky` 命令头 | dsh 源码 | 可与 Agent 1 并行 |
| Agent 11 | Slash Commands 互通：共用 dsh 注册表和解析逻辑 | dsh 源码及开发文档 | 可与 Agent 1 并行 |
| Agent 12 | 审批/ask 后端插件（前端 UI 由 dsh 原生提供） | dsh 源码及开发文档 | 需 Agent 1 |
| Agent 13 | 控制台窗口整体重构（dsh 样式、侧边栏悬浮 icon、providers 编辑、Loop 可视化切换、权限模式选择） | dsh 源码 | 可与 Agent 1 并行 |
| Agent 14 | Gateway 后端可视化页面开发 | dsh 源码、Agent 5 的 gateway 插件 | 需 Agent 5 完成 gateway 插件 |
| Agent 15 | 统一窗口样式（复用 dsh 窗口样式） | dsh 源码 | 需 Agent 1、12、13、14 |
| Agent 16 | ACP 功能验证与修复 | dsh 源码 | 需 Agent 1 |
| Agent 17 | 样式体系对齐与接入 | dsh 源码及 `docs/web-styling.md` | 可与 Agent 1 并行 |
| Agent 18 | 后端性能优化 | dsh 源码、Agent 2-9 插件 | 需 Agent 2-9 部分完成 |
| Agent 19 | 前端性能优化（含语音热键/动画优化） | dsh 源码、Agent 1/12/13/14/15 | 需前端主要界面完成 |
| Agent 20 | 窗口间对话同步与审批/ask 路由 | dsh 源码、前端窗口 | 需 Agent 1、12 部分完成 |
| Agent 21 | 插件安装兼容与命令头适配 | dsh 源码 | 可与 Agent 1 并行 |
| Agent 22 | **dsh 前端功能零改动验证：确认切换 lucky-loop 后，输入框上下文图标、“Deep diving...” 提示、消息渲染等全部 dsh 前端功能完整保留** | dsh 源码、Agent 1/2 | 需 Agent 1、2 完成 |
| Agent 23 | **Loop/Session/Filesystem/Slash Commands/Provider 互通能力验证；权限模式切换验证；功能 1:1 对等验证** | dsh 源码、Agent 2-11 | 需 Agent 2-11 完成部分后端插件 |
| Agent 24 | 架构清理与重构：目录结构、公共组件拆分、注释规范、ESLint/Prettier 配置 | 所有源码 | 贯穿全程，最后集中整理 |
| Agent 25 | 整体集成、走查、验收 | 所有源码 | 最后阶段 |

### 3. 协作流程
- 每个 Agent 开发前必须阅读 dsh 源码对应模块及官方开发文档。
- 完成后提交 MR，附自测报告与验收对照表。
- 协调者审查通过后合并，并通知后续 Agent 开始。
- 遇到跨模块问题，由协调者组织讨论，统一决策。

---

## 20. 验收标准（逐项检查）

1. Agents 窗口与 dsh 保持 100% 一致，上游更新可自动同步。
2. **dsh 前端功能零改动验收（最高优先级）**：
   - 切换为 lucky-loop 后，dsh 输入框的上下文图标正常显示。
   - 切换为 lucky-loop 后，“Deep diving...” 提示正常显示。
   - 消息列表渲染与 dsh loop 时完全一致。
   - 审批/ask 前端界面与 dsh 原生完全一致。
   - 会话管理界面、设置界面、slash commands 交互全部保持 dsh 原样。
3. Lucky loop runtime 作为 dsh 插件运行，输出格式与 dsh 默认 loop 完全一致。
4. Session 架构设计验收：与 dsh 原生完全一致，完全互操作，模型绑定热更新正常。
5. Filesystem 架构设计验收：与 dsh 原生完全一致，可无感浏览和编辑。
6. 权限模式插件化验收：可正常加载卸载，跟随 loop 切换或手动指定，行为与 dsh 原生一致。
7. Tools/MCP/Skill 验收：每个均为独立插件，两种 loop 均能调用。
8. **Providers 验收**：
   - cc-switch 四种加两种认证，默认值对齐 dsh，界面可正常编辑。
   - **默认 deepseek provider 与 dsh 完全一致，开箱即用不改变默认配置。**
9. CLI 命令兼容验收：所有 dsh 命令可用 `lucky` 命令头执行，行为一致。
10. Slash Commands 互通验收：双向互通，共用注册表，切换 loop 后不缺失。
11. 前端审批/ask 默认弹窗展示且默认开启；配置切换 dsh 内联后功能正常。
12. 控制台窗口整体重构完成，dsh 样式，侧边栏收起/折叠悬浮 icon 与 dsh 一致。
13. Gateway 后端可视化页面验收：控制台窗口内新增 Gateway 可视化页面入口，使用 dsh 设计系统，数据来自 gateway 插件。
14. Loop 可视化切换与功能 1:1 对等验收：
    - dsh 和 Lucky 设置界面均能看到 Loop 切换选项，动态生效。
    - 切换为 Lucky loop 后，前端功能不缺失，后端能力与 dsh loop 完全一致。
    - dsh loop 能使用 Lucky 的全部能力，无隔离。
15. 插件安装兼容验收：`lucky plugin --profile <环境> add <目标>` 可正常执行。
16. 所有前端窗口复用同一套 dsh 窗口样式；审批/ask 窗口标题栏只显示关闭按钮。
17. 样式体系验收：无自定义 CSS，使用 CSS Modules + `--dsw-*`，无 Tailwind。
18. ACP 会话可正常加载上下文、可删除，思考 timer 正常结束，重新加载后思考时间正确。
19. 性能验收：Electron 和后端性能达标，语音热键响应 < 100ms。
20. 窗口同步验收：live2d 对话显示在 agents，`send_message` 定向显示，审批/ask 归属正确无重复。
21. 架构优化验收：模块化清晰，无重大重复，公共组件拆分，目录结构合理。
22. 注释规范验收：无垃圾注释，注释简洁，公共 API 有 JSDoc。
23. 代码风格配置验收：存在 `.prettierrc.json` 和 `.eslintrc.js`，lint/format 检查通过。
24. 构建通过，无遗留错误或警告。

---

## 21. 风险与注意事项

- **dsh 前端功能零改动（最高优先级风险）**：lucky-loop 插件化改造时，绝对禁止修改或替换 dsh 的前端组件、交互逻辑、状态管理。建议切换 loop 前后进行 UI 截图对比。
- **Loop 功能 1:1 对等**：建立功能对照清单，逐一验证。
- **Session/Filesystem 架构对齐**：逐字段对照 dsh 源码，做好数据迁移和回滚预案。
- **Provider 默认值**：确保默认 deepseek provider 不被意外修改或覆盖。
- **Slash Commands 互通**：共用同一套注册表和解析逻辑。
- **CLI 命令兼容**：`lucky` 命令完全复用 dsh 命令处理代码。
- **权限模式切换**：测试覆盖所有权限场景。
- **插件安装兼容**：`lucky plugin` 命令完全复用 dsh 插件管理代码。
- **Gateway 页面**：注意实时数据更新性能。
- **多 Agent 并行冲突**：提前规划共同文件。

---

## 22. 最终交付物

1. 插件化模块清单及说明。
2. 内联同步机制说明。
3. 控制台窗口重构说明。
4. 窗口样式统一说明。
5. dsh 样式体系接入说明。
6. Session 架构设计对齐说明。
7. Filesystem 架构设计对齐说明。
8. **dsh 前端功能零改动验证报告**（切换前后 UI 截图对比）。
9. **Loop 功能 1:1 对等对照清单**。
10. Loop 能力对等与互通说明文档。
11. CLI 命令兼容说明。
12. Slash Commands 互通说明。
13. 插件安装兼容说明。
14. Gateway 后端可视化页面的设计文档与实现说明。
15. Gateway 插件的 API 文档。
16. 权限模式插件设计文档与切换机制说明。
17. 窗口同步与审批/ask 路由设计文档。
18. 语音输入优化测试报告。
19. 性能基准测试报告。
20. 架构清理与重构说明。
21. `.prettierrc.json` 与 `.eslintrc.js` 配置文件及详细规范说明文档。
22. 自测报告与验收对照表。
23. 用户配置说明。
24. 构建与运行截图。
