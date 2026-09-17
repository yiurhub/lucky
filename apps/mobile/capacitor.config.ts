import type { CapacitorConfig } from '@capacitor/cli';

/** Mobile shell. The WebView points straight at the backend's embedded dsh web
 *  host — the same surface the desktop's agents window loads — so there is no
 *  local UI to keep in step. `LUCKY_BACKEND_URL` fixes the address at build
 *  time; it is the printed `serve` URL, because the web surface needs its token
 *  for the session exchange, and it must be reachable from the device (the
 *  host's LAN address, or `10.0.2.2` from an Android emulator).
 *
 *  `npx cap add android|ios` generates the platform projects; each is built by
 *  its own toolchain (Android Studio / Xcode). */
const backendUrl = process.env.LUCKY_BACKEND_URL ?? 'http://10.0.2.2:14521';

const config: CapacitorConfig = {
  appId: 'com.lucky.mobile',
  appName: 'Lucky',
  server: { url: backendUrl, cleartext: true },
  android: { allowMixedContent: true },
};

export default config;
