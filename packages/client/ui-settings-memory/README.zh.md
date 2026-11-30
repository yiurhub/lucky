---
description: "控制台的记忆页，作为 client 插件贡献。"
kind: "package-reference"
---

# @lucky/ui-settings-memory

[English](README.md) | 中文

## Summary

控制台的记忆页，作为 client 插件贡献。页面按 TencentDB Agent Memory 及其
Hermes 集成相同的 L1 → L2 → L3 层级展示记忆：

- **L1 原子** — memory 工具的条目、USER 画像条目、知识事实行，每条都能回到
  原始文本。
- **L2 场景** — 拥有这组原子的来源块：会话的 `MEMORY.md`、`USER.md`、知识
  文档或角色 facts 文件。
- **L3 画像/角色** — 跨会话的 USER 画像与当前绑定的角色卡。

模型在 `src/memory/graph.ts`，由后端 `GET /api/v1/memory/graph` 的 payload
派生。没有第二份存储：notes、knowledge 文件和角色卡仍是唯一事实源。

## UI

- 顶部层 tab 是页面过滤器；选 L1 时显示原子标签，L2/L3 保留为上下文。
- SVG 图谱是固定的 1000 × 640 层级布局，不是 force 模拟：原子在场景下方，
  场景支撑画像/角色。
- 右侧是同一张图的可读索引；搜索与键盘导航直接选节点。
- 动效只保留 hover/selection 与 animejs 计数，尊重 reduced motion。

## Files

| 文件 | 职责 |
|---|---|
| `src/memory-panel.tsx` | 页面壳、加载、层 tab、索引、详情栏 |
| `src/memory/graph.ts` | L1/L2/L3 派生、边模型、场景计数 |
| `src/memory/brain-graph.tsx` | 分层 SVG 渲染与交互 |
| `src/memory-panel.module.css` | 仅 token 的样式与响应式布局 |
