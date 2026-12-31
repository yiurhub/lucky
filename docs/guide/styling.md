# 样式与主题

Lucky 的视觉系统是一层 Lucky 全局令牌（`--lucky-*`），默认实现来自 dsh 设计系统。插件不要另造颜色体系。

## 令牌

优先使用 Lucky 的语义令牌（默认实现是 dsh sheet，见 `LUCKY_TOKEN_MAP`）：

```css
color: var(--lucky-alias-label-primary);
background: var(--lucky-alias-bg-layer-1);
border: 1px solid var(--lucky-alias-border-l1);
color: var(--lucky-alias-state-business-primary);
border-radius: var(--lucky-radius-md);
box-shadow: var(--lucky-shadow-lv2);
font-family: var(--lucky-font-family);
font-family: var(--lucky-font-family-code);
```

常用类别：

- 文本：`--lucky-alias-label-primary|secondary|tertiary`
- 背景：`--lucky-alias-bg-base|bg-layer-1|bg-layer-2|bg-layer-3`
- 边框：`--lucky-alias-border-l1..l4`
- 状态：`--lucky-alias-state-{business,success,error,warn}-{primary,tertiary}`
- 交互：`--lucky-alias-interactive-bg-{hover,active}`
- 圆角：`--lucky-radius-{xs,sm,md}`
- 阴影：`--lucky-shadow-lv1|lv2`
- 代码字体：`--lucky-font-family-code`

令牌定义在 `body` 上，暗色由 `body[data-ds-dark-theme]` 覆盖；不要把它们声明到 `html` 或另建根。dsh 自带组件（如 Button）仍读 `--dsw-*`，默认实现同时提供；插件组件用 `--lucky-*`。

## 控件尺寸

表单与设置页共用一套控件高度，面板不要再用 `:global(...)` 按选择器改控件高度：

- **32px 表单控件**：`TextInput`/`TextArea` 默认 `md`、`Dropdown variant="field"`、`Button size="field"`（和字段同排的表单动作）。字段所在行里的输入、下拉、按钮保持同一高度。
- **28px 紧凑控件**：`Button size="sm"`（工具栏/行内动作默认）、`Dropdown size="sm"`、`TextInput size="sm"`、`SearchInput size="sm"`，以及 `iconOnly` 图标按钮（28×28）。
- **36px 对话框主操作**：`FormModal`/`Modal` 页脚、`Button size="md"`。
- 图标/仅图标按钮始终 28×28，不随字段拉高；表单里的文字按钮用 `size="field"` 与 32px 字段对齐。

## 主题模式

`@lucky/ui-theme` 的 runtime 维护 `light | dark | system`，并把 `data-ds-dark-theme`、`data-ds-theme-source`、`color-scheme` 同步到文档。插件读取：

```ts
export const inject = ['theme']
export function apply(ctx: Context): void {
  const theme = ctx.theme
  theme.get()        // { mode, resolved, revision }
  theme.set('dark')  // 持久化并广播
  ctx.effect(() => theme.subscribe(() => { /* re-render */ }))
}
```

- 优先用 CSS 令牌，主题切换会自动生效；只有画布/图表等需要 JS 颜色时才读 `ctx.theme`。
- 想提供自己的令牌值（另一个 agent 接入 / 主题插件），用 `ctx.theme.overrideTokens(source, { '--lucky-…': { light, dark } })`（dsh `ThemeRuntime.overrideTokens` 同一形态），返回 disposer 移除层级；不要直接改 `document.body` 的令牌。
- 社区 dsh 主题对 `--dsw-*` 的覆盖会透过 `--lucky-*` 别名自动生效。

## 在安装 bundle 里加样式

没有 CSS 文件管线。注入 `<style>` 并用 effect 清理：

```ts
ctx.effect(() => {
  const style = document.createElement('style')
  style.textContent = `.my-card { color: var(--lucky-alias-label-primary); }`
  document.head.append(style)
  return () => { style.remove() }
})
```

或用内联 `style`。样式类名请加插件前缀，避免污染全局。

## 动效

- 使用 `var(--lucky-transition-duration)` 和 `var(--lucky-ease-in-out)`。
- 只动 `transform` / `opacity`；不要动画 `width` / `height`。
- 必须尊重 `prefers-reduced-motion`。
- 内置页面使用 dsh 的入场/悬停语言；不要引入第二套动画词汇。
