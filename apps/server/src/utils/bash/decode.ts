import iconv from 'iconv-lite';

/** Decode a Buffer to a string, falling back to GBK when the UTF-8 decode
 *  contains a replacement char (U+FFFD) — the Windows console / legacy tool
 *  output case. Pure UTF-8 / clean decodes round-trip untouched. Shared by
 *  the bash engine (spawn stdout/stderr) and any tool that buffers raw bytes. */
export function decodeBuffer(buf: Buffer): string {
  const utf8 = buf.toString('utf-8');
  // eslint-disable-next-line no-control-regex -- ASCII-range test is the point
  if (!/[^\x00-\x7F]/.test(utf8)) return utf8;
  if (!utf8.includes('�')) return utf8;
  try {
    return iconv.decode(buf, 'gbk');
  } catch {
    return utf8;
  }
}
