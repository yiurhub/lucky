/** Background-warm the SHARED vendor chunks the console panels use:
 *  CodeMirror (tasks/tts/personas editors), recharts (usage), highlight +
 *  diff2html (sessions diff), and the css/json lang extensions.
 *
 *  These are global shared deps — manualChunks routes them to vendor-editor /
 *  vendor-charts / vendor-highlight / vendor-diff, so they load ONCE and are
 *  reused by every panel that needs them (no per-panel duplicate load). With
 *  modulePreload off nothing else warms them in the console; calling this on
 *  idle after first paint makes every panel's first open instant. The pet
 *  window is a separate entry and never pays.
 *
 *  Best-effort: a failed/missing import is swallowed — prefetch must never
 *  break the console. */
export function prefetchConsoleVendors(): void {
  const warm: Array<() => Promise<unknown>> = [
    () => import('@uiw/react-codemirror'),
    () => import('@codemirror/lang-css'),
    () => import('@codemirror/lang-json'),
    () => import('recharts'),
    () => import('echarts/core'),
    () => import('highlight.js'),
    () => import('diff2html'),
  ];
  for (const fn of warm) {
    fn().catch(() => {
      /* prefetch best-effort */
    });
  }
}
