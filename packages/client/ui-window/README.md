---
description: "The shared window frame, dialog shell, providers and console styles; each window plugin owns its document."
kind: "package-reference"
---

# @lucky/ui-window

English | [中文](README.zh.md)

## Summary

`@lucky/ui-window` holds the shared window frame, dialog shell, providers and console stylesheets. It is a library, not a plugin — each window package (`@lucky/ui-window-pet`, `@lucky/ui-window-console`, …) declares `lucky.client`, owns its own React document, and registers its window from `ctx.windowName`. A window's heavy document is lazy-loaded by its plugin, so a document only downloads the window it mounts.

## Use this package

A window plugin imports its document and registers it:

```tsx
const Settings = lazy(() => import('./console.js').then(m => ({ default: m.Settings })))
ctx.windows.register('console', { render: () => <Suspense fallback={null}><Settings /></Suspense> })
```

`frame.js` is the default chrome an installed plugin's window gets; its titlebar shows the window's declared title, which the shell passes in the document URL (`?title=`). `window-boot.js` resolves the Cordis boot policy from build-composed plugin rows and manifest-declared `shellWindows`; `window-entry.js` is the single document boot path shared by `main.tsx` and the ask/approval/tray entries (theme, title, icon sprite, plugin kernel and plugin-window fallback). `style-console.css` carries the shared window primitives — form fields, `Button`, `Toggle` and `Badge` — and is loaded by the shell, console, ask, approval, flyout and agents windows; `style-console-panels.css` carries the console-only panel layout loaded by the console window.
