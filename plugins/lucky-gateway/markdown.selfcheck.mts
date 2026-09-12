// Temporary self-check for the gateway markdown module (not part of the repo).
import { chunkMarkdown, stripMarkdownV2, toMarkdownV2 } from './src/markdown.js';

const show = (label: string, value: unknown): void => console.log(label, JSON.stringify(value));

// 1. A short reply is untouched.
show('short', chunkMarkdown('hello **world**', 2000));

// 2. Every chunk fits the cap, and the reply survives chunking.
const long = Array.from({ length: 60 }, (_, i) => `paragraph ${i} with some words in it`).join('\n\n');
const chunks = chunkMarkdown(long, 120);
console.log(
  'long chunks',
  chunks.length,
  'max',
  Math.max(...chunks.map((c) => c.length)),
  'indicator',
  / \(1\/\d+\)$/.test(chunks[0]!)
);
const rejoined = chunks.join('\n').replace(/ \(\d+\/\d+\)/g, '');
console.log('content preserved', rejoined.replace(/\s+/g, ' ') === long.replace(/\s+/g, ' '), 'ws-identical', rejoined === long);

// 3. A fence left open at a split is closed and reopened with its tag.
const fenced = `intro line\n\n\`\`\`ts\n${Array.from({ length: 30 }, (_, i) => `const v${i} = ${i};`).join('\n')}\n\`\`\`\n\noutro`;
const fencedChunks = chunkMarkdown(fenced, 200);
show(
  'fence chunks',
  fencedChunks.map((c) => ({ open: (c.match(/```/g) ?? []).length, head: c.slice(0, 12), tail: c.slice(-10) }))
);

// 4. MarkdownV2 conversion.
show('bold', toMarkdownV2('**bold** and *italic*'));
show('code', toMarkdownV2('run `a_b(c)` now'));
show('fence', toMarkdownV2('```ts\nconst a = `x`;\n```'));
show('link', toMarkdownV2('see [the docs](https://x.dev/a(b))'));
show('header', toMarkdownV2('## Title (v2)'));
show('plain', toMarkdownV2('a.b! c-d'));
show('strip', stripMarkdownV2(toMarkdownV2('**bold** and (a) `code`')));

// 5. A degenerate cap cannot spin forever.
show('tiny', chunkMarkdown('abcdefghij', 3));

// 6. Invariant sweep: whatever the shape of the reply, every chunk fits the cap
// (bar the indicator), no character of the reply is dropped, and every chunk
// carries balanced fences. Fence close/reopen adds characters, so preservation
// is checked as a subsequence, not equality.
const alphabet = ['a', 'b', ' ', '\n', '*', '`', '```', '\n```\n', '中文', '😀', '**', '_', '|'];
const isSubsequence = (needle: string, haystack: string): boolean => {
  let at = 0;
  for (const ch of needle) {
    at = haystack.indexOf(ch, at);
    if (at < 0) return false;
    at++;
  }
  return true;
};
let worst = 0;
let scanned = 0;
for (let i = 0; i < 500; i++) {
  let text = '';
  while (text.length < 1 + ((i * 37) % 900)) text += alphabet[(i * 7 + text.length * 13) % alphabet.length];
  const max = 40 + ((i * 11) % 160);
  const out = chunkMarkdown(text, max);
  const bodies = out.map((c) => c.replace(/ \(\d+\/\d+\)$/, ''));
  scanned++;
  worst = Math.max(worst, ...bodies.map((b) => b.length - max));
  // Only a split reply is rewritten — an unsplit one is returned verbatim, and
  // a reply whose own fences are unbalanced cannot be balanced by splitting.
  const fenceLines = (b: string): number => b.split('\n').filter((l) => l.trim().startsWith('```')).length;
  if (out.length > 1 && fenceLines(text) % 2 === 0 && bodies.some((b) => fenceLines(b) % 2 !== 0)) {
    console.log('UNBALANCED FENCE at case', i, JSON.stringify(out).slice(0, 200));
    break;
  }
  if (!isSubsequence(text.replace(/\s+/g, ''), bodies.join('').replace(/\s+/g, ''))) {
    console.log('CONTENT LOST at case', i, JSON.stringify(out).slice(0, 200));
    break;
  }
}
console.log('sweep done —', scanned, 'generated replies, worst chunk over cap by', Math.max(0, worst), 'chars');
