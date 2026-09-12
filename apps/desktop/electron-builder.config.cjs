/** electron-builder config — the bundled backend is assembled here from the
 *  real source locations at package time (no pre-staging): server dist +
 *  package.json + public into extraResources/backend, plugin manifests +
 *  lib into extraResources/plugins, and the hoisted runtime node_modules in
 *  afterPack (the extraResources matcher prunes dependency dirs). */
module.exports = {
  appId: 'com.lucky.desktop',
  productName: 'Lucky',
  directories: { output: 'release' },
  files: ['out/**'],
  extraResources: [
    {
      // Shared app icon (window chrome) — doubles as win.icon below. The
      // backend's console-icon helper reads its own public/favicon.ico copy
      // (packaged at backend/public).
      from: 'renderer/public/favicon.ico',
      to: 'favicon.ico',
    },
    {
      // Self-contained backend spawned by src/main/backend.ts in packaged
      // builds: heal-anchor package.json + compiled dist + public assets
      // (live2d seed). server/public is the live2d seed root.
      from: '../server/package.json',
      to: 'backend/package.json',
    },
    { from: '../server/dist', to: 'backend/dist' },
    {
      // Backend public assets, minus the live2d model seed. The seed is the
      // backend's only source for a default model, so a machine that has never
      // installed one gets none from the bundle — it must be provided another
      // way.
      from: '../server/public',
      to: 'backend/public',
      filter: ['**/*', '!live2d', '!live2d/**'],
    },
    {
      // Plugin closure — manifest + built lib per plugin (lib/ is a build
      // output, so gitignore does not apply to extraResources). lucky-bundle
      // is patch-manifest only (its extra file is picked up by the filter).
      from: '../../plugins',
      to: 'backend/plugins',
      // lucky-bridge's browser half is hand-written beside its manifest, not
      // in lib/, so it carries its own row.
      filter: ['*/package.json', '*/lib/**', '*/client.js', 'lucky-bundle/cordis.patch.yml'],
    },
  ],
  win: {
    target: ['nsis'],
    icon: 'renderer/public/favicon.ico',
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
  },
  afterPack: async (context) => {
    const { cpSync } = require('node:fs');
    const { join } = require('node:path');
    const root = join(__dirname, '..', '..');
    const server = join(__dirname, '..', 'server');
    const dest = join(context.appOutDir, 'resources', 'backend', 'node_modules');
    // Hoisted runtime (dsh closure, native modules) — one copy at the
    // workspace root. Dereference workspace links; drop electron's dist (the
    // backend is pure node), .bin shims, the pnpm store and tool caches.
    cpSync(join(root, 'node_modules'), dest, {
      recursive: true,
      dereference: true,
      filter: (src) => {
        const seg = src.split(/[\\/]/);
        const name = seg[seg.indexOf('node_modules') + 1];
        if (name === '.bin' || name === '.pnpm' || name === 'electron') return false;
        return !/\.cache([\\/]|$)/.test(src);
      },
    });
    // Workspace @lucky/* plugin links live only in apps/server/node_modules.
    cpSync(join(server, 'node_modules', '@lucky'), join(dest, '@lucky'), {
      recursive: true,
      dereference: true,
    });
    // `lucky` self-copy so plugin imports of lucky/dist/* resolve in-bundle.
    cpSync(join(server, 'package.json'), join(dest, 'lucky', 'package.json'));
    cpSync(join(server, 'dist'), join(dest, 'lucky', 'dist'), { recursive: true });
  },
};
