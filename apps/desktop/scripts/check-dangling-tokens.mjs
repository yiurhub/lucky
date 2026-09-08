// One-off scanner: every var(--dsw-*/--ds-*/--dsh-*) reference in renderer
// CSS/TSX must resolve against the generated token sheet.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const sheet = readFileSync('renderer/generated/dsh-tokens.css', 'utf8');
const defined = new Set([...sheet.matchAll(/--(?:dsw|ds|dsh)-[a-z0-9-]+(?=\s*:)/g)].map((m) => m[0]));
const files = [];
(function walk(d) {
  for (const f of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, f.name);
    if (f.isDirectory()) {
      if (f.name !== 'node_modules' && f.name !== 'generated') walk(p);
    } else if (/\.(css|tsx|ts)$/.test(f.name)) files.push(p);
  }
})('renderer');

const dangling = new Map();
for (const f of files) {
  const s = readFileSync(f, 'utf8');
  for (const m of s.matchAll(/var\(\s*(--(?:dsw|ds|dsh)-[a-z0-9-]+)/g)) {
    if (!defined.has(m[1])) dangling.set(m[1], (dangling.get(m[1]) ?? new Set()).add(relative('.', f)));
  }
}
if (dangling.size === 0) console.log(`NO DANGLING dsw/ds/dsh refs across ${files.length} renderer files`);
else for (const [v, fs] of dangling) console.log('DANGLING:', v, [...fs].join(', '));
