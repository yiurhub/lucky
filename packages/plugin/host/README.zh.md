---
description: "从默认 profile 启动 lucky-agent 宿主插件树，并在安装/卸载/更新后重载。"
kind: "package-reference"
---

# @lucky/plugin-host

[English](README.md) | 中文

## 概要

`@lucky/plugin-host` 是 lucky-agent 插件运行时的宿主半边。它读取默认 profile 里已安装的包，把每个带 Node 入口的包挂成同一个 Cordis Context 上的插件，并提供 `ctx.lucky`（config、events、log、agent、sessions、personas）。安装、卸载、更新后调用 `reloadLuckyPlugins()`，先销毁运行中的插件 fiber，再按当前 profile 重新启动——与浏览器内核给 client 半边的生命周期一致。

## 使用

bootstrap 的 `plugins` 阶段调用 `bootLuckyPlugins()`。插件管理路由在成功的安装/卸载/更新后调用 `reloadLuckyPlugins()`。`getPluginContext()` 暴露活的树，供需要它的宿主服务读取。

宿主插件包带 `lucky-agent` 关键词和 Node 入口（`exports["."]` 或 `main`）；同一个包也可以声明 `lucky.client` 和 `exports["./client"]`，在一次安装里同时携带浏览器半边。
