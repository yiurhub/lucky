---
description: "The console's 工具 page: one hub search over tools, skills and MCP, with the shared source-management bar."
kind: "package-reference"
---

# @lucky/ui-settings-tools

English | [中文](README.zh.md)

## Summary

The console's 工具 page. One hub search covers tools, skills and MCP: tabs switch the catalog, the shared search bar carries the source tabs and the source-management gear, and hits install/update through the backend. Installed skills — default-seeded ones included, including legacy sidecars derived from their `owner/repo` source — and matching search hits check their upstream once on load/refresh/activation, show a subtle available-update or persistent-failure status, and offer icon-only Update actions (per card, hub hit, preview footer, and an Update-all control) only when the bundle changed; Refresh forces a fresh check. Hub search text statuses use an inline three-dot pulse aligned with the zone eyebrow, while the search field keeps its breathing glyph. No polling loop is used. The gear's hover rotation lives on its icon, so the search bar never overflows its scroll container.
