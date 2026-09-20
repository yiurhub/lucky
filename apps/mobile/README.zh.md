# Lucky Mobile

[English](README.md) | 中文

`apps/mobile` 是一个 Capacitor 外壳，而不是一个应用：WebView 直接指向后端内嵌的 dsh web host —— 也就是桌面端 agents 窗口加载的同一个界面 —— 因此这里没有本地 UI、没有打包产物、也没有需要与后端保持同步的东西。这个应用装上之后就是 `http://<backend>/` 的一扇窗，它显示的每一屏都属于那个 host。

## 使用这个外壳

`LUCKY_BACKEND_URL` 在构建时固定地址（`capacitor.config.ts`），默认是 `http://10.0.2.2:14521` —— Android 模拟器访问宿主机的路径。它应当是内嵌 web 界面用于鉴权的带 token 地址 —— 与桌面端 agents 窗口加载的 URL 形状相同 —— 只是把 `127.0.0.1` 换成宿主机的局域网地址，因为该地址必须能从设备（真机）或模拟器（`10.0.2.2`）访问到。明文 HTTP 与 Android mixed content 已放开，好让本地地址无需 TLS 即可工作。

```bash
pnpm add:android   # 或 add:ios —— 生成平台工程（两者都已入库）
pnpm sync          # 把当前配置同步进各平台工程
pnpm open:android  # Android Studio
pnpm open:ios      # Xcode
```

之后各平台工程由各自的工具链构建；本仓库不编译这个应用本身。

## 已知限制

- 后端必须在运行且可达 —— 没有离线模式、没有内置界面，也没有 WebView 自身的重试之外的任何重试。
- 地址在构建时被固定，因此换后端要用新的 `LUCKY_BACKEND_URL` 重新执行 `pnpm sync`（或直接改生成的平台工程）。
- 明文 HTTP 只是开发期的便利：真正部署时后端需要置于 TLS 之后。

## Dev Note

这个外壳刻意做薄。移动端要**渲染**的一切都属于 dsh web host；若属于 lucky 自己的界面，则属于桌面端各窗口已经在用的客户端包。在这里再实现一份，就等于多了一个需要永远与后端保持同步的界面。
