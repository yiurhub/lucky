// Generic CDP driver for render verification against a running electron dev
// instance (launch with `-- --remote-debugging-port=9222`).
//   node cdp-eval.mjs targets                       — list page targets
//   node cdp-eval.mjs eval <urlSubstr> <jsFile|js>  — evaluate JS, print result
//   node cdp-eval.mjs shot <urlSubstr> <out.png>    — capture viewport PNG
// Plain node: uses the built-in WebSocket + fetch, no new deps.
/* global WebSocket */
import { writeFileSync } from 'node:fs';

const CDP = 'http://127.0.0.1:9222';
const [, , cmd, target, arg] = process.argv;

const list = async () => (await fetch(`${CDP}/json/list`).then((r) => r.json())).filter((t) => t.type === 'page');

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.onopen = () =>
      resolve({
        send(method, params = {}) {
          return new Promise((_resolve, _reject) => {
            const id = ++seq;
            pending.set(id, { _resolve, _reject });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close: () => ws.close(),
      });
    ws.onerror = reject;
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { _resolve, _reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? _reject(new Error(m.error.message)) : _resolve(m.result);
      }
    };
  });
}

async function pick(substr) {
  const pages = await list();
  if (cmd === 'targets') {
    for (const t of pages) console.log(`${t.title} | ${t.url}`);
    process.exit(0);
  }
  const t = pages.find((p) => (p.url + p.title).toLowerCase().includes(substr.toLowerCase()));
  if (!t) {
    console.error(`no target matching "${substr}". pages:\n` + pages.map((p) => `  ${p.title} | ${p.url}`).join('\n'));
    process.exit(1);
  }
  return t;
}

const t = await pick(target ?? '');
const cdp = await connect(t.webSocketDebuggerUrl);
try {
  if (cmd === 'eval') {
    let expr = arg ?? '';
    if (!expr.trim().startsWith('(')) {
      // treat as a file path when it exists on disk
      try {
        const { readFileSync } = await import('node:fs');
        expr = readFileSync(expr, 'utf8');
      } catch {
        /* keep as inline js */
      }
    }
    // auto-invoke a function expression so files can export `() => {...}`
    const t = expr.trim();
    if (/^\(.*\)\s*=>/.test(t) || /^async\b/.test(t) || /^function\b/.test(t)) expr = `(${expr})()`;
    await cdp.send('Runtime.enable');
    const r = await cdp.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    console.log(JSON.stringify(r.result?.value ?? r.result, null, 2));
  } else if (cmd === 'shot') {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(arg, Buffer.from(r.data, 'base64'));
    console.log(`saved ${arg}`);
  } else {
    console.error('unknown command');
    process.exit(1);
  }
} finally {
  cdp.close();
}
