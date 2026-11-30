# 样式与主题

Lucky 的视觉系统来自 dsh 设计系统。插件不要另造颜色体系。

## 令牌

优先使用语义别名：

```css
color: var(--dsw-alias-label-primary);
background: var(--dsw-alias-bg-layer-1);
border: 1px solid var(--dsw-alias-border-l1);
color: var(--dsw-alias-state-business-primary);
border-radius: var(--dsw-radius-lg);
box-shadow: var(--dsw-shadow-lv2);
font-family: var(--dsw-font-family);
font-family: var(--ds-font-family-code);
```

常用类别：

- 文本：`--dsw-alias-label-primary|secondary|tertiary`
- 背景：`--dsw-alias-bg-base|bg-layer-1|bg-layer-2|bg-layer-3`
- 边框：`--dsw-alias-border-l1..l4`
- 状态：`--dsw-alias-state-{business,success,error,warn}-{primary,tertiary}`
- 交互：`--dsw-alias-interactive-bg-{hover,active}`
- 圆角：`--dsw-radius-{xs,sm,md,lg,xl}`
- 阴影：`--dsw-shadow-lv1|lv2`
- 代码字体：`--ds-font-family-code`

令牌定义在 `body` 上，暗色由 `body[data-ds-dark-theme]` 覆盖；不要把它们声明到 `html` 或另建根。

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
- 不要直接改 `document.body` 的令牌；社区主题覆盖由主题桥处理。

## 在安装 bundle 里加样式

没有 CSS 文件管线。注入 `<style>` 并用 effect 清理：

```ts
ctx.effect(() => {
  const style = document.createElement('style')
  style.textContent = `.my-card { color: var(--dsw-alias-label-primary); }`
  document.head.append(style)
  return () => { style.remove() }
})
```

或用内联 `style`。样式类名请加插件前缀，避免污染全局。

## 动效

- 使用 `var(--ds-transition-duration)` 和 `var(--ds-ease-in-out)`。
- 只动 `transform` / `opacity`；不要动画 `width` / `height`。
- 必须尊重 `prefers-reduced-motion`。
- 内置页面使用 dsh 的入场/悬停语言；不要引入第二套动画词汇。
