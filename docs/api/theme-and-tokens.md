# 主题与令牌

## ThemeService

`@lucky/ui-theme` 的 client 插件提供 `ctx.theme`：

```ts
interface ThemeService {
  get(): { mode: 'light' | 'dark' | 'system'; resolved: 'light' | 'dark'; revision: number }
  set(mode: 'light' | 'dark' | 'system'): void
  subscribe(fn: () => void): () => void
}
```

- 偏好持久化在 `localStorage['dsh:theme-mode']`，并同步到后端/`ui-theme` 设置。
- `system` 通过 `prefers-color-scheme` 解析。
- 服务由内置插件提供；使用前 `inject: ['theme']`。

## 文档属性

主题运行时维护：

- `body[data-ds-dark-theme]`：暗色
- `html[data-ds-theme-source]`：`light` / `dark` / `system`
- `html.style.colorScheme`：light/dark

令牌定义在 `body` 上；暗色覆盖也挂在 `body`。不要在 `html` 读取/声明令牌，也不要在 `documentElement` 上做主题判断。

## 令牌命名空间

| 前缀 | 来源 | 用途 |
|---|---|---|
| `--dsw-alias-*` | dsh 语义别名 | 组件首选 |
| `--dsw-static-*` | dsh 静态色板 | 图表/少量固定色 |
| `--dsw-radius-*` / `--dsw-shadow-*` | dsh | 圆角/阴影 |
| `--ds-font-family-*` | dsh | 字体 |
| `--ds-transition-duration` / `--ds-ease-*` | dsh | 动效 |
| `--c-*` / `--ink-*` / `--macos-*` | lucky 旧映射 | 仅部分窗口/旧组件；新插件不要用 |

完整的当前令牌名称清单见 [令牌参考](/reference/tokens)。

常用：

```css
var(--dsw-alias-label-primary)
var(--dsw-alias-label-secondary)
var(--dsw-alias-label-tertiary)
var(--dsw-alias-bg-base)
var(--dsw-alias-bg-layer-1)
var(--dsw-alias-bg-layer-2)
var(--dsw-alias-border-l1)
var(--dsw-alias-border-l2)
var(--dsw-alias-state-business-primary)
var(--dsw-alias-state-success-primary)
var(--dsw-alias-state-error-primary)
var(--dsw-alias-state-warn-primary)
var(--dsw-alias-interactive-bg-hover)
```

## 主题覆盖

dsh 社区主题通过覆盖 `body` 上的 alias 令牌生效；Lucky 的 token bridge 会把 agents 窗口收到的覆盖应用到其他窗口。插件不应直接写 `document.body.style` 的令牌，除非你在实现一个主题插件——即便如此，也应遵循 dsh 的覆盖机制并清理。

## 样式注入

安装 bundle 没有 CSS 文件加载器：

```ts
ctx.effect(() => {
  const style = document.createElement('style')
  style.textContent = `.my-plugin-card { background: var(--dsw-alias-bg-layer-1); }`
  document.head.append(style)
  return () => { style.remove() }
})
```

内置插件使用 Vite CSS modules；安装插件用注入样式或内联样式。

## 限制

- 没有正式的“主题贡献”清单（颜色/字体/间距的命名空间新增）；只能使用已有令牌。
- 没有 theme token JSON schema 或插件主题包格式；社区主题沿用 dsh。
- 没有自动暗色图片/资源替换；用 CSS `color-mix` 或令牌。
