import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { protocol, net } from 'electron';
import { PATHS } from './lucky-paths.js';

export function registerLive2DProtocol(): void {
  protocol.handle('live2d', (request) => {
    const url = new URL(request.url);
    const personaId = url.hostname;
    // url.pathname is percent-encoded — expression filenames can be non-ASCII,
    // so without decoding the resolved target points at a non-existent
    // percent-escaped file and the loader 404s silently. Decoding here keeps
    // the persona-level `live2d://<persona>/<file>` URL stable.
    const file = decodeURIComponent(url.pathname.slice(1));
    const target = path.resolve(PATHS.live2d, personaId, file);
    const root = path.resolve(PATHS.live2d);
    if (target !== root && !target.startsWith(root + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    // pathToFileURL produces a proper file:// URL with 3 slashes and forward
    // slashes on Windows. Plain `file://${target}` would be malformed.
    return net.fetch(pathToFileURL(target).toString());
  });
}
