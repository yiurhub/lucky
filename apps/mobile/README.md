# Lucky Mobile

English | [中文](README.zh.md)

`apps/mobile` is a Capacitor shell rather than an application: the WebView points straight at the backend's embedded dsh web host — the same surface the desktop's agents window loads — so there is no local UI, no bundle and nothing to keep in step with the backend. What the app installs is a window onto `http://<backend>/`, and every screen it shows is the host's.

## Use this shell

`LUCKY_BACKEND_URL` fixes the address at build time (`capacitor.config.ts`), defaulting to `http://10.0.2.2:14521` — the Android emulator's route to the host machine. It is the tokened address the embedded web surface authenticates with — the same URL shape the desktop's agents window loads — with the host machine's LAN address in place of `127.0.0.1`, because that address has to be reachable from the device (a real phone) or from the emulator (`10.0.2.2`). Cleartext HTTP and Android mixed content are enabled so a local address works without TLS.

```bash
pnpm add:android   # or add:ios — generates the platform project (both are checked in)
pnpm sync          # copies the current config into the platform projects
pnpm open:android  # Android Studio
pnpm open:ios      # Xcode
```

Each platform project is then built by its own toolchain; nothing in this repository compiles the app itself.

## Known limitations

- The backend must be running and reachable — there is no offline mode, no bundled UI and no retry beyond the WebView's own.
- The address is baked in at build time, so switching backends means re-running `pnpm sync` with a new `LUCKY_BACKEND_URL` (or editing the generated platform project).
- Cleartext HTTP is a development affordance: a real deployment needs the backend behind TLS.

## Dev Note

The shell is thin on purpose. Anything a mobile client should *render* belongs to the dsh web host, or — for a lucky surface — to the client packages the desktop's windows already use. A second implementation here would be a surface to keep in step with the backend forever.
