/** Art both apps ship. A package that carries its own `assets/` and resolves
 *  them through `import.meta.url` is how dsh keeps an image addressable from
 *  any app (`@deepseek-ai/dsh-skill-badge`); consumers import the value rather
 *  than one app reaching into the other's source tree. */
import { fileURLToPath } from 'node:url';

/** The brand icon — the backend serves it at `/favicon.ico`, the packaged
 *  desktop uses it for window chrome and the installer. */
export const faviconUrl = new URL('./assets/favicon.ico', import.meta.url);
export const faviconPath = fileURLToPath(faviconUrl);

/** The same art as a PNG — the form electron-builder wants for the macOS and
 *  Linux targets, which cannot read an .ico. */
export const iconUrl = new URL('./assets/icon.png', import.meta.url);
export const iconPath = fileURLToPath(iconUrl);
