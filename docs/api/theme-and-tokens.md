# 主题与令牌

## ThemeService

`@lucky/ui-theme` 的 client 插件提供 `ctx.theme`：

```ts
interface ThemeService {
  get(): { mode: 'light' | 'dark' | 'system'; resolved: 'light' | 'dark'; revision: number }
  set(mode: 'light' | 'dark' | 'system'): void
  subscribe(fn: () => void): () => void
  /** Stack token values over the default dsh sheet — dsh's own
   *  `ThemeRuntime.overrideTokens` shape. */
  overrideTokens(source: string, tokens: Record<string, { light: string; dark: string }>): () => void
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

Lucky 的组件使用 Lucky 的全局词汇 `--lucky-*`；默认实现是 dsh 的设计系统——`LUCKY_TOKEN_MAP`（`@lucky/ui-theme/src/dsh-tokens.ts`）一行一个 Lucky token → dsh token，构建期生成别名 `--lucky-*: var(--dsw-*)`。因此：

| 前缀 | 来源 | 用途 |
|---|---|---|
| `--lucky-*` | lucky 全局词汇（别名到 dsh 默认实现） | 组件首选 |
| `--dsw-*` / `--ds-*` | dsh 原始令牌 | 默认实现；dsh 自带组件（如 Button）直接读它们 |
| `--c-*` / `--ink-*` / `--macos-*` | lucky 旧映射 | 仅部分窗口/旧组件；新插件不要用 |

完整的当前令牌名称清单见 [令牌参考](/reference/tokens) 与 `LUCKY_TOKEN_MAP`。

常用：

```css
var(--lucky-alias-label-primary)
var(--lucky-alias-label-secondary)
var(--lucky-alias-label-tertiary)
var(--lucky-alias-bg-base)
var(--lucky-alias-bg-layer-1)
var(--lucky-alias-bg-layer-2)
var(--lucky-alias-border-l1)
var(--lucky-alias-border-l2)
var(--lucky-alias-state-business-primary)
var(--lucky-alias-state-success-primary)
var(--lucky-alias-state-error-primary)
var(--lucky-alias-state-warn-primary)
var(--lucky-alias-interactive-bg-hover)
```

## 主题覆盖 / 令牌实现

dsh 社区主题通过覆盖 `body` 上的 alias 令牌生效；Lucky 的 token bridge 会把 agents 窗口收到的覆盖应用到其他窗口，`--lucky-*` 别名自动跟随。

插件或其它 agent 接入想提供自己的令牌值，用 `ctx.theme.overrideTokens`（dsh `ThemeRuntime.overrideTokens` 的同一形态）：

```ts
ctx.effect(() => ctx.theme.overrideTokens('my-plugin', {
  '--lucky-alias-bg-base': { light: '#fff', dark: '#111' },
  '--lucky-alias-label-primary': { light: '#111', dark: '#eee' },
}), 'my-plugin: tokens')
```

层按注册顺序叠加，后注册者逐 token 覆盖；返回的 disposer 移除该层即回退默认 dsh 表。不要在 `document.body.style` 上直接写令牌。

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

- 令牌词汇是固定的 `LUCKY_TOKEN_MAP` 表；新增 token 要同时在表里加一行（构建期生成的别名才有定义）。
- 没有 theme token JSON schema 或插件主题包格式；社区主题沿用 dsh，插件用 `overrideTokens` 层。
- 没有自动暗色图片/资源替换；用 CSS `color-mix` 或令牌。
