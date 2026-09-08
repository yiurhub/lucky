// TEMP verification for task #20 — exercises the native permission-preset
// write path: ensureDshAgent with/without `permissionPreset`, then reads
// `permissionPresets.current(session)`. Run with DSH_HOME/USERPROFILE/HOME
// overridden so nothing touches the real user home. DELETE after run.
import { startDshHost, getDshContext, stopDshHost } from './src/dsh/host.js';
import { ensureDshAgent, disposeDshTwin } from './src/dsh/loop.js';

async function main(): Promise<void> {
  await startDshHost();
  const ctx = await getDshContext();
  const presets = ctx.get('permissionPresets') as
    | { names: readonly string[]; current(session: unknown): string }
    | undefined;
  console.log('[verify] permissionPresets available:', !!presets, '| names:', presets?.names);

  const a = await ensureDshAgent('zz-preset-a', { unattended: true, permissionPreset: 'danger-full-access' });
  const b = await ensureDshAgent('zz-preset-b', { unattended: true });
  if (!a || !b || !presets) {
    console.log('[verify] FAILED — agent/presets missing:', { a: !!a, b: !!b, presets: !!presets });
    process.exit(1);
  }
  const curA = presets.current(a.session);
  const curB = presets.current(b.session);
  console.log('[verify] A (preset=danger-full-access) current =', curA);
  console.log('[verify] B (bare unattended)            current =', curB);
  console.log('[verify] RESULT:', curA === 'danger-full-access' && curB === 'custom' ? 'PASS' : 'FAIL');

  const reg = (ctx as unknown as { workspaceRegistry?: { archiveSession(sid: string): Promise<void> } })
    .workspaceRegistry;
  for (const sid of ['zz-preset-a', 'zz-preset-b']) {
    try {
      await reg?.archiveSession(sid);
    } catch {
      /* registry may not know the id — dispose still runs */
    }
    disposeDshTwin(sid);
  }
  console.log('[verify] twins archived + disposed');
  await stopDshHost();
  process.exit(0);
}

void main().catch((e) => {
  console.error('[verify] failed:', e);
  process.exit(1);
});
