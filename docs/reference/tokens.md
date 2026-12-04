# 令牌参考

令牌的默认实现来自 `@deepseek-ai/dsh-client-ui-theme`，定义在 `body` 上；暗色由 `body[data-ds-dark-theme]` 覆盖。本页列出当前安装的 dsh rc 中的**名称**，值请以运行时为准。Lucky 组件使用同后缀的 `--lucky-*` 别名（`LUCKY_TOKEN_MAP`），例如 `--dsw-alias-label-primary` 对应 `--lucky-alias-label-primary`。

> 新插件优先使用 `--lucky-alias-*` 语义令牌（默认实现是这里的 dsh 值）；`--dsw-*` 供 dsh 自带组件，`--c-*` / `--ink-*` 只是 Lucky 旧组件的兼容映射。

## `--dsw-alias-*`（107）

### bg

```text
--dsw-alias-bg-base
--dsw-alias-bg-document-preview
--dsw-alias-bg-document-selection
--dsw-alias-bg-layer-1
--dsw-alias-bg-layer-2
--dsw-alias-bg-layer-3
--dsw-alias-bg-mask-1
--dsw-alias-bg-mask-2
--dsw-alias-bg-mask-3
--dsw-alias-bg-mask-drop
--dsw-alias-bg-mask-photo
--dsw-alias-bg-module-platform
--dsw-alias-bg-multi-select
--dsw-alias-bg-overlay
--dsw-alias-bg-skeleton
```

### border

```text
--dsw-alias-border-inverted
--dsw-alias-border-inverted2
--dsw-alias-border-l1
--dsw-alias-border-l2
--dsw-alias-border-l2-darkmode-thin
--dsw-alias-border-l3
--dsw-alias-border-l4
```

### brand

```text
--dsw-alias-brand-primary
--dsw-alias-brand-primary-invert
--dsw-alias-brand-primary-new-colorprimary-new-color
--dsw-alias-brand-text
```

### button

```text
--dsw-alias-button-contrast-fill
--dsw-alias-button-elevated-fill
--dsw-alias-button-floating-fill
--dsw-alias-button-floating-hover
--dsw-alias-button-ghost-active-border
--dsw-alias-button-ghost-active-fill
--dsw-alias-button-ghost-active-hover
--dsw-alias-button-info-fill
--dsw-alias-button-info-hover
--dsw-alias-button-primary-dimmed
--dsw-alias-button-primary-fill
--dsw-alias-button-primary-hover
--dsw-alias-button-tool-bar-fill
--dsw-alias-button-tool-bar-fill-invisible
--dsw-alias-button-tool-bar-hover
```

### code

```text
--dsw-alias-code-diff-added
--dsw-alias-code-diff-deleted
```

### file

```text
--dsw-alias-file-diff-added-bg
--dsw-alias-file-diff-added-gutter
--dsw-alias-file-diff-added-marker
--dsw-alias-file-diff-deleted-bg
--dsw-alias-file-diff-deleted-gutter
--dsw-alias-file-diff-deleted-marker
```

### interactive

```text
--dsw-alias-interactive-bg-active
--dsw-alias-interactive-bg-hover
--dsw-alias-interactive-bg-hover-accent
--dsw-alias-interactive-bg-hover-danger
--dsw-alias-interactive-bg-hover-solid
```

### label

```text
--dsw-alias-label-caption
--dsw-alias-label-deep-diving
--dsw-alias-label-deep-diving-shimmer
--dsw-alias-label-dimmed
--dsw-alias-label-document-preview
--dsw-alias-label-primary
--dsw-alias-label-primary-bluish
--dsw-alias-label-primary-dimmed
--dsw-alias-label-primary-foreground
--dsw-alias-label-primary-inverted
--dsw-alias-label-secondary
--dsw-alias-label-shimmer
--dsw-alias-label-tertiary
```

### link

```text
--dsw-alias-link
```

### markdown

```text
--dsw-alias-markdown-citation
--dsw-alias-markdown-code-block
--dsw-alias-markdown-code-block-banner
--dsw-alias-markdown-code-segment-selected
--dsw-alias-markdown-code-segment-unselected
--dsw-alias-markdown-inline-code
--dsw-alias-markdown-placeholder
--dsw-alias-markdown-tag
```

### menu

```text
--dsw-alias-menu-group-header-fill
--dsw-alias-menu-icon
```

### onboarding

```text
--dsw-alias-onboarding-accent
--dsw-alias-onboarding-card-fill
--dsw-alias-onboarding-checkbox-border
--dsw-alias-onboarding-secondary-fill
```

### scrollbar

```text
--dsw-alias-scrollbar-bg-l1
--dsw-alias-scrollbar-bg-l2
--dsw-alias-scrollbar-hover-l1
--dsw-alias-scrollbar-hover-l2
```

### settings

```text
--dsw-alias-settings-card-fill
--dsw-alias-settings-card-stroke
```

### state

```text
--dsw-alias-state-business-primary
--dsw-alias-state-business-tertiary
--dsw-alias-state-error-primary
--dsw-alias-state-error-secondary
--dsw-alias-state-idle-primary
--dsw-alias-state-success-primary
--dsw-alias-state-success-secondary
--dsw-alias-state-success-tertiary
--dsw-alias-state-warn-label
--dsw-alias-state-warn-primary
--dsw-alias-state-warn-secondary
--dsw-alias-state-warn-tertiary
```

### switch

```text
--dsw-alias-switch-thumb
```

### toast

```text
--dsw-alias-toast-bg
--dsw-alias-toast-label
```

### tooltip

```text
--dsw-alias-tooltip-bg
--dsw-alias-tooltip-key-bg
```

### turn

```text
--dsw-alias-turn-trigger-bg
--dsw-alias-turn-trigger-bg-hover
```

## `--dsw-static-*`（77）

静态色板；用于图表/少量固定色，不随语义主题变化。

```text
--dsw-static-amber-100
--dsw-static-amber-400
--dsw-static-amber-500
--dsw-static-amber-600
--dsw-static-amber-900
--dsw-static-blue-100
--dsw-static-blue-300
--dsw-static-blue-400
--dsw-static-blue-450
--dsw-static-blue-50
--dsw-static-blue-500
--dsw-static-blue-50p
--dsw-static-blue-600
--dsw-static-blue-75
--dsw-static-blue-800
--dsw-static-blue-900
--dsw-static-blue-950
--dsw-static-deepseek-100
--dsw-static-deepseek-200
--dsw-static-deepseek-300
--dsw-static-deepseek-400
--dsw-static-deepseek-450
--dsw-static-deepseek-50
--dsw-static-deepseek-500
--dsw-static-deepseek-600
--dsw-static-deepseek-700-delete
--dsw-static-deepseek-800
--dsw-static-deepseek-900
--dsw-static-green-100
--dsw-static-green-400
--dsw-static-green-500
--dsw-static-green-500-a08
--dsw-static-green-500-a12
--dsw-static-green-900
--dsw-static-neutral-00
--dsw-static-neutral-100
--dsw-static-neutral-1000
--dsw-static-neutral-150
--dsw-static-neutral-200
--dsw-static-neutral-250
--dsw-static-neutral-300
--dsw-static-neutral-400
--dsw-static-neutral-50
--dsw-static-neutral-500
--dsw-static-neutral-550
--dsw-static-neutral-600
--dsw-static-neutral-700
--dsw-static-neutral-800
--dsw-static-neutral-850
--dsw-static-neutral-900
--dsw-static-neutral-bluish-00
--dsw-static-neutral-bluish-100
--dsw-static-neutral-bluish-1000
--dsw-static-neutral-bluish-150
--dsw-static-neutral-bluish-200
--dsw-static-neutral-bluish-300
--dsw-static-neutral-bluish-400
--dsw-static-neutral-bluish-50
--dsw-static-neutral-bluish-500
--dsw-static-neutral-bluish-60
--dsw-static-neutral-bluish-600
--dsw-static-neutral-bluish-700
--dsw-static-neutral-bluish-75
--dsw-static-neutral-bluish-750
--dsw-static-neutral-bluish-800
--dsw-static-neutral-bluish-850
--dsw-static-neutral-bluish-875
--dsw-static-neutral-bluish-900
--dsw-static-neutral-bluish-950
--dsw-static-red-100
--dsw-static-red-400
--dsw-static-red-400-a12
--dsw-static-red-50
--dsw-static-red-500
--dsw-static-red-600
--dsw-static-red-600-a08
--dsw-static-red-900
```

## 圆角 / 阴影（6 / 4）

```text
--dsw-radius-lg
--dsw-radius-md
--dsw-radius-panel
--dsw-radius-sm
--dsw-radius-xl
--dsw-radius-xs
--dsw-shadow-lv1
--dsw-shadow-lv1-blur
--dsw-shadow-lv2
--dsw-shadow-lv3
```

## 其他 dsh 令牌（5）

字体、动效等；以 `--ds-` 开头。

```text
--ds-ease-in-out
--ds-font-family-code
--ds-transition-duration
--ds-transition-duration-fast
--ds-transition-duration-slow
```

