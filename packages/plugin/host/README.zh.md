---
description: "在 dsh 宿主树上提供 ctx.lucky，并把 dsh 的 plugin-manager 事件转发到 lucky 的事件总线。"
kind: "package-reference"
---

# @lucky/plugin-host

[English](README.md) | 中文

## 概要

`@lucky/plugin-host` 是在 dsh 宿主树上提供 lucky 宿主插件服务 `ctx.lucky`（config、events、log、agent、sessions、personas、adapters、tray）的 dsh 行。它还把 dsh 的 `plugin-manager/install-state`、`plugin-manager/install-log` 与 `plugin-manager/changed` 事件转发到 lucky 的事件总线，让控制台的实时安装日志与 `plugins:changed` 刷新走同一条 socket。

## 使用

lucky bundle patch 把它挂成 `lucky-host` 行。宿主插件是声明 `dsh.bundle.patch` 的 dsh 行包，其行通过 `inject: ['lucky']` 注入并经由 `ctx.lucky` 注册。已安装的 lucky 插件由 dsh 自己的 profile loader 组合，安装/更新/选中走 dsh 的 `PluginManager`。
